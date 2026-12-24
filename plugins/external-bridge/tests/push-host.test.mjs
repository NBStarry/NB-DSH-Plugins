import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { makeHostFixture } from './host-fixture.mjs';
import { TOOLS, callBridgeRpc, createMcpHandler } from '../mcp-server.mjs';
import { PUSH_ERRORS } from '../push-transport.js';

const prefix = '/api/external-bridge', id = 'session-alpha';
const all = { turnEnd: true, approvalRequest: true, questionRequest: true };
const status = async f => (await f.uiCall(prefix + '/status')).data;
const rpc = (f, method, params = {}, signal) => callBridgeRpc(method, params, { env: { DSH_BRIDGE_ENDPOINT: f.endpointPath }, signal });
const payload = call => JSON.parse(call.args[4].split('\n').at(-1));
async function post(f, route, body) {
  const res = await f.uiCall(prefix + route, 'POST', body);
  assert.equal(res.status, 200, route + ': ' + JSON.stringify(res.data.error)); return res.data;
}
const auth = (f, authorized = true) => post(f, '/sessions/authorize', { sessionId: id, authorized, allowApproval: true });
const config = (f, mode = 'direct', patch = {}) => post(f, '/push/config', {
  enabled: true, mode, agentapiPath: join(f.root, 'argv sink.cjs'), defaultConversationId: 'AGY-Origin', events: all, ...patch,
});
async function stub(f, extra = '') {
  await writeFile(join(f.root, 'argv sink.cjs'), `#!/usr/bin/env node\nrequire('fs').appendFileSync(${JSON.stringify(join(f.root, 'sent.ndjson'))}, JSON.stringify({pid:process.pid,surface:process.env.DSH_TEST_RELAY_SURFACE,args:process.argv.slice(2)})+'\\n');${extra}\n`, { mode: 0o700 });
}
async function sent(f) {
  try { return (await readFile(join(f.root, 'sent.ndjson'), 'utf8')).trim().split('\n').map(line => JSON.parse(line)); }
  catch (e) { if (e.code !== 'ENOENT') throw e; return []; }
}
async function until(check, detail, timeout = 12_000) {
  const deadline = Date.now() + timeout;
  for (;;) { const value = await check(); if (value) return value; assert.ok(Date.now() < deadline, detail); await pause(20); }
}
function emit(f, event) { for (const listener of f.listeners.get('session/event')) listener(f.agent1.session, event); }
function append(f, type, data, surfaceOp = ['user/message', 'assistant/message'].includes(type) ? 'append' : undefined) {
  const seq = f.agent1.session.seq;
  const event = { seq, type, time: seq + 100, data, ...(surfaceOp ? { surfaceOp } : {}) };
  f.events.push(event); emit(f, event); return event;
}
function startTurn(f, turn) {
  f.agent1.status = 'running';
  append(f, 'turn/start', { turn });
}
function completeTurn(f, turn, text, { started = false } = {}) {
  if (!started) startTurn(f, turn);
  append(f, 'assistant/message', { turn, message: { content: [{ type: 'text', text }, { type: 'reasoning', text: 'PRIVATE_THOUGHT' }] } });
  const end = append(f, 'turn/end', { turn, reason: { kind: 'completed' } });
  f.agent1.status = 'idle';
  return end;
}
async function setup(t, mode = 'direct') {
  const f = makeHostFixture(); t.after(() => f.unload());
  await stub(f); await post(f, '/toggle', { enabled: true }); await auth(f); await config(f, mode); return f;
}
function sidecar(f, surface) {
  const worker = spawn(process.execPath, [fileURLToPath(new URL('../push-sidecar.mjs', import.meta.url)), ...(surface ? ['--surface', surface] : [])], {
    env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, DSH_BRIDGE_ENDPOINT: f.endpointPath,
      DSH_TEST_RELAY_SURFACE: surface ?? 'app' }, stdio: 'ignore',
  });
  const exited = once(worker, 'exit');
  return async () => { worker.kill('SIGTERM'); await exited; };
}
function pending(f, type, text, agent = f.agent1) {
  let resolve;
  const ui = new Promise(r => { resolve = r; });
  const common = { agent, signal: new AbortController().signal };
  const question = type === 'questionRequest';
  const req = question ? { ...common, questions: [{ id: 'choice', question: text }] }
    : { ...common, toolName: 'sample-tool', callId: 'test-call', reason: text, args: { private: 'PRIVATE_TOOL_INPUT' } };
  const work = f.listeners.get(question ? 'user-questions/request' : 'approval/request')[0](req, () => ui);
  return async () => { resolve(question ? { answers: [{ id: 'choice', selected: [], custom: 'ok' }] } : 'allowed-once'); await work; };
}

