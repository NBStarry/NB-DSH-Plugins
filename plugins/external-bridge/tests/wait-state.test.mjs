import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { createDispatchState } from '../dispatch-state.js';
import { callBridgeRpc } from '../mcp-server.mjs';
import { sidecarTarget } from '../push-sidecar.mjs';
import { makeHostFixture } from './host-fixture.mjs';

const alpha = 'session-alpha', beta = 'session-beta';
const prompt = 'PRIVATE_FIXTURE_PROMPT', answer = 'PUBLIC_FIXTURE_ANSWER';
const empty = { conversations: [] };
const rpc = (f, method, params = {}, options = {}) => callBridgeRpc(method, params, {
  env: { DSH_BRIDGE_ENDPOINT: f.endpointPath }, timeoutMs: 8000, ...options,
});
const getDispatch = (f, { sessionId, messageId }) => rpc(f, 'get_dispatch_status', { sessionId, messageId });
const waitState = (f, surface) => rpc(f, 'push_wait_state', { surface });
const send = (f, fields) => rpc(f, 'send_message', { sessionId: alpha, text: prompt, ...fields });

async function post(f, route, body) {
  const response = await f.uiCall('/api/external-bridge' + route, 'POST', body);
  assert.equal(response.status, 200, JSON.stringify(response.data));
  return response.data;
}
const authorize = (f, sessionId, authorized = true) => post(f, '/sessions/authorize', { sessionId, authorized });
async function setup(t) {
  const f = makeHostFixture();
  t.after(() => f.unload());
  await post(f, '/toggle', { enabled: true });
  await authorize(f, alpha);
  await post(f, '/push/config', { enabled: true, mode: 'sidecar', agentapiPath: join(f.root, 'unused-agentapi') });
  return f;
}
function emit(f, type, ...args) {
  for (const listener of f.listeners.get(type) ?? []) listener(...args);
}
function append(f, type, data, surfaceOp) {
  const event = { type, data, surfaceOp, seq: f.agent1.session.seq, time: Date.now() };
  f.events.push(event);
  emit(f, 'session/event', f.agent1.session, event);
  return event;
}
function watch(t, target, leaseId, workerId) {
  // Keep the real NDJSON execution permit open until ACK, rather than reading to EOF.
  const signal = AbortSignal.any([t.signal, AbortSignal.timeout(8000)]);
  return new Promise((resolve, reject) => {
    const req = http.request({ socketPath: target.socketPath, path: '/rpc', method: 'POST', agent: false, signal,
      headers: { authorization: `Bearer ${target.token}`, 'content-type': 'application/json' } }, res => {
      res.once('aborted', () => reject(new Error('Watch response interrupted')));
      res.once('error', reject);
      res.once('end', () => reject(new Error('Watch ended before permit')));
      let buffer = '';
      res.setEncoding('utf8');
      res.on('data', chunk => {
        buffer += chunk;
        if (!buffer.includes('\n')) return;
        try {
          assert.equal(res.statusCode, 200);
          assert.equal(res.headers['content-type'], 'application/x-ndjson');
          const frame = JSON.parse(buffer.slice(0, buffer.indexOf('\n')));
          assert.equal(frame.leaseId, leaseId);
          resolve(frame.job);
        } catch (error) { reject(error); }
      });
    });
    req.once('error', reject);
    t.after(() => req.destroy());
    req.end(JSON.stringify({ method: 'push_watch', params: { leaseId, workerId } }));
  });
}
const waitRow = (receipt, state) => ({ sessionId: receipt.sessionId, title: `Title for ${receipt.sessionId}`, state, startedAt: receipt.sentAt });
const group = (conversationId, state, sessions, count = sessions.length) => ({ conversationId, state, count, sessions });

