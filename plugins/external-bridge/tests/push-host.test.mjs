import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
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
async function post(f, route, body) {
  const res = await f.uiCall(prefix + route, 'POST', body);
  assert.equal(res.status, 200, route + ': ' + JSON.stringify(res.data.error)); return res.data;
}
const auth = (f, authorized = true) => post(f, '/sessions/authorize', { sessionId: id, authorized, allowApproval: true });
const config = (f, mode = 'direct', patch = {}) => post(f, '/push/config', {
  enabled: true, mode, agentapiPath: join(f.root, 'argv sink.cjs'), defaultConversationId: 'AGY-Origin', events: all, ...patch,
});
async function stub(f, extra = '') {
  await writeFile(join(f.root, 'argv sink.cjs'), `#!/usr/bin/env node\nrequire('fs').appendFileSync(${JSON.stringify(join(f.root, 'sent.ndjson'))}, JSON.stringify({pid:process.pid,args:process.argv.slice(2)})+'\\n');${extra}\n`, { mode: 0o700 });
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
function append(f, type, data) {
  const event = { seq: f.agent1.session.seq, type, time: Date.now(), data }; f.events.push(event); emit(f, event); return event;
}
function completeTurn(f, turn, text) {
  append(f, 'assistant/message', { turn, message: { content: [{ type: 'text', text }, { type: 'reasoning', text: 'PRIVATE_THOUGHT' }] } });
  return append(f, 'turn/end', { turn, reason: { kind: 'completed' } });
}
async function setup(t, mode = 'direct') {
  const f = makeHostFixture(); t.after(() => f.unload());
  await stub(f); await post(f, '/toggle', { enabled: true }); await auth(f); await config(f, mode); return f;
}
function sidecar(f) {
  const worker = spawn(process.execPath, [fileURLToPath(new URL('../push-sidecar.mjs', import.meta.url))], {
    env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, DSH_BRIDGE_ENDPOINT: f.endpointPath }, stdio: 'ignore',
  });
  const exited = once(worker, 'exit');
  return async () => { worker.kill('SIGTERM'); await exited; };
}
function pending(f, type, text) {
  let resolve;
  const ui = new Promise(r => { resolve = r; });
  const common = { agent: f.agent1, signal: new AbortController().signal };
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
  let listReads = 0, resolutions = 0;
  f.ctx.sessionQuery.listSessions = async () => { listReads++; return []; };
  f.ctx.sessionController.resolveAgent = async () => { resolutions++; throw new Error('no waking or creating'); };
  const stop = sidecar(f);
  try {
    append(f, 'user/message', { content: [{ type: 'text', text: 'PRIVATE_USER_INPUT' }] });
    const end = completeTurn(f, 2, 'VISIBLE_result with "literal" punctuation'); emit(f, end);
    await until(async () => (await status(f)).pushStatus.recent.some(r => r.status === 'sent' && r.type === 'turnEnd'), 'sidecar did not ACK');
    const calls = await sent(f); assert.equal(calls.length, 1);
    const args = calls[0].args; assert.equal(args.length, 5); assert.equal(args[0], 'send-message');
    assert.match(args[1], /^--title=/); assert.deepEqual(args.slice(2, 4), ['--', 'AGY-Override']);
    assert.match(args[4], /VISIBLE_result/); assert.doesNotMatch(args[4], /PRIVATE_USER_INPUT|PRIVATE_THOUGHT/);
    const redactedTitle = titlePrefix + '[redacted]…[truncated]';
    assert.equal(args[1], '--title=DSH · turn/end · ' + redactedTitle);
    assert.equal(JSON.parse(args[4].split('\n').at(-1)).title, redactedTitle);
    assert.equal(resolutions, 0); assert.equal(listReads, 0);
    assert.equal(TOOLS.length, 7); assert.ok(!TOOLS.some(t => /create|push/i.test(t.name)));
    const s = await status(f);
    assert.equal(s.authorizedSessions.find(row => row.sessionId === id).title, redactedTitle);
    assert.doesNotMatch(JSON.stringify([s.pushStatus, s.audit, s.sidecarConfigSnippet]), /VISIBLE_result|PRIVATE_USER_INPUT|PRIVATE_THOUGHT/);
    const cursors = await readFile(join(f.root, 'storage', 'push-cursors.json'), 'utf8');
    assert.doesNotMatch(cursors, /VISIBLE_result|AGY-Override|PRIVATE_USER_INPUT|PRIVATE_THOUGHT/);
  } finally { await stop(); }
});

for (const type of ['approvalRequest', 'questionRequest']) test(`direct ${type}: only outstanding request sends; resolved one never starts`, async t => {
  const f = await setup(t);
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
  const clearApproval = pending(f, 'approvalRequest', 'STALE_APP'), clearQuestion = pending(f, 'questionRequest', 'STALE_QUESTION');
  completeTurn(f, 5, 'SEPARATE_TURN');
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
    completeTurn(f, 3, 'no second attempt');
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
    await until(async () => (await status(f)).listening, 'restarted socket never ready');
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

test('internal leasing and user-only configuration cannot be called as MCP tools', async () => {
  let calls = 0;
  const mcp = createMcpHandler({ rpc: () => { calls++; } });
  for (const name of ['push_pull', 'push_watch', 'push_ack', 'dsh_push_pull', 'dsh_push_ack', 'create_session', 'dsh_create_session', 'dsh_set_push_config']) {
    const res = await mcp({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {} } });
    assert.equal(res.result.isError, true);
  }
  assert.equal(calls, 0);
});
