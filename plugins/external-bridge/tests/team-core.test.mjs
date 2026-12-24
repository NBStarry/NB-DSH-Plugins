import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as nextTick } from 'node:timers/promises';
import { createBridgeCore } from '../core.js';
import { assertCompatibleBinding } from '../store.js';

// Two Teams reuse the same human-facing name; object identity, not a field on the Agent, proves membership.
function fixture(t, { service = true, dispatchPush } = {}) {
  const live = new Map(), memberships = new Map(), rosters = new Map(), saved = new Map(), grants = new Map();
  const archived = [], observations = [], wakes = [], audit = [];
  function agent(id, name, root) {
    const header = { id, cwd: '/synthetic', createdAt: 1, isSeeded: false,
      ...(root && { parentSession: root.id, origin: 'subagent', delegationDepth: 1 }) };
    const events = [{ seq: 0, type: 'assistant/message', time: 1,
      data: { turn: 1, message: { content: [{ type: 'text', text: `reply from ${id}` }] } } }];
    const session = { id, header, snapshotEvents: () => events, get seq() { return events.length; } };
    const a = { id, status: 'running', options: { subagentDepth: root ? 1 : 0 }, session };
    live.set(id, a);
    saved.set(id, { header, events });
    const role = root ? 'teammate' : 'lead';
    root ??= a;
    memberships.set(a, { id: root.id, role, root, name });
    if (!rosters.has(root)) rosters.set(root, []);
    rosters.get(root).push({ id, name, role, status: 'running', diagnostics: [] });
    return a;
  }
  const lead = agent('root-A', 'coordinator'), worker = agent('member-A1', 'worker', lead), helper = agent('member-A2', 'helper', lead);
  const otherLead = agent('root-B', 'lead'), other = agent('member-B1', 'worker', otherLead);
  const teams = {
    rootOf(a) { return this.membership(a).root; },
    membership(a) { const m = live.get(a.id) === a && memberships.get(a); assert.ok(m); return m; },
    namesOf(a) { const m = this.membership(a); return { self: m.name, ...(a !== m.root && { parent: this.membership(m.root).name }) }; },
    async listDescendants(id) {
      return rosters.get(live.get(id)).slice(1).map(r => ({ kind: 'child', mode: 'continuable', parentId: id, depth: 1,
        activity: r.status, label: 'Task for ' + r.name, path: r.name, ...r }));
    },
    async resolveName(a, name, signal) { signal.throwIfAborted(); return rosters.get(a).find(r => r.name === name)?.id ?? name; },
    listTasks(a) { this.membership(a); return []; },
  };
  const ctx = {
    get: key => key === 'sessionPersistence' ? { stat: async id => ({ header: saved.get(id)?.header }) } : ['agentTeams', 'subagents'].includes(key) && service ? teams : undefined,
    agents: { get: id => live.get(id) },
    workspaceRegistry: { archivedSessionIds: archived },
    sessionQuery: {
      async listSessions() { return [...saved].map(([id, rec]) => ({ header: rec.header, live: live.has(id) })); },
      async observeSession(id, options) {
        const row = { id, disposed: false, reads: 0 }; observations.push(row);
        assert.ok(['none', 'all'].includes(options.projectionMode));
        const rec = saved.get(id); assert.ok(rec);
        return { source: 'prepared', header: rec.header, projections: options.projectionMode === 'all' ? rec.projections : undefined, inheritedEventCount: rec.inheritedEventCount ?? 0, get events() { row.reads++; return rec.events; },
          [Symbol.dispose]() { row.disposed = true; } };
      },
    },
    sessionController: { resolveAgent(id) { wakes.push(id); assert.fail('unexpected wake'); } },
  };
  const bindings = new Map();
  const store = {
    getBinding: id => bindings.get(id) ?? null,
    async setSessionBinding(id, peer, { validate } = {}) {
      await validate?.();
      if (!grants.has(id)) throw Object.assign(new Error('Authorization required'), { code: 'FORBIDDEN', statusCode: 403 });
      assertCompatibleBinding(bindings.get(id), peer);
      if (peer && !bindings.has(id)) bindings.set(id, { ...peer, boundAt: 1 });
      return bindings.get(id) ?? null;
    },
    isEnabled: () => true, isAuthorized: id => grants.has(id), getAuthorization: id => grants.get(id),
    authorizedSessionIds: () => [...grants.keys()], isApprovalAllowed: id => grants.get(id)?.allowApproval === true,
    getPushConfig: () => ({ enabled: false, mode: 'direct' }), recordAudit(entry) { audit.push(entry); },
  };
  const core = createBridgeCore(ctx, store, { dispatchPush });
  t.after(() => { core.close(); assert.deepEqual(wakes, []); });
  const grant = (a, allowApproval = true) => grants.set(a.id, { authorizedAt: 1, allowApproval });
  const rpc = (method, params = {}) => core.dispatchRpc(method, { sessionId: lead.id, ...params });
  const cold = a => { live.delete(a.id); rosters.get(memberships.get(a).root).find(r => r.id === a.id).status = 'inactive'; };
  return { lead, worker, helper, otherLead, other, teams, core, rpc, grant, grants, archived, live, rosters, saved, observations, cold, ctx, audit };
}

