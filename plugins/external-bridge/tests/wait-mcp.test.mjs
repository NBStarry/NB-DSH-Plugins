import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { callBridgeRpc, createMcpHandler, TOOLS } from '../mcp-server.mjs';
import { makeHostFixture } from './host-fixture.mjs';

const uri = 'ui://dsh-bridge/send-status.html', mime = 'text/html;profile=mcp-app';
const appCaps = { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: [mime] } } };
const frame = (method, params = {}) => ({ jsonrpc: '2.0', id: 1, method, params });
const call = async (handle, name, args) => (await handle(frame('tools/call', { name, arguments: args }))).result;
const statusTool = 'dsh_get_dispatch_status';
const sessionId = 'session-alpha', messageId = 'receipt-1';
const statusArgs = { sessionId, messageId };
const content = result => JSON.parse(result.content[0].text);
const explicit = { conversationId: 'Test-AGY', surface: 'app' };
const hash = text => createHash('sha256').update(text).digest('base64');

test('a SEP-1865 connection discovers one App-only tool and the exact CSP-protected HTML resource', async () => {
  const mcp = createMcpHandler({ rpc() { assert.fail('metadata must not touch the socket'); } });
  const initialized = await mcp(frame('initialize', { protocolVersion: '2025-11-25', capabilities: appCaps }));
  assert.equal(initialized.result.protocolVersion, '2025-11-25');
  assert.deepEqual(initialized.result.capabilities.resources, { listChanged: false });
  const { tools } = (await mcp(frame('tools/list'))).result;
  assert.equal(tools.length, TOOLS.length + 1);
  assert.deepEqual(tools.find(t => t.name === 'dsh_send')._meta.ui, { resourceUri: uri });
  assert.deepEqual(tools.find(t => t.name === 'dsh_team_send_member')._meta.ui, { resourceUri: uri });
  const hidden = tools.find(t => t.name === statusTool);
  assert.deepEqual(hidden._meta.ui.visibility, ['app']);
  assert.equal(hidden.annotations.readOnlyHint, true);
  assert.equal(hidden.inputSchema.additionalProperties, false);
  assert.deepEqual(hidden.inputSchema.required, ['sessionId', 'messageId']);
  for (const { pattern } of Object.values(hidden.inputSchema.properties)) {
    assert.equal(pattern, '^[A-Za-z0-9][A-Za-z0-9._:-]*$');
    for (const value of ['../x', 'x\n', 'a/b', '']) assert.equal(new RegExp(pattern, 'u').test(value), false);
  }
  const { resources } = (await mcp(frame('resources/list'))).result;
  assert.deepEqual(resources, [{ uri, name: 'DSH dispatch status', mimeType: mime, _meta: { ui: { prefersBorder: false } } }]);
  const [doc] = (await mcp(frame('resources/read', { uri }))).result.contents;
  assert.equal(doc.uri, uri); assert.equal(doc.mimeType, mime); assert.deepEqual(doc._meta, resources[0]._meta);
  const script = doc.text.match(/<script>([\s\S]+)<\/script>/)[1], css = doc.text.match(/<style>([\s\S]+)<\/style>/)[1];
  assert.match(doc.text, /default-src 'none'/);
  assert.ok(doc.text.includes(`script-src 'sha256-${hash(script)}'`));
  assert.ok(doc.text.includes(`style-src 'sha256-${hash(css)}'`));
  assert.doesNotMatch(doc.text, /<(?:script|link|iframe)\b[^>]*\b(?:src|href)=|unsafe-inline|unsafe-eval/i);
  assert.doesNotMatch(script, /\blocalStorage\b|\bimport\(/);
  assert.equal((await mcp(frame('resources/read', { uri: 'ui://dsh-bridge/../../package.json' }))).error.code, -32002);
});

test('non-App clients never see or call the helper; dsh_send preserves the original JSON text', async () => {
  const prior = { accepted: true, sessionId, messageId, mode: 'steer', beforeSeq: 3, pendingApprovals: [] };
  const seen = [];
  const mcp = createMcpHandler({ rpc(method, args) {
    seen.push([method, args]);
    assert.equal(method, 'send_message');
    return { ...prior, sessionTitle: 'Fixture', dispatchState: 'failed', relayOnline: 1, pushEnabled: true,
      sentAt: 175, elapsedMs: 0, errorCode: 'TRACKING_CAPACITY' };
  } });
  await mcp(frame('initialize', { protocolVersion: '2024-11-05' }));
  const { tools } = (await mcp(frame('tools/list'))).result;
  assert.equal(tools.length, 13);
  assert.equal(tools.some(t => t.name === statusTool), false);
  assert.deepEqual(tools.find(t => t.name === 'dsh_team_send_member')._meta.ui, { resourceUri: uri });
  assert.equal((await call(mcp, statusTool, statusArgs)).isError, true);
  const args = { sessionId, text: 'PRIVATE_TEST_PROMPT', requestId: 'repeat-once', replyTo: explicit };
  const result = await call(mcp, 'dsh_send', args);
  assert.deepEqual(seen, [['send_message', { mode: 'steer', ...args }]]);
  assert.deepEqual(content(result), prior);
  assert.deepEqual(result.structuredContent, { sessionId, sessionTitle: 'Fixture', messageId, mode: 'steer', requestId: 'repeat-once',
    replyTo: explicit, dispatchState: 'failed', relayOnline: 1, pushEnabled: true, sentAt: 175, elapsedMs: 0, errorCode: 'TRACKING_CAPACITY' });
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_TEST_PROMPT/);
});