test('private sidecar: authorized turn → explicit override → ACK; no replay, ambient chat or content in audit/cursors', async t => {
  const f = await setup(t, 'sidecar');
  await post(f, '/sessions/push', { sessionId: id, mode: 'inherit', conversationId: 'AGY-Override' });
  const titlePrefix = 'Release notes: '.repeat(7);
  const titleJwt = `eyJ${'abc'.repeat(80)}.fixture.signature`;
  f.ctx.sessionQuery.readTitle = async () => ({ title: titlePrefix + titleJwt });
  append(f, 'session/title', { title: titlePrefix + titleJwt });
  let listReads = 0, resolutions = 0;
  f.ctx.sessionQuery.listSessions = async () => { listReads++; return []; };
  f.ctx.sessionController.resolveAgent = async () => { resolutions++; throw new Error('no waking or creating'); };
  const stop = sidecar(f);
  try {
    startTurn(f, 2);
    append(f, 'user/message', { content: [{ type: 'text', text: 'PRIVATE_USER_INPUT' }] });
    const end = completeTurn(f, 2, 'VISIBLE_result with "literal" punctuation', { started: true }); emit(f, end);
    await until(async () => (await status(f)).pushStatus.recent.some(r => r.status === 'sent' && r.type === 'turnEnd'), 'sidecar did not ACK');
    const calls = await sent(f); assert.equal(calls.length, 1);
    const args = calls[0].args; assert.equal(args.length, 5); assert.equal(args[0], 'send-message');
    assert.match(args[1], /^--title=/); assert.deepEqual(args.slice(2, 4), ['--', 'AGY-Override']);
    assert.match(args[4], /VISIBLE_result/); assert.doesNotMatch(args[4], /PRIVATE_USER_INPUT|PRIVATE_THOUGHT/);
    const redactedTitle = titlePrefix + '[redacted]…[truncated]';
    assert.equal(args[1], '--title=DSH · turn/end · ' + redactedTitle);
    assert.equal(JSON.parse(args[4].split('\n').at(-1)).title, redactedTitle);
    assert.equal(resolutions, 0); assert.equal(listReads, 0);
    assert.equal(TOOLS.length, 13); assert.ok(!TOOLS.some(t => /create|push/i.test(t.name)));
    const s = await status(f);
    assert.equal(s.authorizedSessions.find(row => row.sessionId === id).title, redactedTitle);
    assert.doesNotMatch(JSON.stringify([s.pushStatus, s.audit, s.sidecarConfigSnippet]), /VISIBLE_result|PRIVATE_USER_INPUT|PRIVATE_THOUGHT/);
    const cursors = await readFile(join(f.root, 'storage', 'push-cursors.json'), 'utf8');
    assert.doesNotMatch(cursors, /VISIBLE_result|PRIVATE_USER_INPUT|PRIVATE_THOUGHT/);
    assert.ok(JSON.parse(cursors).turns.some(row => row[0] === id && row[1] === 'AGY-Override'));
  } finally { await stop(); }
});

for (const type of ['approvalRequest', 'questionRequest']) test(`direct ${type}: only outstanding request sends; resolved one never starts`, async t => {
  const f = await setup(t); startTurn(f, 2);
  // The UI resolves the first request before the send; keep the same route so a config reset cannot mask a stale delivery.
  const done = pending(f, type, 'RESOLVED_MESSAGE'); await done();
  const finish = pending(f, type, 'OPEN_MESSAGE');
  try {
    await until(async () => (await status(f)).pushStatus.recent.some(r => r.type === type && r.status === 'sent'), 'direct send did not finish');
    const calls = await sent(f); assert.equal(calls.length, 1); assert.equal(calls[0].args[3], 'AGY-Origin');
    assert.doesNotMatch(calls[0].args[4], /RESOLVED_MESSAGE|PRIVATE_TOOL_INPUT/);
    assert.match(calls[0].args[4], type === 'questionRequest' ? /OPEN_MESSAGE/ : /sample-tool/);
  } finally { await finish(); }
});

for (const action of ['MCP resolves', 'allowApproval disabled']) test(`${action}: queued interactive notices cancel but independent turn still delivers`, async t => {
  const f = await setup(t, 'sidecar'); // Keep jobs queued until after the change.
  startTurn(f, 5);
  const clearApproval = pending(f, 'approvalRequest', 'STALE_APP'), clearQuestion = pending(f, 'questionRequest', 'STALE_QUESTION');
  completeTurn(f, 5, 'SEPARATE_TURN', { started: true });
  const before = await status(f); assert.equal(before.pushStatus.queueLength, 3);
  if (action === 'MCP resolves') {
    const mcp = createMcpHandler({ rpc: (method, params) => callBridgeRpc(method, params, { env: { DSH_BRIDGE_ENDPOINT: f.endpointPath } }) });
    for (const [name, fields] of [
      ['dsh_decide_approval', { approvalId: before.pending.approvals[0].approvalId, decision: 'reject' }],
      ['dsh_answer_question', { questionRequestId: before.pending.questions[0].questionRequestId, answers: [{ id: 'choice', selected: [], custom: 'synthetic' }] }],
    ]) {
      const result = await mcp({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { sessionId: id, ...fields } } });
      assert.equal(result.result.isError, false, result.result.content[0].text);
    }
  } else {
    await post(f, '/sessions/authorize', { sessionId: id, authorized: true, allowApproval: false });
  }
  await clearApproval(); await clearQuestion();
  assert.equal((await status(f)).pushStatus.queueLength, 1);
  const stop = sidecar(f);
  try {
    await until(async () => (await status(f)).pushStatus.lastSuccessAt, 'independent turn lost');
    const calls = await sent(f); assert.equal(calls.length, 1); assert.match(calls[0].args[4], /SEPARATE_TURN/); assert.doesNotMatch(calls[0].args[4], /STALE_/);
  } finally { await stop(); }
});

for (const mode of ['direct', 'sidecar']) test(`${mode}: missing environment yields fixed UI diagnostic and no retry`, async t => {
  const f = await setup(t, mode);
  await stub(f, `process.stdout.write(JSON.stringify({error:'ANTIGRAVITY_LS_ADDRESS is not set'}));process.stderr.write('SYNTHETIC_CLI_STDERR');process.exitCode=1;`);
  const stop = mode === 'sidecar' ? sidecar(f) : async () => {};
  try {
    completeTurn(f, 2, 'PRIVATE_JOB_CONTENT');
    await until(async () => (await status(f)).pushStatus.lastErrorCode === 'MISSING_ENV', 'missing environment diagnostic not recorded');
    const failed = (await status(f)).pushStatus;
    assert.equal(failed.lastError, PUSH_ERRORS.MISSING_ENV); assert.equal(failed.queueLength, 0); assert.equal(failed.backoffUntil, null);
    assert.equal(failed.recent.some(r => r.status === 'retry'), false);
    assert.doesNotMatch(JSON.stringify(failed), /PRIVATE_JOB_CONTENT|SYNTHETIC_CLI_STDERR|ANTIGRAVITY_LS_ADDRESS is not set/);
    startTurn(f, 3);
    if (mode === 'sidecar') append(f, 'user/message', await dispatch(f, 'AGY-Paused-App', { surface: 'app' }));
    completeTurn(f, 3, 'no second attempt', { started: true });
    assert.deepEqual(failed.pausedChannels, [mode === 'direct' ? 'direct' : 'app']);
    assert.equal((await status(f)).pushStatus.queueLength, 0); assert.equal((await sent(f)).length, 1);
  } finally { await stop(); }
});