test('dispatch follows its own admitted turn and is delivered only by the matching Unix watch and ACK', async t => {
  const f = await setup(t);
  const workerId = 'cli-fixture', wrongWorker = 'ide-fixture';
  const pull = rpc(f, 'push_pull', { surface: 'cli', workerId }, { signal: t.signal });
  pull.catch(() => {});
  const deadline = Date.now() + 5000;
  while (!(await rpc(f, 'list_authorized_sessions')).push.relays.some(r => r.surface === 'cli' && r.count === 1)) {
    assert.ok(Date.now() < deadline, 'CLI relay did not register');
    await pause(10);
  }

  const fields = { requestId: 'original-fixture-request', replyTo: { conversationId: 'AGY-CLI', title: 'Fixture peer', surface: 'cli' } };
  const receipt = await send(f, fields);
  const { sessionId, messageId, sessionTitle, sentAt } = receipt;
  assert.equal(sessionId, alpha);
  assert.equal(sessionTitle, 'Title for session-alpha');
  assert.ok(Number.isFinite(sentAt) && sentAt > 0);
  assert.deepEqual(receipt, { accepted: true, sessionId, mode: 'steer', wasRunning: true, messageId, beforeSeq: 1,
    status: 'running', pendingApprovals: [], pendingQuestions: [], sessionTitle, dispatchState: 'queued', relayOnline: 1, pushEnabled: true, sentAt });
  const [message] = f.agent1.steered;
  assert.equal(message.id, messageId);
  assert.deepEqual(message.content, [{ type: 'text', text: '[From Antigravity: AGY-CLI]\n\n' + prompt }]);
  assert.equal(message.source.requestId, fields.requestId);
  assert.equal(message.source.senderConversationId, fields.replyTo.conversationId);
  assert.equal(message.source.senderSurface, fields.replyTo.surface);

  assert.deepEqual(await send(f, fields), { ...receipt, deduplicated: true });
  assert.equal(f.agent1.steered.length, 1);
  const assertState = async (dispatchState, sessionStatus = 'running', relayOnline = 1) => {
    const { elapsedMs, ...metadata } = await getDispatch(f, receipt);
    assert.ok(Number.isFinite(elapsedMs) && elapsedMs >= 0);
    assert.deepEqual(metadata, { sessionId, messageId, sessionTitle, dispatchState, relayOnline, pushEnabled: true,
      sentAt, surface: 'cli', sessionStatus });
    assert.deepEqual(await waitState(f, 'cli'), dispatchState === 'delivered' ? empty : {
      conversations: [group('AGY-CLI', dispatchState, [waitRow(receipt, dispatchState)])],
    });
  };
  await assertState('queued');
  assert.deepEqual(await waitState(f, 'app'), empty);
  append(f, 'agent/inbox/spliced', { target: 'next-step', start: 0, inserted: [message] });
  append(f, 'user/message', message, 'append'); // Without an open turn this is not an admission.
  append(f, 'turn/start', { turn: 2 });
  append(f, 'user/message', message, { replace: 0 });
  append(f, 'turn/end', { turn: 2, reason: { kind: 'completed' } });
  await assertState('queued');

  append(f, 'turn/start', { turn: 3 });
  append(f, 'user/message', message, 'append');
  append(f, 'turn/end', { turn: 4, reason: { kind: 'completed' } });
  await assertState('running');
  append(f, 'assistant/message', { turn: 3, message: { content: [{ type: 'text', text: answer }] } }, 'append');
  const end = append(f, 'turn/end', { turn: 3, reason: { kind: 'completed' } });
  f.agent1.status = 'idle';
  const { leaseId } = await pull;
  assert.ok(leaseId);
  await assertState('delivering', 'idle');
  const ack = (worker, lease = leaseId) => rpc(f, 'push_ack', { workerId: worker, leaseId: lease, code: 'OK' });
  assert.deepEqual(await ack(workerId), { accepted: false }, 'a lease alone is not a permit');
  await assert.rejects(rpc(f, 'push_watch', { leaseId, workerId: wrongWorker }), { code: 'INVALID_LEASE' });
  const job = await watch(t, sidecarTarget(f.endpointPath), leaseId, workerId);
  assert.equal(job.conversationId, 'AGY-CLI');
  assert.deepEqual(JSON.parse(job.body.split('\n').at(-1)), { sessionId, title: sessionTitle, event: 'turn/end',
    requestId: fields.requestId, turn: 3, seq: end.seq, reason: 'completed', assistant: answer });
  assert.deepEqual(await ack(wrongWorker), { accepted: false });
  assert.deepEqual(await ack(workerId, 'unrelated-lease'), { accepted: false });
  await assertState('delivering', 'idle');
  assert.deepEqual(await ack(workerId), { accepted: true });
  await assertState('delivered', 'idle', 0);
  const terminalDuplicate = await send(f, fields);
  assert.equal(terminalDuplicate.deduplicated, true);
  assert.equal(terminalDuplicate.dispatchState, 'delivered');
  assert.equal(terminalDuplicate.elapsedMs, (await getDispatch(f, receipt)).elapsedMs);
  assert.equal(f.agent1.steered.length, 1);
  assert.deepEqual(await ack(workerId), { accepted: false });
});