test('member receipts preserve scope and failed waits in text, not in the card', async () => {
  const prior = { accepted: true, ...statusArgs, mode: 'steer', target: 'worker', teamId: sessionId, memberId: 'child-1', beforeSeq: 7 };
  const meta = { sessionTitle: 'Lead · worker', dispatchState: 'queued', pushEnabled: true, relayOnline: 1, sentAt: 175 };
  const args = { sessionId, target: prior.target, text: 'PRIVATE_TASK', requestId: 'member-1', replyTo: explicit, waitMs: 200 };
  function rpc(method, params) {
    if (method === 'team_send_member') return { ...prior, ...meta };
    if (method === 'wait_turn') throw Object.assign(new Error('PRIVATE_WAIT'), { code: 'ABORTED' });
    assert.equal(method, 'get_dispatch_status');
    assert.deepEqual(params, statusArgs);
    return { ...prior, ...meta, dispatchState: 'running' };
  }
  for (const capabilities of [{}, appCaps]) {
    const mcp = createMcpHandler({ rpc });
    await mcp(frame('initialize', { capabilities }));
    const result = await call(mcp, 'dsh_team_send_member', args);
    assert.equal(result.isError, false);
    assert.deepEqual(content(result), { ...prior, wait: { event: 'unavailable', code: 'ABORTED' } });
    assert.deepEqual(result.structuredContent, { ...statusArgs, ...meta, mode: 'steer', requestId: args.requestId, replyTo: explicit });
    const { sessionId, messageId } = result.structuredContent;
    const status = await call(mcp, statusTool, { sessionId, messageId });
    if (capabilities === appCaps) assert.deepEqual(status.structuredContent, { ...statusArgs, ...meta, dispatchState: 'running' });
    else assert.equal(status.isError, true);
  }
});