test('turn routing fails closed for invalid configuration, missing authorization, subagents, archive and off switches', async t => {
  const f = await setup(t, 'sidecar');
  for (const change of [{ agentapiPath: 'agentapi' }, { defaultConversationId: '-invalid' }]) {
    const res = await f.uiCall(prefix + '/push/config', 'POST', { ...(await status(f)).push, ...change }); assert.ok(res.status >= 400 && res.status < 500);
  }
  async function blocked(label) {
    completeTurn(f, f.events.length + 2, label);
    const s = (await status(f)).pushStatus; assert.equal(s.queueLength, 0, label); assert.deepEqual(await sent(f), []);
  }
  await auth(f, false); await blocked('unauthorized'); await auth(f);
  f.agent1.options.subagentDepth = 1; await blocked('subagent'); delete f.agent1.options.subagentDepth;
  f.ctx.workspaceRegistry.archivedSessionIds = [id]; await blocked('archived'); f.ctx.workspaceRegistry.archivedSessionIds = [];
  await post(f, '/sessions/push', { sessionId: id, mode: 'off', conversationId: '' }); await blocked('session-off');
  await post(f, '/sessions/push', { sessionId: id, mode: 'inherit', conversationId: '' });
  await config(f, 'sidecar', { events: { ...all, turnEnd: false } }); await blocked('event-off');
  await config(f, 'sidecar', { enabled: false }); await blocked('push-off');
  await config(f, 'sidecar'); await post(f, '/toggle', { enabled: false }); await blocked('bridge-off');
});

test('revoke stops already running direct child and cannot succeed or retry', async t => {
  const f = await setup(t); await stub(f, 'setTimeout(()=>{},60_000);');
  completeTurn(f, 2, 'synthetic cancel');
  const { pid } = await until(async () => (await sent(f))[0], 'direct child never started');
  await auth(f, false);
  await until(() => { try { process.kill(pid, 0); return false; } catch (e) { assert.equal(e.code, 'ESRCH'); return true; } }, 'direct child survived revoke');
  assert.equal((await status(f)).pushStatus.queueLength, 0); assert.equal((await sent(f)).length, 1);
  assert.equal((await status(f)).pushStatus.lastSuccessAt, null);
});

test('old turn before consent and repeated live callbacks after restart never send', async () => {
  let f = makeHostFixture();
  try {
    await stub(f); const old = completeTurn(f, 2, 'BEFORE_CONSENT');
    await post(f, '/toggle', { enabled: true }); await auth(f); await config(f);
    emit(f, old);
    const fresh = completeTurn(f, 3, 'AFTER_CONSENT');
    await until(async () => (await status(f)).pushStatus.lastSuccessAt, 'first explicit authorized send missing');
    const { root, events } = f; await f.unload({ keepRoot: true }); f = makeHostFixture({ root, events });
    const session = f.agent1.session;
    const seq = Object.getOwnPropertyDescriptor(session, 'seq').get;
    let endpointBeforeBaseline;
    Object.defineProperty(session, 'seq', { get() {
      endpointBeforeBaseline ??= existsSync(f.endpointPath);
      return seq.call(this);
    } });
    await until(async () => (await status(f)).listening, 'restarted socket never ready');
    assert.equal(endpointBeforeBaseline, false, 'endpoint became visible before the reverse push baseline');
    emit(f, fresh); emit(f, old);
    completeTurn(f, 4, 'AFTER_RESTART');
    await until(async () => (await status(f)).pushStatus.lastSuccessAt, 'new turn after restart not sent');
    const calls = await sent(f); assert.equal(calls.length, 2);
    assert.match(calls[0].args[4], /AFTER_CONSENT/); assert.match(calls[1].args[4], /AFTER_RESTART/);
    for (const call of calls) assert.doesNotMatch(call.args[4], /BEFORE_CONSENT/);
  } finally { await f.unload(); }
});

for (const gate of ['push off', 'revoke all', 'bridge off', 'archive']) test('sidecar watch and queued work stop on ' + gate, async t => {
  const f = await setup(t, 'sidecar');
  await stub(f, 'setTimeout(() => {}, 60_000);');
  const stop = sidecar(f);
  try {
    completeTurn(f, 2, 'in flight');
    const { pid } = await until(async () => (await sent(f))[0], 'sidecar CLI did not start');
    completeTurn(f, 3, 'queued');
    assert.equal((await status(f)).pushStatus.queueLength, 2);
    if (gate === 'archive') {
      f.ctx.workspaceRegistry.archivedSessionIds = [id];
      f.listeners.get('domain/changed')[0]({ domain: 'workspace', table: '', operation: 'put', value: { archivedSessionIds: [id] } });
    } else if (gate === 'revoke all') await post(f, '/sessions/revoke-all', {});
    else await post(f, gate === 'bridge off' ? '/toggle' : '/push/config', { enabled: false });
    await until(() => { try { process.kill(pid, 0); return false; } catch (e) { assert.equal(e.code, 'ESRCH'); return true; } }, 'sidecar CLI survived revocation');
    assert.equal((await status(f)).pushStatus.queueLength, 0); assert.equal((await sent(f)).length, 1);
  } finally { await stop(); }
});

test('revoking consent wins over a slow earlier authorize request; editing an override cannot regrant', async t => {
  const f = makeHostFixture(); t.after(() => f.unload());
  await post(f, '/toggle', { enabled: true }); f.liveAgents.delete(id);
  let release, enter;
  const entered = new Promise(resolve => { enter = resolve; });
  f.ctx.sessionQuery.listSessions = () => new Promise(resolve => { release = () => resolve([{ header: f.agent1.session.header }]); enter(); });
  const grant = auth(f); await Promise.race([entered, pause(1000).then(() => { throw new Error('eligibility not reached'); })]);
  const revoke = auth(f, false); await new Promise(resolve => setImmediate(resolve)); release();
  await Promise.all([grant, revoke]);
  assert.equal((await status(f)).authorizedSessions.length, 0);
  const stale = await f.uiCall(prefix + '/sessions/push', 'POST', { sessionId: id, mode: 'inherit', conversationId: 'alternate' });
  assert.equal(stale.status, 403);
});

