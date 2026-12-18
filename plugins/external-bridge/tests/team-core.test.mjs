import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as nextTick } from 'node:timers/promises';
import { createBridgeCore } from '../core.js';

// Two Teams reuse the same human-facing name; object identity, not a field on the Agent, proves membership.
function fixture(t, { service = true } = {}) {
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
    tryMembership(a) { return a && live.get(a.id) === a ? memberships.get(a) : undefined; },
    membership(a) { const m = this.tryMembership(a); assert.ok(m); return m; },
    listMembers(a) { return rosters.get(this.membership(a).root).map(r => ({ ...r })); },
    listTasks(a) { this.membership(a); return []; },
  };
  const ctx = {
    get: key => key === 'sessionPersistence' ? { stat: async id => ({ header: saved.get(id)?.header }) } : key === 'agentTeams' && service ? teams : undefined,
    agents: { get: id => live.get(id) },
    workspaceRegistry: { archivedSessionIds: archived },
    sessionQuery: {
      async listSessions() { return [...saved].map(([id, rec]) => ({ header: rec.header, live: live.has(id) })); },
      async observeSession(id, options) {
        const row = { id, disposed: false, reads: 0 }; observations.push(row);
        assert.equal(options.projectionMode, 'none');
        const rec = saved.get(id); assert.ok(rec);
        return { source: 'prepared', header: rec.header, inheritedEventCount: rec.inheritedEventCount ?? 0, get events() { row.reads++; return rec.events; },
          [Symbol.dispose]() { row.disposed = true; } };
      },
    },
    sessionController: { resolveAgent(id) { wakes.push(id); assert.fail('unexpected wake'); } },
  };
  const store = {
    isEnabled: () => true, isAuthorized: id => grants.has(id), getAuthorization: id => grants.get(id),
    authorizedSessionIds: () => [...grants.keys()], isApprovalAllowed: id => grants.get(id)?.allowApproval === true,
    getPushConfig: () => ({ enabled: false, mode: 'direct' }), recordAudit(entry) { audit.push(entry); },
  };
  const core = createBridgeCore(ctx, store);
  t.after(() => { core.close(); assert.deepEqual(wakes, []); });
  const grant = (a, allowApproval = true) => grants.set(a.id, { authorizedAt: 1, allowApproval });
  const rpc = (method, params = {}) => core.dispatchRpc(method, { sessionId: lead.id, ...params });
  const cold = a => { live.delete(a.id); rosters.get(memberships.get(a).root).find(r => r.id === a.id).status = 'inactive'; };
  return { lead, worker, helper, otherLead, other, teams, core, rpc, grant, grants, archived, live, rosters, saved, observations, cold, ctx, audit };
}

test('official send binds only the verified relay before its receipt and never executes followup as steer', async t => {
  const h = fixture(t); h.grant(h.lead);
  let sends = 0, observed;
  h.teams.sendMessage = async (caller, request) => {
    assert.equal(caller, h.lead); assert.equal(request.target, 'worker'); assert.ok(!request.signal.aborted);
    sends++;
    const data = { id: 'from-native-team', role: 'user', source: { kind: 'agent-message', form: 'relay', senderSessionId: caller.id },
      content: [{ type: 'text', text: 'Team message from coordinator:' }, ...request.content] };
    const scope = h.core.teamScope(h.worker);
    assert.equal(h.core.takeTeamOrigin(h.core.teamScope(h.helper), data), null);
    assert.equal(h.core.takeTeamOrigin(scope, { ...data, source: { ...data.source, senderSessionId: h.otherLead.id } }), null);
    assert.equal(h.core.takeTeamOrigin(scope, { ...data, content: [{ type: 'text', text: 'Team message from lead:' }, ...request.content] }), null);
    observed = h.core.takeTeamOrigin(scope, data);
    assert.equal(h.core.takeTeamOrigin(scope, data), null);
    return { messageId: data.id };
  };
  const params = { target: 'worker', text: 'synthetic', requestId: 'proof', replyTo: { conversationId: 'agy-synthetic', surface: 'cli' } };
  await assert.rejects(h.rpc('team_send_member', { ...params, mode: 'followup' }), { code: 'DELIVERY_MODE_UNAVAILABLE' });
  const first = await h.rpc('team_send_member', params);
  assert.equal(first.messageId, 'from-native-team'); assert.equal(observed.senderConversationId, 'agy-synthetic'); assert.equal(observed.senderSurface, 'cli');
  assert.equal((await h.rpc('team_send_member', params)).deduplicated, true); assert.equal(sends, 1);
});