test('official send binds only the verified relay before its receipt and never executes followup as steer', async t => {
  const h = fixture(t, { dispatchPush: () => ({ pushEnabled: true, relayOnline: 2 }) }); h.grant(h.lead);
  h.ctx.sessionQuery.readTitle = async id => ({ title: id === h.lead.id ? 'Build' : 'Wrong title' });
  let sends = 0, observed;
  h.teams.sendMessage = async (caller, id, content, { signal }) => {
    assert.equal(caller, h.lead); assert.equal(id, h.worker.id); assert.ok(!signal.aborted);
    sends++;
    const data = { id: 'from-native-team', role: 'user', source: { kind: 'agent-message', form: 'relay', senderSessionId: caller.id },
      content: [{ type: 'text', text: 'Team message from coordinator:' }, ...content] };
    const scope = h.core.teamScope(h.worker);
    assert.equal(h.core.takeTeamOrigin(h.core.teamScope(h.helper), data), null);
    assert.equal(h.core.takeTeamOrigin(scope, { ...data, source: { ...data.source, senderSessionId: h.otherLead.id } }), null);
    assert.equal(h.core.takeTeamOrigin(scope, { ...data, content: [{ type: 'text', text: 'Team message from lead:' }, ...content] }), null);
    assert.deepEqual(h.core.waitState('cli').conversations, []);
    observed = h.core.takeTeamOrigin(scope, data);
    assert.equal(h.core.takeTeamOrigin(scope, data), null);
    const event = { type: 'user/message', seq: h.worker.session.seq, surfaceOp: 'append', data };
    h.saved.get(id).events.push(event);
    h.core.dispatchAdmitted(h.worker.session, event, 2, scope, observed);
    return data.id;
  };
  const params = { target: 'worker', text: 'synthetic', requestId: 'proof', replyTo: { conversationId: 'agy-synthetic', surface: 'cli' } };
  await assert.rejects(h.rpc('team_send_member', { ...params, mode: 'followup' }), { code: 'DELIVERY_MODE_UNAVAILABLE' });
  const first = await h.rpc('team_send_member', params);
  assert.equal(first.messageId, 'from-native-team'); assert.equal(observed.senderConversationId, 'agy-synthetic'); assert.equal(observed.senderSurface, 'cli');
  assert.deepEqual([first.beforeSeq, first.sessionTitle, first.dispatchState, first.pushEnabled, first.relayOnline],
    [0, 'Build · worker', 'running', true, 2]);
  assert.ok(Number.isSafeInteger(first.sentAt));
  const end = { ...h.core.teamScope(h.worker), type: 'turnEnd', turn: 2, seq: 2, reason: 'completed', peer: params.replyTo };
  h.core.dispatchTurnEnd(end, [end]); h.core.dispatchSettled(end, 'sent');
  const duplicate = await h.rpc('team_send_member', params);
  assert.equal(duplicate.deduplicated, true); assert.equal(sends, 1);
  assert.equal(duplicate.messageId, first.messageId); assert.equal(duplicate.sentAt, first.sentAt);
  assert.equal(duplicate.dispatchState, 'delivered'); assert.ok(duplicate.elapsedMs >= 0);
});

test('hold synchronously aborts native admission and blocks new Team reads until released', async t => {
  const h = fixture(t); h.grant(h.lead); let notify;
  const started = new Promise(r => { notify = r; });
  h.teams.sendMessage = async (lead, id, content, { signal }) => new Promise((resolve, reject) => {
    notify(signal); signal.addEventListener('abort', () => reject(new Error('private trace')), { once: true });
  });
  const sending = h.rpc('team_send_member', { target: 'worker', text: 'x' });
  const pending = await started, release = h.core.holdTeam(h.lead.id);
  assert.equal(pending.aborted, true);
  await assert.rejects(sending, { code: 'DELIVERY_UNKNOWN' });
  await assert.rejects(h.rpc('team_read_member', { target: 'worker' }), { code: 'FORBIDDEN' });
  release(); assert.equal((await h.rpc('team_read_member', { target: 'worker' })).target, 'worker');
});

test('status distinguishes absent service, ordinary Lead, cold unknown and optional board', async t => {
  const h = fixture(t); h.grant(h.lead); const root = h.rosters.get(h.lead), saved = [...root];
  root.splice(1); await assert.rejects(h.rpc('team_status'), { code: 'NOT_A_TEAM' });
  assert.equal((await h.rpc('list_authorized_sessions')).sessions[0].hasTeam, false);
  root.splice(0, 1, ...saved);
  assert.equal((await h.rpc('list_authorized_sessions')).sessions[0].hasTeam, true);
  delete h.teams.listTasks; const s = await h.rpc('team_status');
  assert.equal(s.isTeam, true); assert.equal(s.teamId, h.lead.id); assert.equal(s.tasksSupported, false);
  assert.deepEqual(s.members.map(m => m.memberId), [h.worker.id, h.helper.id]);
  h.live.delete(h.lead.id); assert.equal((await h.rpc('team_status')).isTeam, 'unknown');
  assert.equal(Object.hasOwn((await h.rpc('list_authorized_sessions')).sessions[0], 'hasTeam'), false);
  const none = fixture(t, { service: false }); none.grant(none.lead); await assert.rejects(none.rpc('team_status'), { code: 'TEAM_UNAVAILABLE' });
});

test('cancel addresses the verified member only; cold member is not woken', async t => {
  const h = fixture(t); h.grant(h.lead); let cause, options;
  h.worker.cancel = (c, o) => { cause = c; options = o; };
  assert.equal((await h.rpc('cancel_turn', {target:'worker'})).memberId, h.worker.id); assert.equal(cause.kind, 'user'); assert.equal(options.keepInbox, false);
  h.teams.interrupt = () => assert.fail('must use the exact Agent');
  assert.equal((await h.rpc('cancel_turn', {target:'worker',clearQueue:false})).status, 'running');
  assert.equal(options.keepInbox, true);
  assert.equal(h.audit.at(-1).detail, 'clearQueue=false');
  h.worker.cancel = undefined;
  await assert.rejects(h.rpc('cancel_turn', {target:'worker'}), {code:'UNAVAILABLE'});
  h.worker.cancel = () => { throw new Error('private implementation detail'); };
  await assert.rejects(h.rpc('cancel_turn', {target:'worker'}), {code:'UNAVAILABLE',message:'Team member cancellation not confirmed'});
  assert.equal(h.audit.at(-1).ok, false);
  h.cold(h.worker); assert.equal((await h.rpc('cancel_turn', {target:'worker'})).cancelled, false);
});

test('wait linked to a message skips earlier completed turns', async t => {
  const h = fixture(t); h.grant(h.lead);
  const events = h.saved.get(h.worker.id).events;
  let resolved = false;
  const wait = h.rpc('wait_turn', { target: 'worker', sinceSeq: 0, messageId: 'linked', timeoutMs: 5000 }).then(r => { resolved = true; return r; });
  await nextTick();
  const early = { seq: 1, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } };
  events.push(early); h.core.onSessionEvent(h.worker.session, early); await nextTick(); assert.equal(resolved, false);
  events.push({ seq: 2, type: 'user/message', surfaceOp: 'append', data: { id: 'linked' } });
  const end = { ...early, seq: 3, data: { ...early.data, turn: 2 } };
  events.push(end); h.core.onSessionEvent(h.worker.session, end);
  assert.equal((await wait).turnEnd.seq, 3);
});