async function dispatch(f, conversationId, { requestId, title, surface, mode = 'steer' } = {}) {
  const receipt = await rpc(f, 'send_message', { sessionId: id, text: 'SYNTHETIC_REQUEST_TEXT', mode, requestId,
    replyTo: { conversationId, title, surface } });
  assert.equal(receipt.accepted, true);
  const message = f.agent1.steered.find(m => m.id === receipt.messageId);
  // Enqueuing, even a committed inbox splice, is not admission to a turn.
  append(f, 'agent/inbox/spliced', { target: mode === 'steer' ? 'next-step' : 'next-turn', start: 0, inserted: [message] });
  return message;
}

// Persisted bridge events from before session binding can still contain multiple origins.
function legacyDispatch(f, conversationId, { requestId, title, surface, mode = 'steer' } = {}) {
  const message = { id: `legacy-${requestId}`, role: 'user', content: [{ type: 'text', text: 'SYNTHETIC_REQUEST_TEXT' }],
    source: { kind: 'plugin:@local/dsh-external-bridge', senderConversationId: conversationId, senderTitle: title, senderSurface: surface, mode, requestId } };
  append(f, 'agent/inbox/spliced', { target: mode === 'steer' ? 'next-step' : 'next-turn', start: 0, inserted: [message] });
  return message;
}

async function listed(f) { return rpc(f, 'list_authorized_sessions'); }
async function withSidecars(t, f, ...surfaces) {
  const stops = surfaces.map(surface => sidecar(f, surface));
  t.after(async () => { await Promise.all(stops.map(stop => stop())); });
  await until(async () => {
    const { push } = await listed(f);
    return surfaces.every(surface => push.relays.some(r => r.surface === surface && r.count === 1));
  }, 'relay did not connect');
}
async function waitForSent(f, count) {
  await until(async () => (await status(f)).pushStatus.recent.filter(e => e.status === 'sent').length >= count, 'delivery was not acknowledged');
  return sent(f);
}

test('legacy multiple AGY origins: same-turn steer, separately admitted followup and exact surface, without a static destination', async t => {
  const f = await setup(t, 'sidecar'); await config(f, 'sidecar', { defaultConversationId: '' });
  await withSidecars(t, f, 'app', 'ide');
  assert.equal((await listed(f)).sessions[0].pushEnabled, true);
  const a = await dispatch(f, 'AGY-App', { requestId: 'app-first', title: 'App origin', surface: 'app' });
  assert.deepEqual((await listed(f)).sessions[0].recentPeers, []);
  startTurn(f, 2);
  append(f, 'step/start', { turn: 2, step: 1 });
  append(f, 'user/message', a);
  const follow = legacyDispatch(f, 'AGY-CLI', { requestId: 'cli-next', surface: 'cli', mode: 'followup' });
  const discarded = legacyDispatch(f, 'AGY-Discarded', { requestId: 'never-admitted', mode: 'followup' });
  append(f, 'agent/inbox/spliced', { target: 'next-turn', start: 1, removedCount: 1, inserted: [], outcome: 'canceled' });
  const b = legacyDispatch(f, 'AGY-IDE', { requestId: 'ide-step-two', surface: 'ide' });
  const a2 = await dispatch(f, 'AGY-App', { requestId: ' app-latest ' });
  append(f, 'user/message', discarded, { replace: 0 }); // Chat edits are not new inbox admissions.
  append(f, 'step/start', { turn: 2, step: 2 });
  append(f, 'user/message', b);
  append(f, 'user/message', a2); // Unpinned follow-on from the same peer keeps the App surface.
  const row = (await listed(f)).sessions[0];
  assert.deepEqual(row.recentPeers.map(p => [p.conversationId, p.title, p.surface]), [['AGY-App', 'App origin', 'app'], ['AGY-IDE', undefined, 'ide']]);
  assert.deepEqual((await f.uiCall(prefix + '/session?sessionId=' + id)).data.recentPeers, row.recentPeers);
  completeTurn(f, 2, 'WORK_TURN_TWO', { started: true });
  const first = await waitForSent(f, 2);
  assert.deepEqual(Object.fromEntries(first.map(call => [call.args[3], payload(call).requestId])), { 'AGY-App': ' app-latest ', 'AGY-IDE': 'ide-step-two' });
  for (const call of first) {
    assert.equal(payload(call).assistant, 'WORK_TURN_TWO');
    assert.equal(call.surface, call.args[3] === 'AGY-App' ? 'app' : 'ide');
    assert.doesNotMatch(call.args[4], /SYNTHETIC_REQUEST_TEXT|never-admitted|app-first|cli-next/);
  }

  startTurn(f, 3);
  append(f, 'step/start', { turn: 3, step: 1 });
  append(f, 'user/message', follow);
  completeTurn(f, 3, 'WORK_TURN_THREE', { started: true });
  assert.equal((await status(f)).pushStatus.queueLength, 1);
  assert.equal((await sent(f)).length, 2);
  await assert.rejects(() => rpc(f, 'push_pull', { surface: 'app', agentapiPath: '/not-allowed' }), { code: 'INVALID_REQUEST' });
  await withSidecars(t, f, 'cli');
  const [,, third] = await waitForSent(f, 3);
  assert.equal(third.args[3], 'AGY-CLI'); assert.equal(third.surface, 'cli');
  assert.equal(payload(third).requestId, 'cli-next');
  assert.equal(payload(third).assistant, 'WORK_TURN_THREE');
});

