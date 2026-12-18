import assert from 'node:assert/strict';
import { test } from 'node:test';
import { writeFile, readFile, rm, chmod, stat, symlink, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { makeSocketDir } from './host-fixture.mjs';
import { setTimeout as pause } from 'node:timers/promises';
import { deliverAgentapi, validAgentapiPath, validConversationId, PUSH_ERRORS, classifyPushError } from '../push-transport.js';
import { sidecarTarget, processOne, relayOptions } from '../push-sidecar.mjs';
import { startSocketServer } from '../socket-server.js';
import { TOOLS, callBridgeRpc, createMcpHandler, resolveConnectionTarget } from '../mcp-server.mjs';

async function fixture(t) {
  const dir = makeSocketDir();
  t.after(() => rm(dir, { recursive: true, force: true }));
  const agentapiPath = join(dir, 'test cli.cjs'), record = join(dir, 'argv.json');
  async function stub(script) { await writeFile(agentapiPath, `#!/usr/bin/env node\n${script}\n`, { mode: 0o700 }); }
  const job = { agentapiPath, conversationId: 'Example_1.test:V2', title: '标题 "a"', body: '--multiline\n literal $value, `text`, quotes " and spaces' };
  return { dir, stub, job, record };
}

async function host(t, f, dispatchRpc) {
  const token = 'synthetic-bridge-token-0123456789', socketPath = join(f.dir, 's');
  const server = await startSocketServer({ socketPath, verifyToken: value => value === token, dispatchRpc });
  const endpoint = join(f.dir, 'endpoint.json'), tokenPath = join(f.dir, 'bridge.token');
  await writeFile(tokenPath, token, { mode: 0o600 });
  await writeFile(endpoint, JSON.stringify({ socketPath, tokenPath }), { mode: 0o600 });
  t.after(server.stop);
  return { server, endpoint, target: sidecarTarget(endpoint) };
}

test('MCP and sidecar reject redirected or non-private endpoint credentials', async t => {
  const f = await fixture(t), other = await fixture(t);
  const { endpoint, target } = await host(t, f, () => ({}));
  const tokenPath = join(f.dir, 'bridge.token'), foreign = join(other.dir, 'bridge.token');
  const env = { DSH_BRIDGE_ENDPOINT: endpoint };
  const rejected = () => {
    assert.throws(() => resolveConnectionTarget(env), /endpoint unavailable/);
    assert.throws(() => sidecarTarget(endpoint), /endpoint unavailable/);
  };
  assert.deepEqual(resolveConnectionTarget(env), target);
  for (const [path, mode] of [[endpoint, 0o600], [tokenPath, 0o600], [target.socketPath, 0o600], [f.dir, 0o700]]) {
    await chmod(path, mode | 0o044);
    rejected();
    await chmod(path, mode);
  }
  await writeFile(foreign, target.token, { mode: 0o600 });
  const metadata = tokenPath => JSON.stringify({ socketPath: target.socketPath, tokenPath });
  await writeFile(endpoint, metadata(foreign));
  rejected();
  await writeFile(endpoint, metadata(tokenPath));
  await writeFile(tokenPath, 'invalid');
  rejected();
  await unlink(tokenPath);
  await symlink(foreign, tokenPath);
  rejected();
  const direct = { ...env, DSH_BRIDGE_SOCKET: target.socketPath };
  assert.deepEqual(resolveConnectionTarget({ ...direct, DSH_BRIDGE_TOKEN: target.token }), target);
  assert.deepEqual(resolveConnectionTarget({ ...direct, DSH_BRIDGE_TOKEN_FILE: foreign }), target);
});

for (const stop of ['stdin', 'SIGINT', 'SIGTERM']) {
  test(`MCP ${stop} closes an in-flight wait RPC`, { timeout: 5000 }, async t => {
    const f = await fixture(t), entered = Promise.withResolvers(), aborted = Promise.withResolvers();
    const { endpoint } = await host(t, f, (method, _, signal) => {
      entered.resolve(method);
      signal.addEventListener('abort', () => aborted.resolve(), { once: true });
      return aborted.promise;
    });
    const child = spawn(process.execPath, [fileURLToPath(new URL('../mcp-server.mjs', import.meta.url))], {
      env: { DSH_BRIDGE_ENDPOINT: endpoint }, stdio: ['pipe', 'ignore', 'inherit'],
    });
    const exited = once(child, 'exit');
    t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: 'dsh_wait_turn', arguments: { sessionId: 'synthetic', timeoutMs: 300000 } } }) + '\n');
    assert.equal(await entered.promise, 'wait_turn');
    if (stop === 'stdin') child.stdin.end(); else child.kill(stop);
    await aborted.promise;
    assert.deepEqual(await exited, [0, null]);
  });
}