test('after native receipt only the exact committed message consumes its source', async t => {
  const h = fixture(t, { dispatchPush: () => ({ pushEnabled: true, relayOnline: 1 }) }); h.grant(h.lead); let content;
  h.teams.sendMessage = async (lead, id, blocks) => { content = blocks; return 'receipt-id'; };
  const result = await h.rpc('team_send_member', {target: 'worker', text: 'x', replyTo: {conversationId: 'handle-one'}});
  assert.equal(result.messageId, 'receipt-id');
  const scope = h.core.teamScope(h.worker), data = { id: result.messageId, role:'user', source: { kind:'agent-message', form:'relay', senderSessionId:h.lead.id },
    content:[{type:'text',text:'Team message from coordinator:'}, ...content] };
  assert.equal(h.core.takeTeamOrigin(scope, {...data,id:'other-id'}), null);
  const source = h.core.takeTeamOrigin(scope, data);
  assert.equal(source.senderConversationId, 'handle-one');
  assert.equal(h.core.takeTeamOrigin(scope, data), null);
  const event = { type: 'user/message', surfaceOp: 'append', data, seq: result.beforeSeq + 1 };
  const { session } = h.worker;
  const admit = (patch = {}, from = source, owner = scope, target = session) =>
    h.core.dispatchAdmitted(target, { ...event, ...patch }, 2, owner, from);
  admit({ seq: result.beforeSeq }); admit({ surfaceOp: 'replace' });
  h.core.dispatchAdmitted(session, event, 1.5, scope, source);
  admit({}, data.source); admit({}, { ...source, senderConversationId: 'other' }); admit({}, { ...source, senderSurface: 'cli' });
  admit({}, source, scope, { ...session }); admit({}, source, scope, h.helper.session);
  admit({}, source, h.core.teamScope(h.helper), h.helper.session);
  h.grants.delete(h.lead.id); admit();
  await assert.rejects(dispatchStatus(h, result), { code: 'NOT_FOUND' });
  h.grant(h.lead); h.grant(h.otherLead);
  await assert.rejects(dispatchStatus(h, { ...result, sessionId: h.otherLead.id }), { code: 'NOT_FOUND' });
  await assert.rejects(dispatchStatus(h, { ...result, sessionId: h.worker.id }), { code: 'NOT_FOUND' });
  assert.equal((await dispatchStatus(h, result)).dispatchState, 'queued');
  admit();
  assert.equal((await dispatchStatus(h, result)).dispatchState, 'running');
});

test('member model reflects current runtime model and independently falls back per valid field', async t => {
  const h = fixture(t); h.grant(h.lead);
  const row = h.rosters.get(h.lead).find(r => r.name === 'worker');
  Object.assign(row, { model: 'roster-model', provider: 'roster-provider' });
  let state = { model: 'first-model', provider: 'live-provider' };
  h.worker.model = { current: () => state };
  const get = async () => (await h.rpc('team_status')).members.find(r => r.target === 'worker');
  assert.equal((await get()).model, 'first-model');
  state = { model: 'switched-model', provider: { id: 'bad-shape' } };
  assert.equal((await get()).model, 'switched-model');
  assert.equal((await get()).provider, 'roster-provider');
  h.worker.model.current = () => { throw new Error('not displayable'); };
  assert.equal((await get()).model, 'roster-model');
});

test('approval hold suppresses only interactions and preserves sends, origin and terminal waits', async t => {
  const h = fixture(t); h.grant(h.lead);
  const waiting = h.rpc('wait_turn', { target: 'worker', sinceSeq: 0, timeoutMs: 5000 });
  await nextTick();
  const asked = approval(h, h.worker, () => Promise.resolve('unavailable'));
  assert.equal((await waiting).event, 'approval_pending');
  const terminal = h.rpc('wait_turn', { target: 'helper', sinceSeq: 0, timeoutMs: 5000 });
  let unlock, admitted, native;
  const started = new Promise(resolve => { admitted = resolve; });
  h.teams.sendMessage = async (lead, id, content, { signal }) => { native = { content, signal }; admitted(); await new Promise(r => { unlock = r; }); return 'approval-switch-send'; };
  const sending = h.rpc('team_send_member', { target: 'helper', text: 'go', replyTo: { conversationId: 'still-bound' } });
  await started; const release = h.core.holdTeam(h.lead.id, true);
  assert.ok(!native.signal.aborted);
  assert.equal(await asked, 'unavailable');
  assert.equal(await approval(h, h.worker, () => Promise.resolve('allowed-once')), 'allowed-once');
  assert.deepEqual(h.core.pendingSummary().approvals, []);
  const qAnswered = { answers: [] };
  assert.deepEqual(await question(h, h.worker, () => Promise.resolve(qAnswered)), qAnswered);
  h.grant(h.lead, false); h.core.onApprovalDisabled(h.lead.id); release();
  assert.ok(!native.signal.aborted); unlock();
  assert.equal((await sending).messageId, 'approval-switch-send');
  const origin = h.core.takeTeamOrigin(h.core.teamScope(h.helper), { id: 'approval-switch-send', role: 'user',
    source: {kind:'agent-message',form:'relay',senderSessionId:h.lead.id},
    content: [{type:'text',text:'Team message from coordinator:'}, ...native.content] });
  assert.equal(origin.senderConversationId, 'still-bound');
  const end = {seq: 1, type:'turn/end', data:{turn:1,reason:{kind:'completed'}}};
  h.saved.get(h.helper.id).events.push(end); h.core.onSessionEvent(h.helper.session, end);
  assert.equal((await terminal).event, 'turn_end');
});

test('a permission hold entered synchronously by the UI provider cannot register a late external interaction', async t => {
  const h = fixture(t); h.grant(h.lead);
  let release;
  assert.equal(await approval(h, h.worker, () => { release = h.core.holdTeam(h.lead.id, true); return 'unavailable'; }), 'unavailable');
  assert.deepEqual(h.core.pendingSummary().approvals, []); release();
  assert.deepEqual(await question(h, h.worker, () => { release = h.core.holdTeam(h.lead.id, true); return {answers:[]}; }), {answers:[]});
  assert.deepEqual(h.core.pendingSummary().questions, []); release();
});

const denied = err => ['FORBIDDEN', 'NOT_FOUND', 'INVALID_REQUEST'].includes(err.code);
const questions = [{ id: 'q', question: 'Choose?', options: [{ label: 'OK' }] }];
const answers = [{ id: 'q', selected: ['OK'] }];
const approval = (h, a, ui) => h.core.handleApprovalRequest({ agent: a, toolName: 'synthetic', reason: a.id, signal: new AbortController().signal }, ui);
const question = (h, a, ui) => h.core.handleQuestionRequest({ agent: a, questions, signal: new AbortController().signal }, ui);