test('only the associated peers receive approval/question notices, without leaking request IDs or falling back', async t => {
  const f = await setup(t, 'sidecar');
  await post(f, '/sessions/push', { sessionId: id, conversationId: 'STATIC-OVERRIDE' });
  await withSidecars(t, f, 'app', 'cli');
  const a = await dispatch(f, 'AGY-App', { requestId: 'correlate-app', surface: 'app' });
  const b = legacyDispatch(f, 'AGY-CLI', { requestId: 'correlate-cli', surface: 'cli' });
  startTurn(f, 8);
  append(f, 'user/message', a); append(f, 'user/message', b);
  const approve = pending(f, 'approvalRequest', 'SAMPLE_APPROVAL');
  const answer = pending(f, 'questionRequest', 'SAMPLE_QUESTION');
  try {
    const calls = await waitForSent(f, 4);
    assert.deepEqual(calls.map(call => [call.args[3], payload(call).event, payload(call).requestId]).sort(), [
      ['AGY-App', 'approval/request', 'correlate-app'], ['AGY-App', 'user-questions/request', 'correlate-app'],
      ['AGY-CLI', 'approval/request', 'correlate-cli'], ['AGY-CLI', 'user-questions/request', 'correlate-cli'],
    ]);
    for (const call of calls) assert.doesNotMatch(call.args[4], /STATIC-OVERRIDE|PRIVATE_TOOL_INPUT|SYNTHETIC_REQUEST_TEXT/);
  } finally { await approve(); await answer(); }
});

test('limits a turn to eight callers and tracks only the five latest peers; no fallback when all IDs are blank', async t => {
  const f = await setup(t, 'sidecar'); await config(f, 'sidecar', { defaultConversationId: '' });
  startTurn(f, 2);
  for (let i = 1; i <= 9; i++) append(f, 'user/message', legacyDispatch(f, 'AGY-' + i, { requestId: 'rq-' + i, surface: 'cli' }));
  const peersBeforeEnd = (await listed(f)).sessions[0].recentPeers;
  assert.deepEqual(peersBeforeEnd.map(p => p.conversationId), ['AGY-9', 'AGY-8', 'AGY-7', 'AGY-6', 'AGY-5']);
  assert.ok(peersBeforeEnd.every(p => Number.isFinite(p.lastAt) && !('requestId' in p)));
  completeTurn(f, 2, 'BOUNDED_FANOUT', { started: true });
  assert.equal((await status(f)).pushStatus.queueLength, 8);
  completeTurn(f, 3, 'NO_STATIC_ORIGIN');
  assert.equal((await status(f)).pushStatus.queueLength, 8);
  await auth(f, false);
  assert.equal((await status(f)).pushStatus.queueLength, 0);
  assert.deepEqual((await listed(f)).sessions, []);
});

test('a pinned caller cannot fall back to a static target in direct mode', async t => {
  const f = await setup(t);
  startTurn(f, 4);
  append(f, 'user/message', await dispatch(f, 'AGY-Only-IDE', { surface: 'ide' }));
  completeTurn(f, 4, 'DO_NOT_FORWARD', { started: true });
  assert.equal((await status(f)).pushStatus.queueLength, 0);
  completeTurn(f, 5, 'LEGACY_FALLBACK');
  const [only] = await waitForSent(f, 1);
  assert.equal(only.args[3], 'AGY-Origin');
  assert.equal(payload(only).assistant, 'LEGACY_FALLBACK');
});

test('static destination edits do not forward assistant text from before the change', async t => {
  const f = await setup(t, 'sidecar');
  startTurn(f, 2);
  append(f, 'assistant/message', { turn: 2, message: { content: [{ type: 'text', text: 'BEFORE_DESTINATION_EDIT' }] } });
  await post(f, '/sessions/push', { sessionId: id, conversationId: 'STATIC-NEW' });
  append(f, 'turn/end', { turn: 2, reason: { kind: 'completed' } });
  await withSidecars(t, f, 'app');
  const [notice] = await waitForSent(f, 1);
  assert.equal(notice.args[3], 'STATIC-NEW');
  assert.equal(payload(notice).assistant, '');
  assert.doesNotMatch(notice.args[4], /BEFORE_DESTINATION_EDIT/);
});

test('static destination edits cancel queued fallback jobs without cancelling live caller routes', async t => {
  const f = await setup(t, 'sidecar');
  await post(f, '/sessions/push', { sessionId: id, conversationId: 'STATIC-FIRST' });
  completeTurn(f, 2, 'LEGACY_QUEUED');
  startTurn(f, 3);
  append(f, 'user/message', await dispatch(f, 'AGY-Caller', { requestId: 'origin-task', surface: 'cli' }));
  completeTurn(f, 3, 'ORIGIN_ONLY', { started: true });
  assert.equal((await status(f)).pushStatus.queueLength, 2);
  await post(f, '/sessions/push', { sessionId: id, conversationId: '' });
  await post(f, '/push/config', { defaultConversationId: 'FAKE-REPLACEMENT' });
  assert.equal((await status(f)).pushStatus.queueLength, 1);
  await withSidecars(t, f, 'cli');
  const [only] = await waitForSent(f, 1);
  assert.equal(only.args[3], 'AGY-Caller'); assert.equal(payload(only).assistant, 'ORIGIN_ONLY');
  assert.doesNotMatch(only.args[4], /LEGACY_QUEUED|FAKE-REPLACEMENT/);
});

test('enabling push mid-turn keeps the caller but does not include assistant text from before consent', async t => {
  const f = await setup(t, 'sidecar');
  await post(f, '/push/config', { enabled: false });
  startTurn(f, 2);
  append(f, 'user/message', await dispatch(f, 'AGY-Caller', { requestId: 'origin-task', surface: 'cli' }));
  append(f, 'assistant/message', { turn: 2, message: { content: [{ type: 'text', text: 'OLD_PRIVATE_SUMMARY' }] } });
  await post(f, '/push/config', { enabled: true });
  append(f, 'turn/end', { turn: 2, reason: { kind: 'completed' } });
  await withSidecars(t, f, 'cli');
  const [only] = await waitForSent(f, 1);
  assert.equal(only.args[3], 'AGY-Caller'); assert.equal(payload(only).assistant, '');
  assert.equal(payload(only).requestId, 'origin-task'); assert.doesNotMatch(only.args[4], /OLD_PRIVATE_SUMMARY/);
});