test('relay resolves exact surface and executable priorities without reading AGY executable hints', () => {
  const env = { ANTIGRAVITY_APP_DATA_DIR: '/local/antigravity-cli',
    get ANTIGRAVITY_AGENTAPI_EXE() { assert.fail('not an executable source'); } };
  assert.deepEqual(relayOptions([], env), { surface: 'cli', agentapiPath: '/local/antigravity-cli/bin/agentapi' });
  env.DSH_BRIDGE_AGENTAPI_PATH = '/custom/bin/agentapi'; env.DSH_BRIDGE_SURFACE = 'ide';
  assert.deepEqual(relayOptions([], env), { surface: 'ide', agentapiPath: '/custom/bin/agentapi' });
  for (const argv of [['--surface=app'], ['--surface', 'app']]) assert.equal(relayOptions(argv, env).surface, 'app');
  for (const [dir, expected] of [['/x/antigravity-ide/', 'ide'], ['/x/antigravity-cli', 'cli'], ['/antigravity-cli/unknown', 'app'], ['/x/ANTIGRAVITY-CLI', 'app']]) {
    assert.equal(relayOptions([], { ANTIGRAVITY_APP_DATA_DIR: dir }).surface, expected);
  }
  assert.deepEqual(relayOptions([], { ANTIGRAVITY_APP_DATA_DIR: 'relative' }), { surface: 'app', agentapiPath: undefined });
  assert.equal(relayOptions().surface, 'app');
  for (const argv of [['--surface=CLI'], ['--surface', 'auto'], ['--surface'], ['--surface=']]) assert.throws(() => relayOptions(argv, env));
  assert.throws(() => relayOptions([], { DSH_BRIDGE_SURFACE: 'unknown' }));
});

test('root MCP sends retain the 0.3 exact return address and legacy calls', async () => {
  const tool = TOOLS.find(t => t.name === 'dsh_send'), schema = tool.inputSchema;
  assert.deepEqual(schema.required, ['sessionId', 'text']); assert.match(tool.description, /not completed/);
  const r = schema.properties.replyTo;
  assert.equal(r.additionalProperties, false); assert.deepEqual(r.required, ['conversationId']);
  assert.deepEqual(r.properties.surface.enum, ['app', 'cli', 'ide']); assert.equal(r.properties.title.maxLength, 120);
  assert.equal(r.properties.conversationId.maxLength, 128);
  assert.equal(r.properties.conversationId.pattern, '^[A-Za-z0-9][A-Za-z0-9._:-]*$');
  for (const [id, valid] of [['a._:-Z99', true], ['a\n', false], [' abc', false], ['-x', false]]) assert.equal(new RegExp(r.properties.conversationId.pattern).test(id), valid);
  const calls = [], mcp = createMcpHandler({ rpc: (method, params) => { calls.push([method, params]); return { accepted: true }; } });
  const init = await mcp({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }); assert.equal(init.result.serverInfo.version, '0.5.0');
  const base = { sessionId: 'dsh-target', text: 'test task' };
  for (const args of [base, { ...base, replyTo: { conversationId: 'origin-7', title: 'Caller', surface: 'ide' } }]) {
    await mcp({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'dsh_send', arguments: args } });
    assert.deepEqual(calls.at(-1), ['send_message', { mode: 'steer', ...args }]);
  }
});