const teamPeer = { conversationId: 'agy-team', surface: 'cli' };
const dispatchStatus = (h, { sessionId, messageId }) => h.rpc('get_dispatch_status', { sessionId, messageId });

function trackedTeam(t) {
  const disabled = new Set(), messages = new Map();
  const h = fixture(t, { dispatchPush: scope => ({ pushEnabled: !disabled.has(scope.memberId), relayOnline: 1 }) });
  h.grant(h.lead);
  h.ctx.agents.turnBoundaryOf = () => ({ lastTurn: 2 });
  h.teams.sendMessage = async (lead, id, blocks) => {
    const messageId = 'native-' + messages.size;
    messages.set(messageId, { id: messageId, role: 'user', source: { kind: 'agent-message', form: 'relay', senderSessionId: lead.id },
      content: [{ type: 'text', text: 'Agent coordinator sent a message: ' }, ...blocks] });
    return messageId;
  };
  const send = target => h.rpc('team_send_member', { target, text: 'work', replyTo: teamPeer });
  function admit(receipt) {
    const agent = h.live.get(receipt.memberId), scope = h.core.teamScope(agent), data = messages.get(receipt.messageId);
    const event = { type: 'user/message', surfaceOp: 'append', seq: agent.session.seq, data };
    h.saved.get(agent.id).events.push(event);
    const source = h.core.takeTeamOrigin(scope, data);
    assert.ok(source);
    h.core.dispatchAdmitted(agent.session, event, 2, scope, source);
    return { ...scope, type: 'turnEnd', turn: 2, seq: event.seq + 1, reason: 'completed', peer: teamPeer };
  }
  return { ...h, disabled, messages, send, admit, state: async receipt => (await dispatchStatus(h, receipt)).dispatchState };
}

test('a failed no-peer claim wakes only its live member waiter; a committed retry supersedes the failure', async t => {
  const h = trackedTeam(t), { session } = h.worker, events = h.saved.get(h.worker.id).events;
  const { messageId, beforeSeq } = await h.rpc('team_send_member', { target: 'worker', text: 'no reply' });
  const message = h.messages.get(messageId);
  const append = (type, data, surfaceOp) => {
    const event = { seq: events.length, type, data, surfaceOp };
    events.push(event); h.core.onSessionEvent(session, event); return event.seq;
  };
  const wait = (params = {}) => h.rpc('wait_turn', { target: 'worker', sinceSeq: beforeSeq, messageId, timeoutMs: 5000, ...params });
  append('turn/start', { turn: 2 });
  const live = wait();
  await nextTick();
  h.core.onInboxClaimed(h.worker, message, 2);
  const seq = append('turn/end', { turn: 2, reason: { kind: 'error' } });
  for (const result of await Promise.all([live, wait()])) {
    assert.deepEqual([result.event, result.target, result.turnEnd.turn, result.turnEnd.seq, result.turnEnd.kind],
      ['turn_end', 'worker', 2, seq, 'error']);
  }

  const newer = wait({ sinceSeq: seq }), unrelated = wait({ messageId: 'unrelated' });
  await nextTick();
  append('turn/start', { turn: 3 });
  h.core.onInboxClaimed(h.worker, message, 3);
  append('user/message', message, 'append');
  append('user/message', { id: 'unrelated' }, 'append');
  const retry = wait();
  // A pre-retry observation must not revive a failure once the live append has cleared its proof.
  const stale = h.core.waitTurn({ sessionId: h.lead.id, messageId, sinceSeq: beforeSeq }, h.core.teamScope(h.worker), events.slice(0, seq + 1));
  await nextTick();
  const committed = append('turn/end', { turn: 3, reason: { kind: 'completed' } });
  for (const result of await Promise.all([newer, unrelated, retry, stale, wait()])) {
    assert.deepEqual([result.turnEnd.seq, result.turnEnd.kind], [committed, 'completed']);
  }
});

test('member claim peeks require the exact marker and scope without consuming the one-shot proof', async t => {
  const h = trackedTeam(t), receipt = await h.send('worker'), scope = h.core.teamScope(h.worker);
  const message = h.messages.get(receipt.messageId);
  const forged = structuredClone(message); forged.content[1].text += 'bad';
  assert.equal(h.core.peekTeamOrigin(scope, forged), null);
  assert.equal(h.core.peekTeamOrigin(h.core.teamScope(h.helper), message), null);
  assert.equal(h.core.peekTeamOrigin(scope, { ...message, id: 'different' }), null);
  const origin = h.core.peekTeamOrigin(scope, message);
  assert.equal(origin.senderConversationId, teamPeer.conversationId);
  assert.deepEqual(h.core.takeTeamOrigin(scope, message), origin);
  assert.equal(h.core.peekTeamOrigin(scope, message), null);
});