test('open turn after Host restart cannot leak historical peer work to a static fallback', async () => {
  let f = makeHostFixture();
  try {
    await stub(f); await post(f, '/toggle', { enabled: true }); await auth(f); await config(f, 'sidecar');
    startTurn(f, 2);
    const opaque = append(f, 'user/message', await dispatch(f, 'OLD-PEER', { requestId: 'historical' }));
    const { root, events } = f; await f.unload({ keepRoot: true }); f = makeHostFixture({ root, events });
    await until(async () => (await status(f)).listening, 'new socket not ready');
    emit(f, opaque);
    const answer = pending(f, 'questionRequest', 'UNKNOWN_TURN_QUESTION');
    try {
      completeTurn(f, 2, 'UNKNOWN_TURN_RESULT', { started: true });
      assert.equal((await status(f)).pushStatus.queueLength, 0);
      assert.deepEqual((await listed(f)).sessions[0].recentPeers, []);
    } finally { await answer(); }
    completeTurn(f, 3, 'NEW_LOCAL_RESULT');
    assert.equal((await status(f)).pushStatus.queueLength, 1);
  } finally { await f.unload(); }
});

function addTeam(f, targets = ['worker']) {
  const lead = f.agent1, children = new Map();
  const members = targets.map((name, i) => {
    const id = 'member-' + i, events = [];
    const agent = { id, status: 'running', options: { subagentDepth: 1 }, session: {
      id, header: { id, origin: 'subagent', parentSession: lead.id, delegationDepth: 1 }, firstLiveSeq: 0,
      get seq() { return events.length; }, snapshotEvents: () => events,
    } };
    const append = (type, data, surfaceOp) => {
      const event = { type, seq: events.length, time: Date.now(), data, ...(surfaceOp ? { surfaceOp } : {}) };
      events.push(event);
      for (const fn of f.listeners.get('session/event')) fn(agent.session, event);
      return event;
    };
    children.set(name, { agent, events, append }); f.liveAgents.set(id, agent);
    return { id, name, role: 'teammate', status: 'running' };
  });
  let sequence = 0;
  const teams = {
    rootOf(a) { assert.ok(a === lead || members.some(m => children.get(m.name).agent === a)); return lead; },
    namesOf(a) { return a === lead ? { self: 'lead' } : { self: members.find(m => children.get(m.name).agent === a).name, parent: 'lead' }; },
    async listDescendants(parentId) {
      assert.equal(parentId, lead.id);
      return members.map(r => ({ kind: 'child', mode: 'continuable', parentId, depth: 1, activity: r.status, name: r.name, id: r.id }));
    },
    async resolveName(a, name) { assert.equal(a, lead); return children.get(name)?.agent.id ?? name; },
    async sendMessage(a, id, content, { signal }) {
      assert.equal(a, lead); signal.throwIfAborted();
      const child = children.get(members.find(m => m.id === id).name), messageId = 'native-message-' + ++sequence;
      child.message = { id: messageId, role: 'user', source: { kind: 'agent-message', form: 'relay', senderSessionId: a.id },
        content: [{ type: 'text', text: 'Agent lead sent a message: ' }, ...structuredClone(content)] };
      return messageId;
    },
  };
  f.ctx.get = name => name === 'subagents' ? teams : undefined;
  return { teams, children, members, lead };
}

async function memberSend(f, target, requestId = 'rq-' + target) {
  return rpc(f, 'team_send_member', { sessionId: id, target, text: 'SYNTHETIC_MEMBER_PROMPT', requestId,
    replyTo: { conversationId: 'AGY-Dispatch', surface: 'cli' } });
}
function memberStart(child, turn = 1, message = child.message) {
  child.append('turn/start', { turn });
  child.append('user/message', message, 'append');
}
function memberEnd(child, turn = 1) {
  child.append('assistant/message', { turn, message: { content: [{ type: 'text', text: 'SYNTHETIC_MEMBER_RESULT' },
    { type: 'reasoning', text: 'PRIVATE_CHILD_THOUGHT' }] } }, 'append');
  return child.append('turn/end', { turn, reason: { kind: 'completed' } });
}

function memberClaim(f, child, turn) {
  for (const fn of f.listeners.get('agent/inbox/claimed')) fn({ agent: child.agent, message: child.message, turn });
}