test('App dispatch queries require exact session and receipt IDs and recheck authorization over Unix', async t => {
  const f = makeHostFixture(); t.after(() => f.unload());
  const post = async (path, body) => assert.equal((await f.uiCall('/api/external-bridge' + path, 'POST', body)).status, 200);
  await post('/toggle', { enabled: true });
  await post('/sessions/authorize', { sessionId, authorized: true });
  await post('/push/config', { enabled: true, mode: 'sidecar' });
  const calls = [];
  const mcp = createMcpHandler({ rpc: (method, args) => {
    calls.push(method);
    return callBridgeRpc(method, args, { env: { DSH_BRIDGE_ENDPOINT: f.endpointPath }, timeoutMs: 2500 });
  } });
  await mcp(frame('initialize', { capabilities: appCaps }));
  const sent = await call(mcp, 'dsh_send', { sessionId, text: 'PRIVATE_TEST_PROMPT', replyTo: explicit });
  const args = { sessionId, messageId: sent.structuredContent.messageId };
  for (const bad of [{ ...args, target: 'worker' }, { ...args, messageId: '../trace' }, { sessionId }]) {
    assert.equal(content(await call(mcp, statusTool, bad)).code, 'INVALID_REQUEST');
  }
  assert.deepEqual(calls, ['send_message']);
  const valid = await call(mcp, statusTool, args);
  assert.equal(valid.isError, false);
  assert.equal(valid.structuredContent.dispatchState, 'queued');
  assert.equal(valid.structuredContent.sessionStatus, 'running');
  assert.equal(valid.structuredContent.surface, 'app');
  assert.equal(valid.structuredContent.relayOnline, 0);
  assert.ok(valid.structuredContent.elapsedMs >= 0);
  assert.doesNotMatch(JSON.stringify(valid), /PRIVATE_TEST_PROMPT|Test-AGY/);
  const unknown = await call(mcp, statusTool, { ...args, sessionId: 'foreign-fixture' });
  assert.equal(content(unknown).code, 'NOT_FOUND');
  assert.equal((await call(mcp, 'push_wait_state', { surface: 'app' })).isError, true);
  await post('/sessions/authorize', { sessionId, authorized: false });
  assert.deepEqual(await call(mcp, statusTool, args), unknown);
});

test('the view polls exact dispatch metadata then stops on terminal results and opts out without replyTo', async () => {
  const source = (await readFile(new URL('../ui/send-status.js', import.meta.url), 'utf8')).replace(/^import[^\n]+\n/, '');
  const nodes = new Map(), timers = new Map(), statuses = [], calls = [];
  let app, serial = 0;
  const el = id => {
    if (!nodes.has(id)) nodes.set(id, { textContent: '', dataset: {}, attrs: {},
      addEventListener(_name, fn) { this.click = fn; }, setAttribute(k, v) { this.attrs[k] = v; }, getAttribute(k) { return this.attrs[k]; } });
    return nodes.get(id);
  };
  const timeout = (fn, ms) => { const id = ++serial; timers.set(id, [fn, ms]); return id; };
  const host = { document: { getElementById: el, documentElement: {} }, window: { addEventListener() {} }, navigator: { language: 'en-US' },
    AbortController, setTimeout: timeout, clearTimeout: id => timers.delete(id), setInterval: () => 0, clearInterval() {},
    applyDocumentTheme() {}, applyHostStyleVariables() {}, App: class {
      constructor() { app = this; }
      getHostContext() { return { locale: 'zh-CN', theme: 'dark' }; }
      connect() { return Promise.resolve(); }
      callServerTool(request) { calls.push(JSON.parse(JSON.stringify(request))); return Promise.resolve(statuses.shift()); }
    } };
  runInNewContext(source, host); await Promise.resolve(); await Promise.resolve();
  const send = data => app.ontoolresult({ structuredContent: { ...statusArgs, sessionTitle: 'Fixture', sentAt: Date.now(), ...data } });
  send({ dispatchState: 'running', replyTo: explicit, relayOnline: 2, pushEnabled: true });
  assert.equal(el('state').textContent, 'DSH 运行中');
  assert.equal(el('relay').textContent, '中继在线 2');
  const [[id, [handler, ms]]] = timers;
  assert.equal(ms, 3000); timers.delete(id);
  statuses.push({ structuredContent: { ...statusArgs, dispatchState: 'delivered', elapsedMs: 2400 } });
  await handler();
  assert.equal(el('state').textContent, '已回推'); assert.equal(el('elapsed').textContent, '2s');
  assert.equal(timers.size, 0);
  assert.deepEqual(calls, [{ name: statusTool, arguments: statusArgs }]);
  send({ dispatchState: 'push_disabled' });
  assert.equal(timers.size, 0); assert.equal(el('refresh').disabled, true);
  await app.onteardown();
});