test('concurrent member dispatches isolate wait counters, turn ends and ACKs at identical turns and sequences', async t => {
  const h = trackedTeam(t); h.lead.status = 'idle';
  const worker = await h.send('worker'), helper = await h.send('helper'), queued = await h.send('worker');
  const end = h.admit(worker), other = h.admit(helper);
  const q = Promise.withResolvers(), a = Promise.withResolvers(), b = Promise.withResolvers();
  const asking = question(h, h.worker, () => q.promise);
  const first = approval(h, h.worker, () => a.promise), second = approval(h, h.worker, () => b.promise);
  const wait = () => h.core.waitState('cli').conversations;
  assert.deepEqual(wait(), [{ conversationId: teamPeer.conversationId, state: 'waiting_approval', count: 3, sessions: [
    { sessionId: h.lead.id, target: 'worker', title: 'worker', state: 'waiting_approval', startedAt: worker.sentAt },
    { sessionId: h.lead.id, target: 'helper', title: 'helper', state: 'running', startedAt: helper.sentAt },
  ] }]);
  assert.deepEqual(h.core.waitState('app').conversations, []);
  assert.equal((await dispatchStatus(h, worker)).sessionStatus, 'waiting_approval');
  assert.equal((await dispatchStatus(h, helper)).sessionStatus, 'running');
  assert.equal(await h.state(queued), 'queued');
  a.resolve('allowed-once'); await first; assert.equal(await h.state(worker), 'waiting_approval');
  b.resolve('allowed-once'); await second; assert.equal(await h.state(worker), 'waiting_question');
  q.resolve({ answers }); await asking; assert.equal(await h.state(worker), 'running');

  h.core.dispatchTurnEnd({ ...end, sessionId: h.otherLead.id }, [end]);
  h.core.dispatchTurnEnd({ ...end, turn: 1 }, [end]);
  assert.equal(await h.state(worker), 'running');
  h.core.dispatchTurnEnd(end, [end]); assert.equal(await h.state(helper), 'running');
  h.core.dispatchTurnEnd(other, [other]);
  for (const patch of [{ sessionId: h.otherLead.id }, { seq: end.seq + 1 }, { peer: { ...teamPeer, surface: 'app' } },
    { peer: { ...teamPeer, conversationId: 'other' } }]) h.core.dispatchSettled({ ...end, ...patch }, 'sent');
  assert.equal(await h.state(worker), 'delivering');
  h.core.dispatchSettled(end, 'sent');
  assert.equal(await h.state(worker), 'delivered'); assert.equal(await h.state(helper), 'delivering');
  h.core.dispatchSettled(other, 'failed', 'DELIVERY_UNAVAILABLE');
  assert.equal(await h.state(helper), 'failed'); assert.equal(await h.state(queued), 'queued');
  assert.deepEqual(wait()[0].sessions, [{ sessionId: h.lead.id, target: 'worker', title: 'worker', state: 'queued', startedAt: queued.sentAt }]);
  h.core.dispatchDiscarded(h.helper, { id: queued.messageId }); assert.equal(await h.state(queued), 'queued');
  h.core.dispatchDiscarded(h.worker, { id: queued.messageId }); assert.equal(await h.state(queued), 'cancelled');
  assert.deepEqual(wait(), []);
});

test('no return peer creates no dispatch; disabling member push never leaks a wait', async t => {
  const h = trackedTeam(t);
  const bare = await h.rpc('team_send_member', { target: 'worker', text: 'no reply' });
  assert.equal(bare.pushEnabled, false); assert.equal(bare.dispatchState, 'push_disabled');
  await assert.rejects(dispatchStatus(h, bare), { code: 'NOT_FOUND' });
  h.disabled.add(h.worker.id);
  const disabled = await h.send('worker');
  assert.equal(disabled.dispatchState, 'push_disabled');
  assert.deepEqual(h.core.waitState('cli').conversations, []);
});

test('member teardown cancels only its own rows; archive and Lead revocation remove status access', async t => {
  for (const cause of ['dispose', 'roster', 'policy', 'archive']) {
    const h = trackedTeam(t);
    const worker = await h.send('worker'), helper = await h.send('helper');
    h.admit(worker);
    if (cause === 'dispose') h.core.onAgentDisposed(h.worker);
    if (cause === 'roster') {
      h.live.set(h.worker.id, { ...h.worker });
      h.core.onTeamRosterChanged(h.lead.id);
      h.live.set(h.worker.id, h.worker);
    }
    if (cause === 'policy') {
      h.disabled.add(h.worker.id);
      h.core.dispatchPolicy(e => e.memberId === h.worker.id && e.target === 'worker' && e.teamId === h.lead.id);
      h.disabled.clear();
    }
    if (cause === 'archive') {
      h.core.onArchived([h.worker.id]);
      await assert.rejects(dispatchStatus(h, worker), { code: 'NOT_FOUND' });
    } else assert.equal(await h.state(worker), 'cancelled', cause);
    assert.equal(await h.state(helper), 'queued', cause);
    h.core.onSessionRevoked(h.lead.id);
    await assert.rejects(dispatchStatus(h, helper), { code: 'NOT_FOUND' });
    assert.deepEqual(h.core.waitState('cli').conversations, []);
  }
});

test('a directly dispatched child still running at Lead turn end cannot arm a delegated return', async t => {
  const h = trackedTeam(t); h.helper.status = 'idle';
  h.ctx.agents.list = () => [...h.live.values()];
  let message;
  h.lead.steer = h.lead.followup = data => { message = data; };
  const root = await h.rpc('send_message', { text: 'Lead', replyTo: teamPeer });
  h.core.dispatchAdmitted(h.lead.session, { type: 'user/message', seq: 1, surfaceOp: 'append', data: message }, 2);
  const member = await h.send('worker');
  h.core.onSubagentStart({ runId: 'direct-run', id: h.worker.id, parentSessionId: h.lead.id, provider: 'local', local: true });
  h.admit(member);
  assert.deepEqual(h.core.waitState('cli').conversations, [{ conversationId: teamPeer.conversationId, state: 'running', count: 2, sessions: [
    { sessionId: h.lead.id, title: null, state: 'running', startedAt: root.sentAt },
    { sessionId: h.lead.id, target: 'worker', title: 'worker', state: 'running', startedAt: member.sentAt },
  ] }]);
  const end = { type: 'turnEnd', sessionId: h.lead.id, turn: 2, seq: 2, peer: teamPeer, reason: 'completed' };
  h.core.dispatchTurnEnd(end, [end]); h.core.dispatchSettled(end, 'sent');
  assert.equal(await h.state(root), 'delivered'); assert.equal(await h.state(member), 'running');
  assert.equal(h.core.claimDelegationTurn(h.lead.id, 3), null);
  assert.equal(h.core.waitState('cli').conversations[0].count, 1);
});

test('an absent optional Team service is fail-closed, without affecting ordinary root reads', async t => {
  const h = fixture(t, { service: false }); h.grant(h.lead);
  const root = await h.rpc('read_recent');
  assert.deepEqual(root.messages.map(m => m.text), [`reply from ${h.lead.id}`]);
  for (const [method, params] of [
    ['team_read_member', { target: 'worker' }], ['team_send_member', { target: 'worker', text: 'test' }],
    ['read_recent', { target: 'worker' }], ['wait_turn', { target: 'worker', timeoutMs: 1 }],
  ]) {
    await assert.rejects(h.rpc(method, params), err => typeof err.code === 'string' && err.code !== 'METHOD_NOT_FOUND' && err.code !== 'ERR_ASSERTION');
  }
  assert.deepEqual(h.observations, []);
});