test('a failed member claim delivers to the exact peer without consuming the returned message marker', async t => {
  const f = await setup(t, 'sidecar'), worker = addTeam(f).children.get('worker');
  const receipt = await memberSend(f, 'worker');
  const state = async () => (await rpc(f, 'get_dispatch_status', { sessionId: id, messageId: receipt.messageId })).dispatchState;
  worker.append('turn/start', { turn: 1 });
  memberClaim(f, worker, 1);
  worker.append('agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 0, inserted: [worker.message] });
  assert.equal(await state(), 'queued');
  const failure = worker.append('turn/end', { turn: 1, reason: { kind: 'error', error: { message: 'before model step' } } });
  assert.equal(await state(), 'delivering');
  await withSidecars(t, f, 'cli');
  const [first] = await waitForSent(f, 1);
  assert.equal(await state(), 'delivered');
  assert.deepEqual(await rpc(f, 'push_wait_state', { surface: 'cli' }), { conversations: [] });
  assert.equal(payload(first).seq, failure.seq);
  assert.equal(payload(first).error, 'before model step');

  worker.append('turn/start', { turn: 2 });
  memberClaim(f, worker, 2);
  worker.append('user/message', worker.message, 'append');
  memberEnd(worker, 2);
  const calls = await waitForSent(f, 2);
  assert.deepEqual(calls.map(call => {
    const notice = payload(call);
    assert.doesNotMatch(call.args[4], /External bridge dispatch|SYNTHETIC_MEMBER_PROMPT|PRIVATE_CHILD_THOUGHT/);
    return [call.args[3], call.surface, notice.sessionId, notice.target, notice.requestId, notice.turn, notice.reason, notice.assistant];
  }), [
    ['AGY-Dispatch', 'cli', id, 'worker', 'rq-worker', 1, 'error', ''],
    ['AGY-Dispatch', 'cli', id, 'worker', 'rq-worker', 2, 'completed', 'SYNTHETIC_MEMBER_RESULT'],
  ]);
});

test('mid-turn member failure before native receipt settles on failure, never at claim time', async t => {
  const f = await setup(t, 'sidecar');
  await auth(f, false);
  const { teams, children } = addTeam(f), worker = children.get('worker');
  worker.append('turn/start', { turn: 1 });
  f.ctx.agents.turnBoundaryOf = () => ({ lastTurn: 1, openTurnStartSeq: 0 });
  await auth(f);
  const send = teams.sendMessage;
  let duringClaim;
  teams.sendMessage = async (...args) => {
    const messageId = await send(...args);
    memberClaim(f, worker, 1);
    duringClaim = await rpc(f, 'push_wait_state', { surface: 'cli' });
    worker.append('turn/end', { turn: 1, reason: { kind: 'blocked' } });
    return messageId;
  };
  const receipt = await memberSend(f, 'worker');
  assert.deepEqual(duringClaim, { conversations: [] });
  assert.equal(receipt.dispatchState, 'delivering');
  await withSidecars(t, f, 'cli');
  const [call] = await waitForSent(f, 1);
  assert.deepEqual([call.args[3], payload(call).target, payload(call).reason], ['AGY-Dispatch', 'worker', 'blocked']);
  assert.equal((await rpc(f, 'get_dispatch_status', { sessionId: id, messageId: receipt.messageId })).dispatchState, 'delivered');
});

test('Team reverse push: existing sidecar delivers exact member approval, question and terminal scopes', async t => {
  const f = await setup(t, 'sidecar');
  const { children, lead } = addTeam(f);
  const worker = children.get('worker');
  await withSidecars(t, f, 'cli');
  const sent = await memberSend(f, 'worker');
  assert.equal(sent.memberId, worker.agent.id);
  assert.equal(lead.steered.length, 0);
  memberStart(worker);
  const approve = pending(f, 'approvalRequest', 'member approval', worker.agent);
  const answer = pending(f, 'questionRequest', 'member question', worker.agent);
  try {
    const calls = await waitForSent(f, 2), [a, q] = calls.map(payload);
    assert.equal(a.event, 'approval/request'); assert.equal(q.event, 'user-questions/request');
    await assert.rejects(() => rpc(f, 'decide_approval', { sessionId: id, approvalId: a.approvalId, decision: 'reject' }), { code: 'NOT_FOUND' });
    assert.equal((await rpc(f, 'decide_approval', { sessionId: id, target: 'worker', approvalId: a.approvalId, decision: 'reject' })).decided, true);
    assert.equal((await rpc(f, 'answer_question', { sessionId: id, target: 'worker', questionRequestId: q.questionRequestId,
      answers: [{ id: 'choice', selected: [], custom: 'fixture' }] })).answered, true);
    memberEnd(worker);
    const all = await waitForSent(f, 3);
    for (const call of all) {
      const body = payload(call);
      assert.equal(call.args[3], 'AGY-Dispatch'); assert.equal(call.surface, 'cli');
      assert.equal(body.sessionId, id); assert.equal(body.target, 'worker'); assert.equal(body.requestId, 'rq-worker');
      assert.doesNotMatch(call.args[4], /SYNTHETIC_MEMBER_PROMPT|PRIVATE_CHILD_THOUGHT|PRIVATE_TOOL_INPUT/);
    }
    assert.equal(payload(all[2]).assistant, 'SYNTHETIC_MEMBER_RESULT');
  } finally { await approve(); await answer(); }
});

test('a newly admitted steer binds an already open member turn, without replaying earlier output', async t => {
  const f = await setup(t, 'sidecar');
  await auth(f, false);
  const { children } = addTeam(f), worker = children.get('worker');
  worker.append('turn/start', { turn: 1 });
  worker.append('assistant/message', { turn: 1, message: { content: [{ type: 'text', text: 'EARLIER_OUTPUT' }] } }, 'append');
  f.ctx.agents.turnBoundaryOf = () => ({ lastTurn: 1, openTurnStartSeq: 0 });
  await auth(f, true);
  await memberSend(f, 'worker');
  worker.append('user/message', worker.message, 'append');
  worker.append('turn/end', { turn: 1, reason: { kind: 'completed' } });
  await withSidecars(t, f, 'cli');
  const [call] = await waitForSent(f, 1);
  assert.equal(payload(call).target, 'worker');
  assert.equal(call.args[3], 'AGY-Dispatch');
  assert.doesNotMatch(call.args[4], /EARLIER_OUTPUT/);
});

test('member cursors are separate; unrelated or forged Team messages never use a static fallback', async t => {
  const f = await setup(t, 'sidecar');
  const { children, teams } = addTeam(f, ['one', 'two', 'unrelated']);
  const unrelated = children.get('unrelated');
  await memberSend(f, 'one'); await memberSend(f, 'two');
  for (const name of ['one', 'two']) {
    const child = children.get(name); memberStart(child); memberEnd(child);
  }
  memberStart(unrelated, 1, { ...children.get('one').message, id: 'forged-message' }); memberEnd(unrelated);
  assert.equal((await status(f)).pushStatus.queueLength, 2);
  const alreadyQueued = { seq: 3, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } };
  f.listeners.get('session/event')[0](children.get('one').agent.session, alreadyQueued);
  assert.equal((await status(f)).pushStatus.queueLength, 2);
  teams.rootOf = a => a === f.agent1 ? a : undefined;
  await withSidecars(t, f, 'cli');
  await until(async () => (await status(f)).pushStatus.queueLength === 0, 'moved member jobs were not revoked');
  assert.deepEqual(await sent(f), []);
});