test('invalidation aborts long pull but leaves the private listener open', async t => {
  const f = await fixture(t), entered = Promise.withResolvers(); let observed = false;
  const { target, server } = await host(t, f, (method, params, signal) => {
    if (method !== 'push_pull') return { ready: true };
    entered.resolve(); return new Promise(resolve => signal.addEventListener('abort', () => {
      observed = true; resolve({ leaseId: null });
    }, { once: true }));
  });
  const rejected = assert.rejects(callBridgeRpc('push_pull', {}, { target })); await entered.promise;
  await server.disconnect(); await rejected; assert.equal(observed, true);
  assert.deepEqual(await callBridgeRpc('probe', {}, { target }), { ready: true });
});

test('validates literal IDs and explicit executable paths', () => {
  for (const id of ['a', 'a._:-Z09', 'y'.repeat(128)]) assert.equal(validConversationId(id), true);
  for (const id of [undefined, '', 'é', '.id', '-x', 'a b', 'a\n', 'a\r', 'y'.repeat(129)]) assert.equal(validConversationId(id), false);
  for (const path of ['/a', '~/some dir/tool']) assert.equal(validAgentapiPath(path), true);
  for (const path of [null, '', 'agentapi', 'http://server', '/', '~/', '/x/', '/x/..', '~/x\n', '/x\x7f', `/${'x'.repeat(1024)}`]) assert.equal(validAgentapiPath(path), false);
});

test('direct uses exact argv and fixed redacted error codes', async t => {
  const { stub, job, record } = await fixture(t);
  await stub(`require('fs').writeFileSync(${JSON.stringify(record)}, JSON.stringify(process.argv.slice(2)))`);
  await deliverAgentapi(job);
  assert.deepEqual(JSON.parse(await readFile(record)), ['send-message', `--title=${job.title}`, '--', job.conversationId, job.body]);
  for (const [message, stream, code] of [
    ['ANTIGRAVITY_LS_ADDRESS is not set', 'stdout', 'MISSING_ENV'], ['ANTIGRAVITY_CSRF_TOKEN is not set', 'stderr', 'MISSING_ENV'], ['SYNTHETIC_PRIVATE', 'stderr', 'CLI_FAILED'],
  ]) {
    await stub(`process.${stream}.write(${JSON.stringify(JSON.stringify({ error: message }))}); process.exitCode=1;`);
    await assert.rejects(() => deliverAgentapi(job), e => e.code === code && e.message === PUSH_ERRORS[code] && !('stdout' in e) && !('cmd' in e));
  }
  assert.match(PUSH_ERRORS.MISSING_ENV, /ANTIGRAVITY_LS_ADDRESS/);
  assert.match(PUSH_ERRORS.MISSING_ENV, /ANTIGRAVITY_CSRF_TOKEN/);
  await assert.rejects(() => deliverAgentapi({ ...job, agentapiPath: `${job.agentapiPath}-missing` }), { code: 'CLI_NOT_FOUND' });
  await assert.rejects(() => deliverAgentapi(job, AbortSignal.abort()), { code: 'ABORTED' });
  assert.equal(classifyPushError({ code: 'unexpected' }), 'DELIVERY_UNKNOWN');
});