test('only an explicitly authorized, unarchived Lead scopes the Team RPCs', async t => {
  const h = fixture(t);
  const memberCalls = [['team_read_member', { target: 'worker' }], ['team_send_member', { target: 'worker', text: 'hello' }]];
  for (const [method, params] of [['team_status', {}], ...memberCalls]) {
    await assert.rejects(h.rpc(method, params), { code: 'FORBIDDEN' });
  }
  h.grant(h.lead);
  const status = await h.rpc('team_status');
  assert.match(JSON.stringify(status), /worker/);
  assert.match(JSON.stringify(status), /helper/);
  assert.doesNotMatch(JSON.stringify(status), /member-B1|root-B/);
  assert.deepEqual((await h.rpc('list_authorized_sessions')).sessions.map(s => s.sessionId), [h.lead.id]);
  for (const [method, params] of memberCalls) {
    for (const target of [h.worker.id, h.other.id, 'unknown', { id: h.worker.id }]) {
      await assert.rejects(h.rpc(method, { ...params, target }), denied);
    }
  }
  // A member is not a directly authorized root, even if its name is known to the Lead.
  for (const method of ['read_recent', 'wait_turn', 'team_status']) {
    await assert.rejects(h.rpc(method, { sessionId: h.worker.id }), { code: 'FORBIDDEN' });
  }
  h.archived.push(h.worker.id);
  for (const [method, params] of memberCalls) await assert.rejects(h.rpc(method, params), denied);
  h.archived.push(h.lead.id);
  for (const [method, params] of [['team_status', {}], ...memberCalls]) {
    await assert.rejects(h.rpc(method, params), { code: 'FORBIDDEN' });
  }
  assert.deepEqual(h.observations, []);
});

test('a durable task without teammates is still a Team, without returning private task diagnostics', async t => {
  const h = fixture(t); h.grant(h.lead); h.rosters.get(h.lead).splice(1);
  h.teams.listTasks = () => [{ id: 'task-1', status: 'pending', ready: true, subject: 'Synthetic work', diagnostics: ['private trace'] }];
  const s = await h.rpc('team_status');
  assert.equal(s.tasksSupported, true); assert.deepEqual(s.members, []);
  assert.deepEqual(s.tasks, [{ id: 'task-1', status: 'pending', ready: true, subject: 'Synthetic work' }]);
  assert.equal((await h.rpc('list_authorized_sessions')).sessions[0].hasTeam, true);
});

test('cold history omits inherited events and returns the first end for an admitted message', async t => {
  const h = fixture(t); h.grant(h.lead); h.cold(h.worker);
  const rec = h.saved.get(h.worker.id);
  rec.inheritedEventCount = 1;
  rec.events.push({ seq: 1, type: 'user/message', surfaceOp: 'append', data: { id: 'native-receipt' } },
    { seq: 2, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
    { seq: 3, type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } });
  const view = await h.rpc('team_read_member', { target: 'worker' });
  assert.doesNotMatch(JSON.stringify(view), /reply from/);
  const waited = await h.rpc('wait_turn', { target: 'worker', messageId: 'native-receipt' });
  assert.equal(waited.turnEnd.seq, 2);
  assert.equal(h.observations.length, 2);
  assert.ok(h.observations.every(o => o.reads === 1 && o.disposed));
});

test('an unknown Team receipt does not resubmit the same idempotency key', async t => {
  const h = fixture(t); h.grant(h.lead); let attempts = 0;
  h.teams.sendMessage = async () => { attempts++; throw new Error('native detail must remain private'); };
  const input = { target: 'worker', text: 'synthetic', requestId: 'unknown-receipt' };
  for (let i = 0; i < 2; i++) await assert.rejects(h.rpc('team_send_member', input), { code: 'DELIVERY_UNKNOWN' });
  assert.equal(attempts, 1);
});

test('cold Lead authorization is checked again before native resolution', async t => {
  const h = fixture(t); h.grant(h.lead); h.cold(h.lead);
  const list = h.ctx.sessionQuery.listSessions;
  h.teams.sendMessage = () => assert.fail('unauthorized admission');
  const send = params => h.rpc('team_send_member', { target: 'worker', text: 'synthetic', ...params });
  await assert.rejects(send({ mode: 'followup' }), { code: 'DELIVERY_MODE_UNAVAILABLE' });
  await assert.rejects(send({ target: h.worker.id, text: '' }), { code: 'INVALID_REQUEST' });
  h.ctx.sessionQuery.listSessions = async () => { h.grants.delete(h.lead.id); return list(); };
  await assert.rejects(send({}), { code: 'FORBIDDEN' });
});

test('a cold teammate is read by roster name and matching direct-child header; no wake', async t => {
  const h = fixture(t);
  h.grant(h.lead); h.cold(h.worker);
  const rec = h.saved.get(h.worker.id), good = rec.header;
  for (const method of ['team_read_member']) {
    const view = await h.rpc(method, { target: 'worker' });
    assert.equal(view.sessionId, h.lead.id); assert.equal(view.memberId, h.worker.id);
    assert.equal(view.target, 'worker');
    assert.deepEqual(view.messages.map(m => m.text), [`reply from ${h.worker.id}`]);
  }
  const initial = h.observations.length;
  assert.ok(initial > 0);
  for (const patch of [{ id: h.other.id }, { parentSession: h.otherLead.id }, { delegationDepth: 2 }, { origin: undefined }]) {
    rec.header = { ...good, ...patch };
    await assert.rejects(h.rpc('team_read_member', { target: 'worker' }), denied);
  }
  assert.ok(h.observations.every(row => row.id === h.worker.id && row.disposed));
  assert.ok(h.observations.slice(initial).every(row => row.reads === 0));
  rec.header = good;
  h.rosters.get(h.lead).splice(1, 1);
  const count = h.observations.length;
  await assert.rejects(h.rpc('team_read_member', { target: 'worker' }), denied);
  assert.equal(h.observations.length, count, 'non-roster name must not open persistence');
});

test('cold read rechecks the Lead grant after acquiring the observation lease', async t => {
  const h = fixture(t); h.grant(h.lead); h.cold(h.worker);
  const observe = h.ctx.sessionQuery.observeSession;
  h.ctx.sessionQuery.observeSession = async (...args) => {
    const lease = await observe(...args);
    h.grants.delete(h.lead.id); h.core.onSessionRevoked(h.lead.id);
    return lease;
  };
  await assert.rejects(h.rpc('team_read_member', { target: 'worker' }), { code: 'FORBIDDEN' });
  assert.ok(h.observations.length && h.observations.every(o => o.disposed));
});