test('member sends use the same character budget as root sends, not a UTF-8 byte budget', async t => {
  const h = fixture(t); h.grant(h.lead);
  const text = '中'.repeat(11_001);
  assert.ok(Buffer.byteLength(text) > 32_000);
  let sent;
  h.teams.sendMessage = async (_, { content }) => { sent = content.at(-1).text; return { messageId: 'long-message' }; };
  assert.equal((await h.rpc('team_send_member', { target: 'worker', text })).accepted, true);
  assert.ok(sent.endsWith(text));
  await assert.rejects(h.rpc('team_send_member', { target: 'worker', text: '中'.repeat(32_001) }), { code: 'INVALID_REQUEST' });
});

test('hold synchronously aborts native admission and blocks new Team reads until released', async t => {
  const h = fixture(t); h.grant(h.lead); let notify;
  const started = new Promise(r => { notify = r; });
  h.teams.sendMessage = async (lead, { signal }) => new Promise((resolve, reject) => {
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
  const h = fixture(t); h.grant(h.lead); let content;
  h.teams.sendMessage = async (lead, request) => { content = request.content; return { messageId: 'receipt-id' }; };
  const result = await h.rpc('team_send_member', {target: 'worker', text: 'x', replyTo: {conversationId: 'handle-one'}});
  assert.equal(result.messageId, 'receipt-id');
  const scope = h.core.teamScope(h.worker), data = { id: result.messageId, role:'user', source: { kind:'agent-message', form:'relay', senderSessionId:h.lead.id },
    content:[{type:'text',text:'Team message from coordinator:'}, ...content] };
  assert.equal(h.core.takeTeamOrigin(scope, {...data,id:'other-id'}), null);
  assert.equal(h.core.takeTeamOrigin(scope, data).senderConversationId, 'handle-one');
  assert.equal(h.core.takeTeamOrigin(scope, data), null);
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
  h.teams.sendMessage = async (lead, request) => { native = request; admitted(); await new Promise(r => { unlock = r; }); return { messageId: 'approval-switch-send' }; };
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

for (const [reason, dispose] of [
  ['Session was archived', h => h.core.onArchived([h.lead.id])],
  ['Agent disposed', h => h.core.onAgentDisposed(h.lead)],
]) {
  test(`${reason}: release pending root and member interactions and turn waiters`, { timeout: 2000 }, async t => {
    const h = fixture(t); h.grant(h.lead);
    const unavailable = () => Promise.resolve('unavailable');
    const noProvider = () => Promise.reject(Object.assign(new Error('no UI'), { code: 'NO_PROVIDER' }));
    const approvals = [h.lead, h.worker].map(a => approval(h, a, unavailable));
    const questions = [h.lead, h.worker].map(a => assert.rejects(question(h, a, noProvider), { code: 'NO_PROVIDER' }));
    await nextTick();
    assert.equal(h.core.pendingSummary().approvals.length, 2);
    assert.equal(h.core.pendingSummary().questions.length, 2);
    dispose(h);
    assert.deepEqual(h.core.pendingSummary().approvals, []);
    assert.deepEqual(h.core.pendingSummary().questions, []);
    assert.deepEqual(await Promise.all(approvals), ['unavailable', 'unavailable']);
    await Promise.all(questions);

    // A wait with a pending interaction would return immediately, not register a waiter.
    const waiting = fixture(t); waiting.grant(waiting.lead);
    const waits = [{}, { target: 'worker' }].map(params => assert.rejects(
      waiting.rpc('wait_turn', { ...params, timeoutMs: 60_000 }), { code: 'FORBIDDEN', message: reason }));
    await nextTick();
    dispose(waiting);
    await Promise.all(waits);
  });
}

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