test('only standalone AGY errors proving connection failure classify as CONNECT_UNAVAILABLE', async t => {
  const { stub, job } = await fixture(t);
  const json = error => JSON.stringify({ error }) + '\n';
  const refused = json('connect ECONNREFUSED 127.0.0.1:1234');
  for (const [stdout, stderr, exit, code] of [
    [refused, '', 1, 'CONNECT_UNAVAILABLE'],
    ['', json('connect ENETUNREACH [::1]:1234'), 1, 'CONNECT_UNAVAILABLE'],
    [json('getaddrinfo EAI_AGAIN synthetic.invalid'), '', 1, 'CONNECT_UNAVAILABLE'],
    ['', json('dial tcp 192.0.2.1:443: i/o timeout'), 1, 'CONNECT_UNAVAILABLE'],
    [json('read ECONNRESET'), '', 1, 'CLI_FAILED'],
    [json('read tcp 192.0.2.1:443: i/o timeout'), '', 1, 'CLI_FAILED'],
    [json('context deadline exceeded'), '', 1, 'CLI_FAILED'],
    [json('server replied: connect ECONNREFUSED 127.0.0.1:1234'), '', 1, 'CLI_FAILED'],
    [json('connect ECONNREFUSED 127.0.0.1:1234\naccepted'), '', 1, 'CLI_FAILED'],
    [refused, 'log', 1, 'CLI_FAILED'], ['', 'log\n' + refused, 1, 'CLI_FAILED'],
    [refused, refused, 1, 'CLI_FAILED'], [refused, '', 2, 'CLI_FAILED'],
    [JSON.stringify({ error: 'ECONNREFUSED', result: 'accepted' }), '', 1, 'CLI_FAILED'],
    ['{"error":"accepted","error":"ECONNREFUSED"}', '', 1, 'CLI_FAILED'],
    [json('ANTIGRAVITY_LS_ADDRESS is not set'), 'accepted', 1, 'CLI_FAILED'],
  ]) {
    await stub(`process.stdout.write(${JSON.stringify(stdout)}); process.stderr.write(${JSON.stringify(stderr)}); process.exitCode=${exit};`);
    await assert.rejects(() => deliverAgentapi(job), { code, message: PUSH_ERRORS[code] });
  }
});

test('private socket sidecar watches before starting and acks once; bearer is required, MCP stays unchanged', async t => {
  const f = await fixture(t), steps = [], lease = new AbortController();
  await f.stub(`require('fs').writeFileSync(${JSON.stringify(f.record)}, JSON.stringify(process.argv.slice(2)))`);
  const { target, endpoint } = await host(t, f, (method, params, disconnect) => {
    steps.push([method, params]);
    const workerId = steps[0][1].workerId;
    assert.match(workerId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    if (method === 'push_pull') {
      assert.deepEqual(params, { workerId, surface: 'ide' }); return { leaseId: 'lease-1' };
    }
    if (method === 'push_watch') {
      assert.deepEqual(params, { workerId, leaseId: 'lease-1' });
      return { job: { ...f.job, agentapiPath: '/synthetic-missing' }, signal: lease.signal };
    }
    assert.equal(method, 'push_ack'); assert.deepEqual(params, { workerId, leaseId: 'lease-1', code: 'OK' });
    lease.abort(); return { accepted: true };
  });
  const signal = new AbortController().signal;
  await assert.rejects(() => processOne({ ...target, token: 'bad' }, signal), /UNAUTHORIZED/);
  assert.deepEqual(steps, []);
  assert.equal(await processOne(target, signal, { surface: 'ide', agentapiPath: f.job.agentapiPath }), true);
  assert.deepEqual(steps.map(([m]) => m), ['push_pull', 'push_watch', 'push_ack']);
  assert.deepEqual(JSON.parse(await readFile(f.record)), ['send-message', `--title=${f.job.title}`, '--', f.job.conversationId, f.job.body]);
  assert.equal(TOOLS.length, 10); assert.equal(TOOLS.some(t => /push/.test(t.name)), false);
  await chmod(endpoint, 0o644); assert.throws(() => sidecarTarget(endpoint), /unavailable/);
  assert.throws(() => sidecarTarget('http://invalid'), /unavailable/);
});

for (const cause of ['revoke', 'disconnect', 'sidecar-stop']) test(`running child cancelled on ${cause}; no ack/replay`, async t => {
  const f = await fixture(t), lease = new AbortController(), lifecycle = new AbortController();
  const steps = []; let hostSawDisconnect = false;
  await f.stub(`require('fs').writeFileSync(${JSON.stringify(f.record)}, String(process.pid)); setTimeout(() => {}, 60_000)`);
  const { target, server } = await host(t, f, (method, _, disconnected) => {
    steps.push(method);
    if (method === 'push_pull') return { leaseId: 'lease-2' };
    assert.equal(method, 'push_watch');
    disconnected.addEventListener('abort', () => { hostSawDisconnect = true; });
    return { job: f.job, signal: lease.signal };
  });
  const work = processOne(target, lifecycle.signal);
  t.after(() => lifecycle.abort());
  const deadline = Date.now() + 5000;
  while (!await stat(f.record).catch(() => null)) { assert.ok(Date.now() < deadline, 'stub never started'); await pause(15); }
  const pid = Number(await readFile(f.record));
  if (cause === 'revoke') lease.abort(); else if (cause === 'disconnect') await server.stop(); else lifecycle.abort();
  assert.equal(await work, false);
  // kill(0) observes liveness only; no signal is sent to the recorded stub PID.
  for (;;) {
    try { process.kill(pid, 0); } catch (error) { assert.equal(error.code, 'ESRCH'); break; }
    assert.ok(Date.now() < deadline, 'child still running'); await pause(15);
  }
  while (!hostSawDisconnect) { assert.ok(Date.now() < deadline, 'host did not observe lost watch'); await pause(15); }
  assert.deepEqual(steps, ['push_pull', 'push_watch']);
});

test('different lease in watch frame is rejected before exec', async t => {
  const f = await fixture(t), methods = [];
  await f.stub(`require('fs').writeFileSync(${JSON.stringify(f.record)}, 'unexpected')`);
  const server = http.createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const { method } = JSON.parse(Buffer.concat(chunks)); methods.push(method);
    if (method === 'push_pull') return res.end(JSON.stringify({ ok: true, result: { leaseId: 'expected' } }));
    res.writeHead(200, { 'content-type': 'application/x-ndjson' });
    res.write(`${JSON.stringify({ leaseId: 'different', job: f.job })}\n`);
  });
  const socketPath = join(f.dir, 's'); server.listen(socketPath); await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  await assert.rejects(() => processOne({ socketPath, token: 'synthetic' }, new AbortController().signal));
  assert.deepEqual(methods, ['push_pull', 'push_watch']); assert.equal(await stat(f.record).catch(() => null), null);
});