test('stale or foreign live Agent cannot lend its identity to a roster row or interaction', async t => {
  const h = fixture(t); h.grant(h.lead);
  const twin = { ...h.worker };
  const ui = () => Promise.resolve('unavailable');
  for (const a of [twin, h.other]) {
    const p = approval(h, a, ui);
    assert.equal(h.core.pendingSummary().approvals.length, 0);
    assert.equal(await p, 'unavailable');
    const q = question(h, a, () => ({ answers: [] }));
    assert.equal(h.core.pendingSummary().questions.length, 0);
    assert.deepEqual(await q, { answers: [] });
  }
  h.live.set(h.worker.id, twin);
  await assert.rejects(h.rpc('team_read_member', { target: 'worker' }), denied);
  h.live.set(h.worker.id, h.worker);
  h.rosters.get(h.lead)[1].id = h.other.id;
  await assert.rejects(h.rpc('team_read_member', { target: 'worker' }), denied);
  assert.deepEqual(h.observations, []);
});

test('member interactions require the Lead switch, exact member scope and exact pending ID', async t => {
  const h = fixture(t); h.grant(h.lead, false);
  assert.equal(await approval(h, h.worker, () => 'unavailable'), 'unavailable');
  assert.deepEqual(await question(h, h.worker, () => ({ answers: [] })), { answers: [] });
  h.grant(h.lead); h.grant(h.otherLead);
  const pendingUI = () => new Promise(() => {});
  const pa = approval(h, h.worker, pendingUI), pq = question(h, h.helper, pendingUI);
  const wp = await h.rpc('wait_turn', { target: 'worker' });
  const hq = await h.rpc('wait_turn', { target: 'helper' });
  assert.equal(wp.event, 'approval_pending'); assert.equal(hq.event, 'question_pending');
  const [{ approvalId }] = wp.pendingApprovals, [{ questionRequestId }] = hq.pendingQuestions;
  const a = { approvalId, decision: 'allow' }, q = { questionRequestId, answers };
  for (const [method, data, target, sibling] of [
    ['decide_approval', a, 'worker', 'helper'], ['answer_question', q, 'helper', 'worker'],
  ]) {
    await assert.rejects(h.rpc(method, data), denied); // Lead alone is not its teammate.
    await assert.rejects(h.rpc(method, { ...data, target: sibling }), denied);
    await assert.rejects(h.rpc(method, { ...data, sessionId: h.otherLead.id, target }), denied);
  }
  assert.deepEqual((await h.rpc('team_read_member', { target: 'worker' })).pendingQuestions, []);
  assert.deepEqual((await h.rpc('team_read_member', { target: 'helper' })).pendingApprovals, []);
  await h.rpc('decide_approval', { ...a, target: 'worker' });
  await h.rpc('answer_question', { ...q, target: 'helper' });
  assert.equal(await pa, 'allowed-once'); assert.deepEqual(await pq, { answers });
  assert.deepEqual(h.core.pendingSummary(), { approvals: [], questions: [] });
});

test('only the target turn/end wakes its waiter; revoking the Lead detaches member waits and pending interaction', async t => {
  const h = fixture(t); h.grant(h.lead);
  const wait = () => h.rpc('wait_turn', { target: 'worker', sinceSeq: 0, timeoutMs: 3000 });
  let done = false;
  const waiter = wait().then(result => { done = true; return result; });
  const end = { type: 'turn/end', seq: 1, time: 2, data: { turn: 1, reason: { kind: 'completed' } } };
  await nextTick();
  for (const session of [h.other.session, h.helper.session, { ...h.worker.session }]) h.core.onSessionEvent(session, end);
  await nextTick(); assert.equal(done, false);
  h.worker.status = 'idle'; h.saved.get(h.worker.id).events.push(end);
  h.core.onSessionEvent(h.worker.session, end);
  const result = await waiter;
  assert.equal(result.event, 'turn_end'); assert.equal(result.turnEnd.seq, 1);
  h.worker.status = 'running';
  const rejected = assert.rejects(h.rpc('wait_turn', { target: 'worker', sinceSeq: 1, timeoutMs: 3000 }), { code: 'FORBIDDEN' });
  await nextTick();
  let finishUI;
  const ui = approval(h, h.helper, () => new Promise(resolve => { finishUI = resolve; }));
  const [{ approvalId }] = (await h.rpc('team_read_member', { target: 'helper' })).pendingApprovals;
  h.grants.delete(h.lead.id); h.core.onSessionRevoked(h.lead.id);
  await rejected;
  assert.deepEqual(h.core.pendingSummary().approvals, []);
  h.grant(h.lead);
  await assert.rejects(h.rpc('decide_approval', { target: 'helper', approvalId, decision: 'allow' }), denied);
  finishUI('rejected'); assert.equal(await ui, 'rejected');
});

test('only named direct continuable children are routable; cold status uses the next projection without reading events', async t => {
  const h = fixture(t); h.grant(h.lead); h.cold(h.worker);
  const rec = h.saved.get(h.worker.id);
  rec.projections = { values: { modelSelection: { next: { provider: 'route', model: 'next' }, lastUsed: { model: 'old' } } } };
  const roster = h.rosters.get(h.lead);
  for (const [i, patch] of [{ mode: 'external' }, { mode: 'one-shot' }, { kind: 'diagnostic' }, { depth: 2 },
    { parentId: 'another' }, { path: 'other/name' }, { name: undefined, label: 'stranger' }].entries()) {
    roster.push({ id: 'skip-' + i, name: 'item-' + i, status: 'inactive', ...patch });
  }
  const status = await h.rpc('team_status');
  assert.deepEqual(status.members.map(m => m.target), ['worker', 'helper']);
  assert.equal(status.members[0].model, 'next'); assert.equal(status.members[0].provider, 'route');
  assert.equal(status.members[0].description, 'Task for worker');
  assert.deepEqual(h.observations.map(r => [r.id, r.reads, r.disposed]), [[h.worker.id, 0, true]]);
  rec.events = undefined;
  await assert.rejects(h.rpc('team_read_member', { target: 'worker' }), { code: 'UNAVAILABLE', statusCode: 502 });
  assert.ok(h.observations.at(-1).disposed);
  h.teams.resolveName = async () => h.other.id;
  await assert.rejects(h.rpc('team_read_member', { target: 'worker' }), { code: 'FORBIDDEN' });
});