test('disabling Lead approval drops member interactions but preserves terminal pushes, waits and admitted sends', async t => {
  const f = await setup(t, 'sidecar');
  const { children, teams } = addTeam(f), child = children.get('worker');
  await memberSend(f, 'worker'); memberStart(child); memberEnd(child);
  await memberSend(f, 'worker', 'rq-next'); memberStart(child, 2);
  const approve = pending(f, 'approvalRequest', 'pending member approval', child.agent);
  const answer = pending(f, 'questionRequest', 'pending member question', child.agent);
  let releaseNative, entered;
  const parked = new Promise(resolve => { releaseNative = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  const origSend = teams.sendMessage;
  teams.sendMessage = async (lead, id, content, req) => {
    entered(req.signal);
    await parked;
    return origSend.call(teams, lead, id, content, req);
  };
  // MCP's optional wait binds to the accepted message; this message has not joined a turn yet.
  const waiting = rpc(f, 'wait_turn', { sessionId: id, target: 'worker', sinceSeq: child.events.at(-1).seq,
    messageId: 'native-message-3', timeoutMs: 5000 });
  waiting.catch(() => {});
  const sending = memberSend(f, 'worker', 'rq-last');
  sending.catch(() => {});
  try {
    const signal = await started;
    const before = await status(f);
    assert.equal(before.pushStatus.queueLength, 3);
    const approvalId = before.pending.approvals[0].approvalId;
    await post(f, '/sessions/authorize', { sessionId: id, authorized: true, allowApproval: false });
    const after = await status(f);
    assert.deepEqual(after.pending, { approvals: [], questions: [] });
    assert.equal(after.pushStatus.queueLength, 1, 'queued turn/end must not be cancelled');
    assert.equal(signal.aborted, false, 'pending native dispatch must not be cancelled');
    await assert.rejects(() => rpc(f, 'decide_approval', { sessionId: id, target: 'worker', approvalId, decision: 'reject' }),
      { code: 'FORBIDDEN' });
    releaseNative();
    assert.equal((await sending).messageId, 'native-message-3');
    child.append('user/message', child.message, 'append');
    const end = memberEnd(child, 2);
    assert.equal((await waiting).turnEnd.seq, end.seq);
    await withSidecars(t, f, 'cli');
    const calls = await waitForSent(f, 2);
    assert.deepEqual(calls.map(c => [c.args[3], payload(c).event, payload(c).turn]), [
      ['AGY-Dispatch', 'turn/end', 1], ['AGY-Dispatch', 'turn/end', 2],
    ]);
  } finally { releaseNative(); await approve(); await answer(); }
});

for (const gate of ['revoke', 'bridge off', 'archive']) test('Team cascade: ' + gate + ' clears member notices and waiters', async t => {
  const f = await setup(t, 'sidecar');
  const { children } = addTeam(f), child = children.get('worker');
  await memberSend(f, 'worker'); memberStart(child); const first = memberEnd(child);
  await memberSend(f, 'worker', 'rq-next'); memberStart(child, 2);
  const waiting = rpc(f, 'wait_turn', { sessionId: id, target: 'worker', sinceSeq: first.seq, messageId: 'never-admitted', timeoutMs: 5000 });
  const rejected = assert.rejects(waiting);
  const approve = pending(f, 'approvalRequest', 'pending member approval', child.agent);
  const answer = pending(f, 'questionRequest', 'pending member question', child.agent);
  try {
    assert.equal((await status(f)).pushStatus.queueLength, 3);
    if (gate === 'revoke') await auth(f, false);
    else if (gate === 'bridge off') await post(f, '/toggle', { enabled: false });
    else {
      f.ctx.workspaceRegistry.archivedSessionIds = [id];
      f.listeners.get('domain/changed')[0]({ domain: 'workspace', table: '', operation: 'put', value: { archivedSessionIds: [id] } });
    }
    await rejected;
    const s = await status(f);
    assert.equal(s.pushStatus.queueLength, 0);
    assert.deepEqual(s.pending, { approvals: [], questions: [] });
    memberEnd(child, 2);
    assert.equal((await status(f)).pushStatus.queueLength, 0);
  } finally { await approve(); await answer(); }
});

test('revoke-all removes cold members’ persisted floors and terminal reservations', async t => {
  const f = await setup(t, 'sidecar');
  const { children, members } = addTeam(f, ['one', 'two']);
  for (const [i, target] of ['one', 'two'].entries()) {
    const child = children.get(target);
    // Seed a log offset before the first observed turn so this member uses both cursor maps.
    child.append('session/updated', {});
    await memberSend(f, target); memberStart(child); memberEnd(child);
    members[i].status = 'inactive'; f.liveAgents.delete(child.agent.id);
    f.listeners.get('agent/disposed')[0]({ agent: child.agent });
  }
  const file = join(f.root, 'storage', 'push-cursors.json');
  const read = async () => JSON.parse(await readFile(file, 'utf8'));
  const memberIds = members.map(m => m.id);
  // Keep the terminal jobs queued: the test needs reservations, not timed delivery.
  await until(async () => {
    const { floors, turns } = await read().catch(e => { if (e.code !== 'ENOENT') throw e; return {}; });
    return memberIds.every(id => floors?.some(r => r[0] === id) && turns?.some(r => r[0] === id));
  }, 'fixture did not persist both member cursors');
  await post(f, '/sessions/revoke-all', {});
  const cursor = await read();
  assert.equal(cursor.version, 2); assert.deepEqual(cursor.floors, []); assert.deepEqual(cursor.turns, []);
  assert.equal((await status(f)).pushStatus.queueLength, 0);
});

test('internal leasing and user-only configuration cannot be called as MCP tools', async () => {
  let calls = 0;
  const mcp = createMcpHandler({ rpc: () => { calls++; } });
  for (const name of ['push_pull', 'push_watch', 'push_ack', 'dsh_push_pull', 'dsh_push_ack', 'create_session', 'dsh_create_session', 'dsh_set_push_config']) {
    const res = await mcp({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {} } });
    assert.equal(res.result.isError, true);
  }
  assert.equal(calls, 0);
});