test('wait-state groups only exact-surface active dispatches; discard, failure and policy remove them', async t => {
  const f = await setup(t);
  const other = { ...f.agent1, id: beta, steered: [], session: { ...f.agent1.session, id: beta, header: { id: beta, cwd: '/repo' } } };
  f.liveAgents.set(beta, other);
  await authorize(f, beta);

  const local = await send(f); // A legacy sender is admitted before the session is bound.
  const app = await send(f, { replyTo: { conversationId: 'AGY-Shared' } });
  const app2 = await send(f, { replyTo: { conversationId: 'AGY-Shared', surface: 'app' } });
  const otherApp = await send(f, { sessionId: beta, replyTo: { conversationId: 'AGY-Shared', surface: 'app' } });
  const ide = await send(f, { replyTo: { conversationId: 'AGY-Shared', surface: 'ide' } });
  const [localMessage, appMessage, app2Message] = f.agent1.steered;
  assert.equal((await getDispatch(f, app)).surface, 'app');
  assert.equal((await getDispatch(f, app)).relayOnline, 0);
  assert.deepEqual(await waitState(f, 'ide'), { conversations: [group('AGY-Shared', 'queued', [waitRow(ide, 'queued')])] });
  assert.deepEqual(await waitState(f, 'cli'), empty);
  await assert.rejects(waitState(f, 'App'), { code: 'INVALID_REQUEST' });
  await assert.rejects(rpc(f, 'push_wait_state'), { code: 'INVALID_REQUEST' });
  await assert.rejects(getDispatch(f, { ...app, sessionId: beta }), { code: 'NOT_FOUND' });
  await assert.rejects(getDispatch(f, local), { code: 'NOT_FOUND' });

  append(f, 'turn/start', { turn: 2 });
  append(f, 'user/message', appMessage, 'append');
  append(f, 'user/message', localMessage, 'append');
  assert.deepEqual(await waitState(f, 'app'), { conversations: [group('AGY-Shared', 'running', [
    { ...waitRow(app, 'running'), startedAt: Math.min(app.sentAt, app2.sentAt) }, waitRow(otherApp, 'queued'),
  ], 3)] });
  emit(f, 'agent/inbox/discarded', { agent: other, message: app2Message });
  assert.equal((await getDispatch(f, app2)).dispatchState, 'queued', 'a different session cannot discard the receipt');
  emit(f, 'agent/inbox/discarded', { agent: f.agent1, message: app2Message });
  assert.equal((await getDispatch(f, app2)).dispatchState, 'cancelled');
  append(f, 'turn/end', { turn: 2, reason: { kind: 'error', error: { message: 'PRIVATE_FIXTURE_ERROR' } } });
  assert.equal((await getDispatch(f, app)).dispatchState, 'delivering');
  const workerId = 'failed-relay';
  const { leaseId } = await rpc(f, 'push_pull', { surface: 'app', workerId });
  await watch(t, sidecarTarget(f.endpointPath), leaseId, workerId);
  assert.deepEqual(await rpc(f, 'push_ack', { leaseId, workerId, code: 'CLI_FAILED' }), { accepted: true });
  const failed = await getDispatch(f, app);
  assert.equal(failed.dispatchState, 'failed');
  assert.equal(failed.errorCode, 'CLI_FAILED');
  await pause(10);
  assert.equal((await getDispatch(f, app)).elapsedMs, failed.elapsedMs);
  assert.doesNotMatch(JSON.stringify(failed), /PRIVATE_FIXTURE/);
  assert.deepEqual(await waitState(f, 'app'), { conversations: [group('AGY-Shared', 'queued', [waitRow(otherApp, 'queued')])] });

  await authorize(f, beta, false);
  await assert.rejects(getDispatch(f, otherApp), { code: 'NOT_FOUND' });
  assert.deepEqual(await waitState(f, 'app'), empty);
  await post(f, '/sessions/push', { sessionId: alpha, mode: 'off' });
  assert.deepEqual(await waitState(f, 'ide'), empty);
  assert.equal((await getDispatch(f, ide)).pushEnabled, false);

  await authorize(f, beta);
  const active = await send(f, { sessionId: beta, replyTo: { conversationId: 'AGY-Active' } });
  assert.deepEqual(await waitState(f, 'app'), { conversations: [group('AGY-Active', 'queued', [waitRow(active, 'queued')])] });
  await post(f, '/push/config', { enabled: false });
  assert.deepEqual(await waitState(f, 'app'), empty);
  assert.equal((await getDispatch(f, active)).pushEnabled, false);
  assert.equal((await getDispatch(f, active)).dispatchState, 'cancelled');
  const initiallyOff = await send(f, { sessionId: beta, replyTo: { conversationId: 'AGY-Active' } });
  assert.equal(initiallyOff.dispatchState, 'push_disabled');
});

test('native pending interactions only affect the admitted dispatch; clearQueue preserves or discards the followup', async t => {
  const f = await setup(t);
  f.ctx.agents.turnBoundaryOf = () => ({ lastTurn: 2, openTurnStartSeq: 2 });
  const active = await send(f, { replyTo: { conversationId: 'AGY-Active' } });
  const follow = await send(f, { mode: 'followup', replyTo: { conversationId: 'AGY-Active' } });
  const [admitted, notAdmitted] = f.agent1.steered;
  append(f, 'turn/start', { turn: 2 });
  append(f, 'user/message', admitted, 'append');
  const ac = new AbortController();
  t.after(() => ac.abort());
  const onApproval = f.listeners.get('approval/request')[0], onQuestion = f.listeners.get('user-questions/request')[0];
  const approval = onApproval({ agent: f.agent1, signal: ac.signal, toolName: 'fixture' }, () => 'unavailable');
  assert.equal((await getDispatch(f, active)).dispatchState, 'waiting_approval');
  assert.equal((await getDispatch(f, follow)).dispatchState, 'queued');
  const { pendingApprovals } = await rpc(f, 'read_recent', {sessionId:alpha});
  await rpc(f, 'decide_approval', {sessionId:alpha,approvalId:pendingApprovals[0].approvalId,decision:'allow'});
  assert.equal(await approval, 'allowed-once');
  assert.equal((await getDispatch(f, active)).dispatchState, 'running');
  const q = onQuestion({agent:f.agent1,signal:ac.signal,questions:[{id:'q1',question:'test',options:[{label:'Yes'}]}]}, () => Promise.reject(Object.assign(new Error('unused'),{code:'NO_PROVIDER'})));
  assert.equal((await getDispatch(f, active)).dispatchState, 'waiting_question');
  const { pendingQuestions } = await rpc(f, 'read_recent', {sessionId:alpha});
  await rpc(f, 'answer_question', {sessionId:alpha,questionRequestId:pendingQuestions[0].questionRequestId,answers:[{id:'q1',selected:['Yes']}]});
  assert.deepEqual(await q, {answers:[{id:'q1',selected:['Yes']}]});
  assert.equal((await getDispatch(f, active)).dispatchState, 'running');
  f.agent1.cancel = (_cause, {keepInbox}) => { if (!keepInbox) emit(f, 'agent/inbox/discarded', {agent:f.agent1,message:notAdmitted}); };
  await rpc(f, 'cancel_turn', {sessionId:alpha,clearQueue:false});
  assert.equal((await getDispatch(f, follow)).dispatchState, 'queued');
  await rpc(f, 'cancel_turn', {sessionId:alpha,clearQueue:true});
  assert.equal((await getDispatch(f, follow)).dispatchState, 'cancelled');
});