test('standalone sidecar SIGTERM ends real stub child and releases watch without ack', async t => {
  const f = await fixture(t), lease = new AbortController(), methods = [];
  await f.stub(`require('fs').writeFileSync(${JSON.stringify(f.record)}, String(process.pid)); setTimeout(()=>{}, 60_000)`);
  const { endpoint } = await host(t, f, method => {
    methods.push(method);
    return method === 'push_pull' ? { leaseId: 'shutdown' } : { signal: lease.signal, job: f.job };
  });
  const worker = spawn(process.execPath, [fileURLToPath(new URL('../push-sidecar.mjs', import.meta.url))], {
    env: { PATH: dirname(process.execPath) + ':/usr/bin:/bin', DSH_BRIDGE_ENDPOINT: endpoint }, stdio: 'ignore',
  });
  t.after(() => { worker.kill('SIGTERM'); });
  const exited = once(worker, 'exit'), deadline = Date.now() + 5000;
  while (!await stat(f.record).catch(() => null)) { assert.ok(Date.now() < deadline, 'sidecar did not start stub'); await pause(15); }
  const pid = Number(await readFile(f.record)); worker.kill('SIGTERM');
  assert.deepEqual(await exited, [0, null]);
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  assert.deepEqual(methods, ['push_pull', 'push_watch']);
});

test('revoked before watch: no child starts or ack emitted', async t => {
  const f = await fixture(t), steps = [];
  await f.stub(`require('fs').writeFileSync(${JSON.stringify(f.record)}, 'unexpected')`);
  const { target } = await host(t, f, method => {
    steps.push(method);
    if (method === 'push_pull') return { leaseId: 'revoked' };
    return { job: f.job, signal: AbortSignal.abort() };
  });
  await assert.rejects(() => processOne(target, new AbortController().signal));
  assert.deepEqual(steps, ['push_pull', 'push_watch']); assert.equal(await stat(f.record).catch(() => null), null);
});
