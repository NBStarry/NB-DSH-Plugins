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