test('model selection is scoped to the authorized ancestor, never sends a prompt or trusts caller authority', async t => {
  const h = fixture(t); h.cold(h.worker);
  const choice = { provider: 'route', model: 'next', reasoningEffort: 'high' }, args = { target: 'worker', ...choice };
  let attempts = 0;
  h.teams.selectModel = async (id, selection, authority, signal) => {
    attempts++; signal.throwIfAborted(); assert.equal(id, h.worker.id);
    assert.equal(authority.kind, 'ancestor'); assert.equal(authority.agent, h.lead);
    assert.deepEqual(selection, choice); return selection;
  };
  await assert.rejects(h.rpc('team_select_model', args), { code: 'FORBIDDEN' });
  h.grant(h.lead);
  await assert.rejects(h.rpc('team_select_model', { ...args, authority: 'user' }), { code: 'INVALID_REQUEST' });
  assert.equal((await h.rpc('team_select_model', args)).saved, true);
  assert.equal(attempts, 1);
  // Cold maintenance restore disposes its temporary member Agent before selectModel returns;
  // that disposal must not falsely abort the in-flight selection, while Lead disposal still must.
  h.teams.selectModel = async (id, selection, _authority, signal) => {
    h.core.onAgentDisposed({ id });
    assert.equal(signal.aborted, false);
    return selection;
  };
  assert.equal((await h.rpc('team_select_model', args)).saved, true);
  h.teams.selectModel = async (_id, selection, _authority, signal) => {
    h.core.onAgentDisposed({ id: h.lead.id });
    assert.equal(signal.aborted, true);
    return selection;
  };
  await assert.rejects(h.rpc('team_select_model', args), { code: 'UNAVAILABLE' });
  h.teams.selectModel = async () => { throw Object.assign(new Error('private details'), { code: 'PERSISTENCE_UNCONFIRMED' }); };
  await assert.rejects(h.rpc('team_select_model', args), { code: 'UNAVAILABLE' });
});

test('fresh Cordis service proxies per ctx.get(subagents) keep identity, while real service replacement still rejects', async t => {
  const h = fixture(t); h.grant(h.lead);
  h.teams.sendMessage = async (caller, id) => { assert.equal(caller, h.lead); assert.equal(id, h.worker.id); return 'msg-proxy'; };
  const CORDIS_ORIGINAL = Symbol.for('cordis.original');
  let backing = h.teams;
  const wrap = target => new Proxy(target, {
    get(obj, prop, recv) {
      if (prop === CORDIS_ORIGINAL) return obj;
      const val = Reflect.get(obj, prop, recv);
      return typeof val === 'function' ? val.bind(obj) : val;
    },
  });
  h.ctx.get = name => (name === 'subagents' ? wrap(backing) : h.ctx[name]);
  const status = await h.rpc('team_status');
  assert.deepEqual(status.members.map(m => m.target), ['worker', 'helper']);
  const read = await h.rpc('team_read_member', { target: 'worker' });
  assert.equal(read.target, 'worker');
  const sent = await h.rpc('team_send_member', { target: 'worker', text: 'via proxy' });
  assert.equal(sent.accepted, true);

  // Genuine replacement of underlying subagents service mid-call must still fail closed.
  const origList = backing.listDescendants.bind(backing);
  const replacement = { ...backing };
  backing.listDescendants = async (...args) => {
    const res = await origList(...args);
    backing = replacement;
    return res;
  };
  await assert.rejects(h.rpc('team_status'), { code: 'FORBIDDEN' });
});

test('cold-member wake firing agent/created before resident registration completes without false abort, while forged root still aborts', async t => {
  const h = fixture(t); h.grant(h.lead);
  h.cold(h.worker);
  h.teams.sendMessage = async (caller, id, content, { signal }) => {
    assert.equal(caller, h.lead); assert.equal(id, h.worker.id);
    // Simulate SubagentManager emitting agent/created BEFORE populating live resident table:
    // teamScope(waking) returns null while session.header carries valid parentSession + origin.
    const waking = { id: h.worker.id, status: 'idle', options: { subagentDepth: 1 }, session: h.worker.session };
    h.core.onAgentCreated(waking);
    assert.equal(signal.aborted, false, 'legitimate waking cold member must not abort admission');
    h.live.set(h.worker.id, h.worker);
    h.rosters.get(h.lead).find(r => r.id === h.worker.id).status = 'running';
    return 'woken-msg-1';
  };
  const ok = await h.rpc('team_send_member', { target: 'worker', text: 'wake up', requestId: 'wake-ok' });
  assert.equal(ok.accepted, true);
  assert.equal(ok.messageId, 'woken-msg-1');

  // Forged agent with matching id but missing parentSession header must still abort immediately.
  h.cold(h.helper);
  let aborted = false;
  h.teams.sendMessage = async (_caller, _id, _content, { signal }) => {
    const forged = { id: h.helper.id, status: 'idle', options: { subagentDepth: 0 },
      session: { id: h.helper.id, header: { id: h.helper.id, cwd: '/synthetic', createdAt: 1, isSeeded: false } } };
    h.core.onAgentCreated(forged);
    aborted = signal.aborted;
    return 'forged-msg';
  };
  await assert.rejects(h.rpc('team_send_member', { target: 'helper', text: 'forged', requestId: 'wake-forged' }), { code: 'DELIVERY_UNKNOWN' });
  assert.equal(aborted, true);
});

test('deciding a Team member approval cancels deferred remote UI signal and restores request.signal on settle', async t => {
  const h = fixture(t); h.grant(h.lead);
  const orig = new AbortController().signal;
  const req = { agent: h.worker, toolName: 'bash', reason: 'member check', signal: orig };
  let aborted = false, settleReady;
  const ready = new Promise(resolve => { settleReady = resolve; });
  const pending = h.core.handleApprovalRequest(req, () => new Promise((_, reject) => {
    // Mirrors dsh-api-remotes -> dsh-api-gateway reading req.signal on a later microtask.
    queueMicrotask(() => {
      const sig = req.signal;
      sig.addEventListener('abort', () => { aborted = true; reject(sig.reason); }, { once: true });
      settleReady();
    });
  }));
  await ready;
  const [{ approvalId }] = (await h.rpc('team_read_member', { target: 'worker' })).pendingApprovals;
  const res = await h.rpc('decide_approval', { target: 'worker', approvalId, decision: 'allow' });
  assert.equal(res.outcome, 'allowed-once');
  assert.equal(aborted, true);
  assert.equal(await pending, 'allowed-once');
  await nextTick();
  assert.equal(req.signal, orig);
  assert.equal(orig.aborted, false);
});