test('UI-only interactions remain visible without details or control, including across permission changes and turns', async t => {
  const f = await setup(t), sessionId = alpha;
  let turn = 2;
  f.ctx.agents.turnBoundaryOf = () => ({ lastTurn: turn });
  const first = await send(f, { replyTo: { conversationId: 'AGY-UI-Only' } });
  append(f, 'turn/start', { turn });
  append(f, 'user/message', f.agent1.steered.at(-1), 'append');
  let resolveApproval, resolveQuestion, resolveNext;
  const uiApproval = new Promise(r => { resolveApproval = r; });
  const onApproval = f.listeners.get('approval/request')[0], onQuestion = f.listeners.get('user-questions/request')[0];
  const started = onApproval({ agent: f.agent1, toolName: 'PRIVATE_FIXTURE_TOOL' }, () => uiApproval);
  const external = await rpc(f, 'read_recent', { sessionId });
  assert.equal(external.pendingApprovals.length, 1);
  await post(f, '/sessions/authorize', { sessionId, authorized: true, allowApproval: false });
  assert.equal((await getDispatch(f, first)).dispatchState, 'waiting_approval');
  await assert.rejects(rpc(f, 'decide_approval', { sessionId, approvalId: external.pendingApprovals[0].approvalId, decision: 'allow' }), { code: 'FORBIDDEN' });
  const uiQuestion = new Promise(r => { resolveQuestion = r; });
  const question = onQuestion({ agent: f.agent1, questions: [{ id: 'PRIVATE_FIXTURE_ID', question: 'PRIVATE_FIXTURE_QUESTION' }] }, () => uiQuestion);
  const externalAfter = await rpc(f, 'read_recent', { sessionId });
  assert.deepEqual(externalAfter.pendingApprovals, []); assert.deepEqual(externalAfter.pendingQuestions, []);
  assert.doesNotMatch(JSON.stringify(await waitState(f, 'app')), /PRIVATE_FIXTURE/);
  assert.equal((await getDispatch(f, first)).dispatchState, 'waiting_approval');
  resolveApproval('allowed-once'); assert.equal(await started, 'allowed-once');
  assert.equal((await getDispatch(f, first)).dispatchState, 'waiting_question');
  append(f, 'turn/end', { turn, reason: { kind: 'aborted' } });
  const second = await send(f, { replyTo: { conversationId: 'AGY-UI-Only' } });
  turn++; append(f, 'turn/start', { turn });
  append(f, 'user/message', f.agent1.steered.at(-1), 'append');
  const nextRequest = onApproval({ agent: f.agent1, toolName: 'PRIVATE_FIXTURE_NEXT' }, () => new Promise(r => { resolveNext = r; }));
  resolveQuestion({ answers: [] }); assert.deepEqual(await question, { answers: [] });
  assert.equal((await getDispatch(f, first)).dispatchState, 'cancelled');
  assert.equal((await getDispatch(f, second)).dispatchState, 'waiting_approval');
  resolveNext('allowed-once'); assert.equal(await nextRequest, 'allowed-once');
  assert.equal((await getDispatch(f, second)).dispatchState, 'running');
});

test('dispatch tracking expires with a controlled clock and stays bounded', () => {
  let clock = 100;
  const state = createDispatchState({ now: () => clock, limit: 2, ttlMs: 10, terminalTtlMs: 15 });
  const add = (sessionId, messageId) => state.add({ sessionId, messageId, pushEnabled: true });
  const active = add(alpha, 'active');
  const terminal = add(alpha, 'terminal');
  assert.equal(state.update(terminal, 'cancelled'), true);
  clock = 105;
  const newest = add(beta, 'newest');
  assert.equal(state.get(alpha, 'terminal'), terminal);
  const overCap = add(beta, 'overCap');
  assert.equal(overCap.dispatchState, 'failed');
  assert.equal(overCap.errorCode, 'TRACKING_CAPACITY');
  assert.equal(overCap.finishedAt, 105);
  const disabled = state.add({ sessionId: beta, messageId: 'disabled', pushEnabled: false });
  assert.equal(disabled.dispatchState, 'push_disabled');
  assert.equal(state.get(alpha, 'active'), active);
  assert.equal(state.get(beta, 'newest'), newest);
  clock = 109;
  assert.equal(state.get(alpha, 'active'), active);
  clock = 110;
  assert.deepEqual(state.forSession(alpha), [terminal]);
  assert.equal(state.update(active, 'running'), false);
  assert.equal(state.get(beta, 'newest'), newest);
  clock = 115;
  assert.equal(state.get(alpha, 'terminal'), undefined);
  assert.equal(state.get(beta, 'newest'), undefined);
  assert.equal(state.get(beta, 'overCap'), overCap);
  clock = 120;
  assert.deepEqual(state.forSurface('app'), []);
});