test('the actual bundled SDK exchanges SEP messages with only its parent', async () => {
  const html = await readFile(new URL('../ui/send-status.html', import.meta.url), 'utf8');
  const script = html.match(/<script>([\s\S]+)<\/script>/)[1];
  const nodes = new Map(), listeners = new Map(), calls = [], polls = new Map();
  const doc = { documentElement: { dataset: {}, setAttribute() {}, style: { setProperty() {} } }, getElementById(id) {
    if (!nodes.has(id)) nodes.set(id, { textContent: '', dataset: {}, attrs: {}, addEventListener() {},
      setAttribute(k, v) { this.attrs[k] = v; }, getAttribute(k) { return this.attrs[k]; } });
    return nodes.get(id);
  } };
  let context, handshake, serial = 0;
  const locale = { locale: 'zh-CN', theme: 'dark' };
  const receipt = { ...statusArgs, sessionTitle: 'Fixture', replyTo: explicit, dispatchState: 'running', pushEnabled: true, relayOnline: 1, sentAt: Date.now() };
  const normalize = data => JSON.parse(JSON.stringify(data));
  const send = (data, source = parent) => listeners.get('message')({ source, data: normalize(data) });
  const parent = { postMessage(data) {
    const msg = normalize(data);
    calls.push(msg.method);
    if (msg.method === 'ui/initialize') {
      handshake = msg.params.protocolVersion;
      queueMicrotask(() => send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: handshake,
        hostInfo: { name: 'synthetic-host', version: '1.0.0' }, hostCapabilities: { serverTools: {} }, hostContext: locale } }));
    } else if (msg.method === 'tools/call') {
      assert.equal(msg.params.name, statusTool);
      assert.deepEqual(msg.params.arguments, statusArgs);
      queueMicrotask(() => send({ jsonrpc: '2.0', id: msg.id, result: { content: [], structuredContent: {
        ...statusArgs, sessionTitle: 'Fixture', dispatchState: 'delivered', elapsedMs: 2300, relayOnline: 1, pushEnabled: true,
      } } }));
    }
  } };
  const window = { parent, addEventListener(name, fn) { listeners.set(name, fn); }, removeEventListener(name) { listeners.delete(name); } };
  const timers = { setTimeout(fn, ms, ...args) {
    if (ms === 3000) { const key = ++serial; polls.set(key, fn); return key; }
    const timer = setTimeout(fn, ms, ...args); timer.unref(); return timer;
  }, clearTimeout(key) { if (!polls.delete(key)) clearTimeout(key); }, setInterval: () => 0, clearInterval() {} };
  context = { window, document: doc, navigator: { language: 'en-US' }, AbortController, AbortSignal, URL, URLSearchParams,
    TextEncoder, TextDecoder, queueMicrotask, ResizeObserver: class { observe() {} }, requestAnimationFrame() {},
    ...timers, console: { debug() {}, warn() {}, error() {} } };
  runInNewContext(script, context, { codeGeneration: { strings: false, wasm: false } });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  await flush();
  assert.deepEqual(calls, ['ui/initialize', 'ui/notifications/initialized']);
  const result = { jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { content: [], structuredContent: receipt } };
  send(result, {}); await flush(); assert.equal(polls.size, 0);
  send(result); await flush(); assert.equal(nodes.get('state').textContent, 'DSH 运行中');
  assert.equal(polls.size, 1);
  await [...polls.values()][0](); await flush();
  assert.deepEqual(calls, ['ui/initialize', 'ui/notifications/initialized', 'tools/call']);
  assert.equal(nodes.get('state').textContent, '已回推'); assert.equal(polls.size, 0);
});