const peer = { conversationId: 'AGY-delegation', surface: 'cli' };
const run = { id: 'child-session', parentSessionId: alpha, provider: 'local', local: true, runId: 'child-run' };
const remote = { ...run, id: 'external', runId: 'external-run', provider: 'remote', local: false };
const notice = (senderSessionId, kind = 'subagent-settled') => ({ role: 'user', id: 'notice-' + senderSessionId,
  source: { senderSessionId, kind, form: kind === 'agent-message' ? 'relay' : 'notice' }, content: [{ type: 'text', text: prompt }] });
const queue = async f => (await f.uiCall('/api/external-bridge/status')).data.pushStatus;
const finishRun = (f, info) => emit(f, 'subagent/end', { ...info, stopReason: 'completed' });
function begin(f, turn, message) {
  f.agent1.status = 'running';
  append(f, 'turn/start', { turn });
  if (message) append(f, 'user/message', message, 'append');
}
function finish(f, turn, kind = 'completed') {
  append(f, 'assistant/message', { turn, message: { content: [{ type: 'text', text: answer + turn }] } }, 'append');
  append(f, 'turn/end', { turn, reason: { kind } });
  f.agent1.status = 'idle';
}

async function withRelay(t) {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now); // Advance the real queue's delivery slots and the core TTL together.
  const f = await setup(t);
  f.agent1.inbox = { nextTurn: [], nextStep: [] };
  async function receive(code = 'OK') {
    now += 4000;
    const workerId = 'cli-worker';
    assert.ok((await queue(f)).queueLength, 'missing queued return notice');
    const { leaseId } = await rpc(f, 'push_pull', { workerId, surface: 'cli' });
    const job = await watch(t, sidecarTarget(f.endpointPath), leaseId, workerId);
    assert.doesNotMatch(job.body, /PRIVATE_FIXTURE/);
    const data = JSON.parse(job.body.split('\n').at(-1));
    assert.equal(data.sessionId, alpha);
    assert.deepEqual(await rpc(f, 'push_ack', { workerId, leaseId, code }), { accepted: true });
    return { conversationId: job.conversationId, data };
  }
  return { f, receive, advance(ms) { now += ms; } };
}

async function delegate(t, { published = run, resident = published?.local, queued, allowApproval = true } = {}) {
  const { f, receive, advance } = await withRelay(t), lead = f.agent1, events = [];
  const child = { id: run.id, status: 'running', options: { subagentDepth: 1 }, session: { id: run.id, firstLiveSeq: 0,
    header: { id: run.id, origin: 'subagent', parentSession: alpha, delegationDepth: 1 },
    get seq() { return events.length; }, snapshotEvents: () => events } };
  const service = { rootOf: a => a === child ? lead : a, namesOf: a => a === child ? { self: 'worker', parent: 'lead' } : { self: 'lead' } };
  f.ctx.get = key => key === 'subagents' ? service : undefined;
  f.ctx.agents.list = () => [...f.liveAgents.values()];
  await post(f, '/sessions/authorize', { sessionId: alpha, authorized: true, allowApproval });
  const receipt = await send(f, { requestId: 'original', replyTo: peer });
  begin(f, 2, lead.steered[0]);
  if (resident) f.liveAgents.set(child.id, child);
  if (published) emit(f, 'subagent/start', published);
  if (queued) lead.inbox.nextStep.push(queued);
  if (queued && published) {
    if (resident) { f.liveAgents.delete(child.id); emit(f, 'agent/disposed', { agent: child }); }
    finishRun(f, published);
  }
  finish(f, 2);
  if (!published && !resident && !queued) lead.status = 'running'; // Still busy while the ACK arrives.
  const check = async state => assert.deepEqual(await waitState(f, 'cli'), state ? {
    conversations: [group(peer.conversationId, state, [waitRow(receipt, state)])],
  } : empty);
  async function deliver(turn, code = 'OK') {
    const { conversationId, data } = await receive(code);
    assert.equal(conversationId, peer.conversationId);
    if (typeof turn === 'number') {
      assert.equal(data.requestId, 'original'); assert.equal(data.turn, turn); assert.equal(data.assistant, answer + turn);
    } else { assert.equal(data.event, turn); assert.equal(data.target, 'worker'); }
  }
  await deliver(2);
  assert.equal((await getDispatch(f, receipt)).dispatchState, 'delivered');
  await check(published || resident || queued ? 'running' : null);
  assert.deepEqual(await waitState(f, 'ide'), empty);
  return { f, lead, child, events, deliver, check, receive, advance };
}

function claim(f, message, turn = 2) {
  emit(f, 'agent/inbox/claimed', { agent: f.agent1, message, turn });
}
function returnClaim(f, message, kind, turn = 2) {
  f.agent1.inbox.nextTurn.unshift(message);
  append(f, 'agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 0, inserted: [message] });
  const reason = kind === 'error' ? { kind, error: { message: 'MODEL_SWITCH_COMPACTION_FAILED' } } : { kind };
  append(f, 'turn/end', { turn, reason });
  f.agent1.status = 'idle';
}

for (const kind of ['error', 'blocked', 'aborted', 'completed', 'max-tokens']) test('root claim returned before commit: ' + kind, async t => {
  const { f, receive } = await withRelay(t);
  const untouched = kind === 'completed' || kind === 'max-tokens';
  if (kind === 'aborted') await post(f, '/push/config', { defaultConversationId: 'Static-Fallback' });
  const receipt = await send(f, { requestId: 'pre-step', replyTo: peer }), [message] = f.agent1.steered;
  const state = async expected => assert.equal((await getDispatch(f, receipt)).dispatchState, expected);
  begin(f, 2); claim(f, message);
  await state('queued'); assert.equal((await queue(f)).queueLength, 0);
  returnClaim(f, message, kind);
  if (untouched) {
    await state('queued'); assert.equal((await queue(f)).queueLength, 0);
    assert.deepEqual(await waitState(f, 'cli'), { conversations: [group(peer.conversationId, 'queued', [waitRow(receipt, 'queued')])] });
    return;
  }
  const cancelled = kind === 'aborted';
  await state(cancelled ? 'cancelled' : 'delivering');
  assert.deepEqual(await waitState(f, 'cli'), cancelled ? empty : {
    conversations: [group(peer.conversationId, 'delivering', [waitRow(receipt, 'delivering')])],
  });
  const { conversationId, data } = await receive();
  assert.equal(conversationId, peer.conversationId);
  assert.deepEqual([data.event, data.reason, data.turn, data.requestId, data.assistant], ['turn/end', kind, 2, 'pre-step', '']);
  if (kind === 'error') assert.equal(data.error, 'MODEL_SWITCH_COMPACTION_FAILED');
  await state(cancelled ? 'cancelled' : 'delivered');
  assert.deepEqual(await waitState(f, 'cli'), empty); assert.equal((await queue(f)).queueLength, 0);
  if (kind !== 'error') return;
  const retry = f.agent1.inbox.nextTurn.shift();
  begin(f, 3); claim(f, retry, 3);
  append(f, 'user/message', retry, 'append'); finish(f, 3);
  const second = await receive();
  assert.deepEqual([second.conversationId, second.data.requestId, second.data.assistant], [peer.conversationId, 'pre-step', answer + 3]);
  await state('delivered'); assert.equal((await queue(f)).queueLength, 0);
});

for (const source of ['user', 'subagent-settled', 'bridge', 'bridge error']) {
  test('mid-turn grant keeps the default silent on an uncommitted claim: ' + source, async t => {
    const { f, receive } = await withRelay(t);
    await authorize(f, alpha, false);
    await post(f, '/push/config', { defaultConversationId: 'Static-Fallback' });
    begin(f, 2);
    const openTurnStartSeq = f.events.at(-1).seq;
    f.ctx.agents.turnBoundaryOf = () => ({ openTurnStartSeq, lastTurn: 2 });
    await post(f, '/sessions/authorize', { sessionId: alpha, authorized: true, allowApproval: true });
    const receipt = source.startsWith('bridge') && await send(f, { requestId: 'mid-turn', replyTo: peer });
    const message = receipt ? f.agent1.steered[0] : source === 'user' ? { role: 'user', id: 'web', source: { kind: 'user' } } : notice(run.id);
    claim(f, message);
    const ui = Promise.withResolvers();
    const pending = f.listeners.get('approval/request')[0]({ agent: f.agent1, toolName: 'tool' }, () => ui.promise);
    assert.equal((await queue(f)).queueLength, 0, 'no approval fallback');
    ui.resolve('allowed-once'); await pending;
    if (source === 'bridge error') {
      returnClaim(f, message, 'error');
      assert.equal((await getDispatch(f, receipt)).dispatchState, 'delivering');
      const { conversationId, data } = await receive();
      assert.deepEqual([conversationId, data.requestId, data.reason], [peer.conversationId, 'mid-turn', 'error']);
      assert.equal((await getDispatch(f, receipt)).dispatchState, 'delivered');
      assert.deepEqual(await waitState(f, 'cli'), empty);
    } else {
      finish(f, 2);
      if (receipt) assert.equal((await getDispatch(f, receipt)).dispatchState, 'queued');
    }
    assert.equal((await queue(f)).queueLength, 0, 'no turn/end fallback');
  });
}

test('root claims cannot route a pending approval or a different turn failure', async t => {
  const { f } = await withRelay(t);
  await post(f, '/sessions/authorize', { sessionId: alpha, authorized: true, allowApproval: true });
  const receipt = await send(f, { replyTo: peer }), [message] = f.agent1.steered;
  begin(f, 2); claim(f, message);
  const ui = Promise.withResolvers();
  const pending = f.listeners.get('approval/request')[0]({ agent: f.agent1, toolName: 'tool' }, () => ui.promise);
  assert.equal((await queue(f)).queueLength, 0); ui.resolve('allowed-once'); await pending;
  returnClaim(f, message, 'completed');
  begin(f, 3); claim(f, message, 2);
  append(f, 'turn/end', { turn: 3, reason: { kind: 'error' } });
  assert.equal((await queue(f)).queueLength, 0); assert.equal((await getDispatch(f, receipt)).dispatchState, 'queued');
});

test('a failed second-step steer settles both dispatches and preserves the other committed caller', async t => {
  const { f, receive } = await withRelay(t);
  const first = await send(f, { requestId: 'step-one', replyTo: peer });
  const [message] = f.agent1.steered;
  begin(f, 2); claim(f, message); append(f, 'user/message', message, 'append');
  // Before bindings, persisted messages in one turn could have different return peers.
  append(f, 'user/message', { ...message, id: 'legacy', source: { ...message.source, senderConversationId: 'Other', requestId: 'old' } }, 'append');
  append(f, 'assistant/message', { turn: 2, message: { content: [{ type: 'text', text: answer }] } }, 'append');
  const second = await send(f, { requestId: 'step-two', replyTo: peer }), steer = f.agent1.steered[1];
  const states = async () => Promise.all([first, second].map(async r => (await getDispatch(f, r)).dispatchState));
  claim(f, steer); assert.deepEqual(await states(), ['running', 'queued']);
  returnClaim(f, steer, 'error'); assert.deepEqual(await states(), ['delivering', 'delivering']);
  assert.equal((await queue(f)).queueLength, 2);
  const jobs = [await receive(), await receive()];
  assert.deepEqual(jobs.map(j => [j.conversationId, j.data.requestId]).sort(), [[peer.conversationId, 'step-two'], ['Other', 'old']]);
  assert.ok(jobs.every(j => j.data.reason === 'error' && j.data.assistant === answer));
  assert.deepEqual(await states(), ['delivered', 'delivered']); assert.deepEqual(await waitState(f, 'cli'), empty);
});

test('a claimed manual message prevents uncommitted settlement from inheriting the Lead caller', async t => {
  const { f } = await delegate(t, { published: remote });
  const message = notice(remote.id);
  begin(f, 3); claim(f, message, 3); claim(f, { id: 'web', role: 'user', source: { kind: 'user' } }, 3);
  returnClaim(f, message, 'error', 3); assert.equal((await queue(f)).queueLength, 0);
});

for (const source of ['subagent-settled', 'agent-message']) test('delegation: returned ' + source + ' does not re-arm after failure', async t => {
  const { f, check, receive } = await delegate(t, { published: remote });
  const message = notice(remote.id, source);
  begin(f, 3); claim(f, message, 3); finishRun(f, remote);
  returnClaim(f, message, 'error', 3); await check('delivering');
  const { conversationId, data } = await receive();
  assert.deepEqual([conversationId, data.requestId, data.turn, data.error], [peer.conversationId, 'original', 3, 'MODEL_SWITCH_COMPACTION_FAILED']);
  await check(null); assert.equal((await queue(f)).queueLength, 0);
});

test('delegation: child disposal precedes settlement; only the last inherited Lead ACK clears the wait', async t => {
  const { f, lead, deliver, check, child } = await delegate(t);
  f.liveAgents.delete(child.id); emit(f, 'agent/disposed', { agent: child });
  lead.inbox.nextTurn.push(notice(child.id)); finishRun(f, run);
  await check('running');
  begin(f, 3, lead.inbox.nextTurn.shift());
  emit(f, 'subagent/start', remote); finish(f, 3);
  await deliver(3); await check('running');
  // A native wake can consume the inbox and start a turn before end, but commit the message later.
  begin(f, 4); finishRun(f, remote); await check('running');
  append(f, 'user/message', notice(remote.id), 'append'); finish(f, 4);
  await check('delivering'); await deliver(4); await check(null);
  assert.equal((await queue(f)).queueLength, 0);
});

for (const published of [run, remote]) test('delegation: queued relay outlives early ' + published.provider + ' end', async t => {
  const { f, lead, check, deliver } = await delegate(t, { published, queued: notice(published.id, 'agent-message') });
  begin(f, 3, lead.inbox.nextStep.shift()); finish(f, 3);
  await check('delivering'); await deliver(3); await check(null);
});

test('delegation: nested external relay survives sender retirement, unrelated relay has no return address', async t => {
  const { f, lead, check, deliver } = await delegate(t, { published: remote });
  const nested = { ...remote, parentSessionId: remote.id, id: 'nested', runId: 'nested-run' };
  emit(f, 'subagent/start', nested); finishRun(f, remote);
  begin(f, 3, notice('unrelated', 'agent-message')); finish(f, 3);
  assert.equal((await queue(f)).queueLength, 0); await check('running');
  lead.inbox.nextStep.push(notice(nested.id, 'agent-message')); finishRun(f, nested);
  await check('running'); begin(f, 4, lead.inbox.nextStep.shift()); finish(f, 4);
  await check('delivering'); await deliver(4, 'CLI_FAILED'); await check(null);
});

for (const allowApproval of [false, true]) test('delegation: UI waits survive push permission=' + allowApproval, async t => {
  const { f, child, check, events, deliver } = await delegate(t, { allowApproval });
  function childEvent(type, data) {
    const event = { type, data, time: Date.now(), seq: events.length };
    events.push(event); emit(f, 'session/event', child.session, event);
  }
  childEvent('turn/start', { turn: 1 });
  const question = Promise.withResolvers(), approval = Promise.withResolvers();
  const ask = f.listeners.get('user-questions/request')[0]({ agent: child, questions: [{ id: 'q', question: 'Continue?' }] }, () => question.promise);
  await check('waiting_question');
  if (allowApproval) await deliver('user-questions/request');
  const use = f.listeners.get('approval/request')[0]({ agent: child, toolName: 'tool' }, () => approval.promise);
  await check('waiting_approval');
  if (allowApproval) await deliver('approval/request');
  assert.equal((await queue(f)).queueLength, 0);
  approval.resolve('allowed-once'); await use; await check('waiting_question');
  question.resolve({ answers: [] }); await ask; await check('running');
  childEvent('turn/end', { turn: 1, reason: { kind: 'completed' } });
  assert.equal((await queue(f)).queueLength, 0, 'delegated child replies belong to the Lead');
});

test('delegation: a dropped final notice must not strand delivering on a paused relay', async t => {
  const { f, child, deliver, check } = await delegate(t);
  const ui = Promise.withResolvers();
  const result = f.listeners.get('approval/request')[0]({ agent: child, toolName: 'tool' }, () => ui.promise);
  await deliver('approval/request', 'CLI_DENIED'); ui.resolve('rejected'); await result;
  begin(f, 3, notice(run.id)); child.status = 'idle'; finishRun(f, run); finish(f, 3);
  assert.equal((await queue(f)).recent[0].status, 'dropped'); await check(null);
});

test('delegation: a running Lead alone does not arm a delegation at turn/end', async t => {
  const { f } = await delegate(t, { published: null });
  await post(f, '/push/config', { defaultConversationId: 'Static-Fallback' });
  begin(f, 3, notice(run.id)); finish(f, 3);
  assert.equal((await queue(f)).queueLength, 0);
});

test('delegation: an already queued settlement keeps the Lead waiting only until discarded', async t => {
  const { f, lead, check } = await delegate(t, { published: null, queued: notice(run.id) });
  emit(f, 'agent/inbox/discarded', { agent: lead, message: lead.inbox.nextStep.shift() });
  await check(null);
});

test('delegation: running resident fallback ends when the untracked child disappears', async t => {
  const { f, child, check } = await delegate(t, { published: null, resident: true });
  f.liveAgents.delete(child.id); emit(f, 'agent/disposed', { agent: child }); await check(null);
});

for (const order of ['manual first', 'manual steer', 'fresh send']) test('delegation isolation: ' + order, async t => {
  const { f, check } = await delegate(t, { published: remote });
  await post(f, '/push/config', { defaultConversationId: 'Static-Fallback' });
  await check('running');
  const fresh = order === 'fresh send' ? await send(f, { requestId: 'new', replyTo: { ...peer, surface: 'ide' } }) : null;
  const local = fresh ? f.agent1.steered.at(-1) : { role: 'user', id: 'web-input', source: { kind: 'user' } };
  const continuation = notice(remote.id);
  begin(f, 3, order === 'manual first' ? local : continuation);
  append(f, 'user/message', order === 'manual first' ? continuation : local, 'append');
  if (!fresh) {
    const ui = Promise.withResolvers();
    const pending = f.listeners.get('approval/request')[0]({ agent: f.agent1, toolName: 'manual' }, () => ui.promise);
    assert.equal((await queue(f)).queueLength, 0, 'no manual approval via fallback');
    ui.resolve('allowed-once'); await pending;
  }
  finish(f, 3); await check(null);
  assert.equal((await queue(f)).queueLength, fresh ? 1 : 0);
  if (fresh) assert.equal((await getDispatch(f, fresh)).dispatchState, 'delivering');
  else {
    begin(f, 4, { ...local, id: 'unrelated-input' }); finish(f, 4);
    assert.equal((await queue(f)).queueLength, 1, 'unrelated local turns retain their static route');
  }
});

for (const cause of ['end', 'dispose child', 'dispose lead', 'abort', 'revoke', 'revoke all', 'rebind', 'archive', 'policy off', 'expiry']) {
  test('delegation teardown: ' + cause, async t => {
    const { f, child, lead, check, advance } = await delegate(t);
    child.status = 'idle';
    if (cause === 'end') finishRun(f, run);
    if (cause.startsWith('dispose')) {
      const agent = cause === 'dispose child' ? child : lead;
      f.liveAgents.delete(agent.id); emit(f, 'agent/disposed', { agent });
    }
    if (cause === 'abort') { begin(f, 3, notice(child.id)); finish(f, 3, 'aborted'); }
    if (cause === 'revoke') { await authorize(f, alpha, false); await authorize(f, alpha); }
    if (cause === 'revoke all') { await post(f, '/sessions/revoke-all', {}); await authorize(f, alpha); }
    if (cause === 'rebind') await post(f, '/sessions/bind', { sessionId: alpha, conversationId: 'Other-Target', force: true });
    if (['dispose child', 'revoke all', 'rebind'].includes(cause)) {
      await check(null);
      begin(f, 3, notice(cause === 'dispose child' ? 'other-child' : child.id)); finish(f, 3);
      assert.equal((await queue(f)).queueLength, 0, 'stale wake cannot reuse a retired caller');
    }
    if (cause === 'archive') {
      f.ctx.workspaceRegistry.archivedSessionIds = [alpha];
      emit(f, 'domain/changed', { domain: 'workspace', table: '', operation: 'put', value: f.ctx.workspaceRegistry });
      f.ctx.workspaceRegistry.archivedSessionIds = [];
    }
    if (cause === 'policy off') {
      begin(f, 3, notice(child.id));
      for (const mode of ['off', 'inherit']) await post(f, '/sessions/push', { sessionId: alpha, mode });
      finish(f, 3); assert.equal((await queue(f)).queueLength, 0);
    }
    if (cause === 'expiry') { advance(3_590_000); await check('running'); advance(10_000); }
    await check(null);
  });
}
