import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { apply } from '../index.js';
import { callBridgeRpc, createMcpHandler, TOOLS } from '../mcp-server.mjs';
import { resolveSocketPath } from '../socket-server.js';

function makeHostFixture() {
  const root = mkdtempSync(join(tmpdir(), 'eb-host-test-'));
  const routes = new Map();
  const effects = [];
  const listeners = new Map();
  const liveAgents = new Map();

  const agent1 = {
    id: 'session-alpha',
    status: 'running',
    options: {},
    steered: [],
    cancels: [],
    session: {
      id: 'session-alpha',
      header: { id: 'session-alpha', cwd: '/repo' },
      snapshotEvents: () => [
        { seq: 1, type: 'assistant/message', time: 100, data: { turn: 1, message: { content: [{ type: 'text', text: 'Ready' }] } } },
      ],
    },
    steer(msg) { this.steered.push(msg); this.status = 'running'; },
    followup(msg) { this.steered.push(msg); this.status = 'running'; },
    cancel(cause, opts) { this.cancels.push({ cause, opts }); this.status = 'idle'; },
  };
  liveAgents.set(agent1.id, agent1);

  const ctx = {
    logger: { info() {}, warn() {} },
    agents: { get: (id) => liveAgents.get(id) },
    workspaceRegistry: { archivedSessionIds: [] },
    sessionQuery: {
      async listSessions() { return [{ header: agent1.session.header, live: true }]; },
      async readTitle(id) { return { title: `Title for ${id}` }; },
    },
    sessionController: {
      async resolveAgent(id) { return { agent: liveAgents.get(id) }; },
    },
    connection: {
      fetch: {
        register(def) {
          routes.set(def.path, def);
          return () => routes.delete(def.path);
        },
      },
    },
    effect(fn) {
      const dispose = fn();
      effects.push(dispose);
      return dispose;
    },
    on(event, fn, opts) {
      const list = listeners.get(event) ?? [];
      if (opts?.prepend) list.unshift(fn);
      else list.push(fn);
      listeners.set(event, list);
      return () => {
        const cur = listeners.get(event);
        if (cur) listeners.set(event, cur.filter((x) => x !== fn));
      };
    },
  };

  apply(ctx, {
    dshHome: root,
    directory: join(root, 'storage'),
  });

  async function uiCall(path, method = 'GET', body) {
    const route = routes.get(path);
    assert.ok(route, `route ${path} must be registered`);
    const req = new Request(`http://127.0.0.1${path}`, {
      method,
      ...(body !== undefined ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}),
    });
    const res = await route.fetch(req);
    return { status: res.status, data: await res.json() };
  }

  const expectedSocket = resolveSocketPath(root);
  return {
    root, routes, listeners, agent1, uiCall,
    endpointPath: join(root, 'storage', 'endpoint.json'),
    async unload() {
      for (const dispose of effects.splice(0).reverse()) await dispose?.();
      rmSync(root, { recursive: true, force: true });
      const sockDir = dirname(expectedSocket);
      if (sockDir !== join(root, 'run') && /dsh-eb-/.test(sockDir)) {
        rmSync(sockDir, { recursive: true, force: true });
      }
    },
  };
}

test('end-to-end Host UI routes -> Unix socket auth -> MCP stdio handler (steer, approval, cancel, no create_session)', async () => {
  const f = makeHostFixture();
  try {
    // 1. Bridge starts disabled.
    const initial = await f.uiCall('/api/external-bridge/status');
    assert.equal(initial.status, 200);
    assert.equal(initial.data.enabled, false);
    assert.equal(initial.data.listening, false);

    // 2. Enable via UI route -> Unix socket starts and endpoint.json is written.
    const enabled = await f.uiCall('/api/external-bridge/toggle', 'POST', { enabled: true });
    assert.equal(enabled.status, 200);
    assert.equal(enabled.data.enabled, true);
    assert.equal(enabled.data.listening, true);

    // 3. Invalid Bearer token rejected with 401.
    await assert.rejects(
      () => callBridgeRpc('list_authorized_sessions', {}, { target: { socketPath: enabled.data.socketPath, token: 'bad-token-012345678901234567890123456789' } }),
      /UNAUTHORIZED/,
    );

    // 4. Initialize MCP handler pointing to endpoint.json (no plaintext token in config!).
    const env = { DSH_BRIDGE_ENDPOINT: f.endpointPath };
    const mcp = createMcpHandler({ rpc: (m, p) => callBridgeRpc(m, p, { env }) });

    const init = await mcp({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
    assert.equal(init.result.serverInfo.name, 'dsh-external-bridge');

    const listedTools = await mcp({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const names = listedTools.result.tools.map((t) => t.name);
    assert.equal(names.length, TOOLS.length);
    assert.ok(!names.some((n) => /create/i.test(n)), 'must never expose a create_session tool');

    // 5. Before explicit authorization, session-alpha is hidden and rejected.
    const beforeAuth = await mcp({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'dsh_list_authorized_sessions', arguments: {} } });
    assert.deepEqual(JSON.parse(beforeAuth.result.content[0].text), { sessions: [] });

    const deniedSend = await mcp({
      jsonrpc: '2.0', id: 4, method: 'tools/call',
      params: { name: 'dsh_send', arguments: { sessionId: 'session-alpha', text: 'unauthorized' } },
    });
    assert.equal(deniedSend.result.isError, true);
    assert.match(deniedSend.result.content[0].text, /FORBIDDEN/);

    // 6. User explicitly authorizes session-alpha in DSH UI.
    const authRes = await f.uiCall('/api/external-bridge/sessions/authorize', 'POST', {
      sessionId: 'session-alpha', authorized: true, allowApproval: true,
    });
    assert.equal(authRes.status, 200);
    assert.equal(authRes.data.authorizedSessions.length, 1);

    // 7. MCP lists, steers, approves, reads, and cancels cleanly.
    const afterAuth = await mcp({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'dsh_list_authorized_sessions', arguments: {} } });
    const sessions = JSON.parse(afterAuth.result.content[0].text).sessions;
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].sessionId, 'session-alpha');

    const sent = await mcp({
      jsonrpc: '2.0', id: 6, method: 'tools/call',
      params: { name: 'dsh_send', arguments: { sessionId: 'session-alpha', text: 'steer this task' } },
    });
    assert.equal(sent.result.isError, false);
    const sentPayload = JSON.parse(sent.result.content[0].text);
    assert.equal(sentPayload.mode, 'steer');
    assert.equal(f.agent1.steered.length, 1);

    // Trigger approval via waterfall and approve through MCP.
    const approvalHandler = f.listeners.get('approval/request')[0];
    const pendingApproval = approvalHandler(
      { agent: f.agent1, toolName: 'bash', callId: 'call-9', reason: 'npm test', signal: new AbortController().signal },
      () => new Promise(() => {}),
    );
    const readWithApproval = await mcp({
      jsonrpc: '2.0', id: 7, method: 'tools/call',
      params: { name: 'dsh_read_recent', arguments: { sessionId: 'session-alpha' } },
    });
    const readData = JSON.parse(readWithApproval.result.content[0].text);
    assert.equal(readData.pendingApprovals.length, 1);

    const decided = await mcp({
      jsonrpc: '2.0', id: 8, method: 'tools/call',
      params: {
        name: 'dsh_decide_approval',
        arguments: { sessionId: 'session-alpha', approvalId: readData.pendingApprovals[0].approvalId, decision: 'allow' },
      },
    });
    assert.equal(decided.result.isError, false);
    assert.equal(await pendingApproval, 'allowed-once');

    // Cancel runaway turn through MCP.
    const cancelled = await mcp({
      jsonrpc: '2.0', id: 9, method: 'tools/call',
      params: { name: 'dsh_cancel_turn', arguments: { sessionId: 'session-alpha' } },
    });
    assert.equal(JSON.parse(cancelled.result.content[0].text).cancelled, true);

    // 8. Rotate token: MCP reading endpoint.json keeps working seamlessly without restart!
    await f.uiCall('/api/external-bridge/token/rotate', 'POST');
    const afterRotate = await mcp({ jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'dsh_list_authorized_sessions', arguments: {} } });
    assert.equal(afterRotate.result.isError, false);

    // 9. Revoke all -> MCP immediately denied.
    await f.uiCall('/api/external-bridge/sessions/revoke-all', 'POST');
    const afterRevoke = await mcp({
      jsonrpc: '2.0', id: 11, method: 'tools/call',
      params: { name: 'dsh_send', arguments: { sessionId: 'session-alpha', text: 'after revoke' } },
    });
    assert.equal(afterRevoke.result.isError, true);
    assert.match(afterRevoke.result.content[0].text, /FORBIDDEN/);
  } finally {
    await f.unload();
  }
});

test('client.js loads cleanly in ModuleLoader and registers chat event, header control, badge, and settings section', () => {
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
  let registered = null;
  const sandbox = {
    window: { __ModuleLoader__: { load(def) { registered = def; } } },
  };
  vm.runInNewContext(source, sandbox);
  assert.equal(registered.id, '@local/dsh-external-bridge');
  const plugin = registered.factory((mod) => {
    if (mod === 'react') return { createElement() {}, Fragment: Symbol('Fragment'), useState: () => [null, () => {}], useEffect() {}, useCallback: (f) => f, useRef: () => ({}), useId: () => 'id', useSyncExternalStore() {} };
    if (mod === 'react-dom') return { createPortal: (x) => x };
    throw new Error(`Unexpected require: ${mod}`);
  });
  const slots = [];
  let eventDef = null;
  let locales = null;
  plugin.apply({
    effect(fn) { return fn(); },
    locale: { register(ns, dicts) { locales = { ns, dicts }; return () => {}; }, bind: () => (k) => k },
    uiConversation: { events: { register(def) { eventDef = def; return () => {}; } } },
    slots: {
      inject(_name, fn) { fn(); },
      register(opts) { slots.push(opts); return () => {}; },
    },
  });
  assert.equal(locales.ns, 'local-external-bridge');
  assert.equal(eventDef.kind, 'external-bridge-input');
  assert.deepEqual(slots.map((s) => s.name), [
    'conversation.chat.user.before',
    'conversation.session.header.actions',
    'settings.section',
  ]);
});

test('mcp-server.mjs runs over real stdio JSON-RPC even when invoked via symlink', async () => {
  const f = makeHostFixture();
  try {
    await f.uiCall('/api/external-bridge/toggle', 'POST', { enabled: true });
    await f.uiCall('/api/external-bridge/sessions/authorize', 'POST', {
      sessionId: 'session-alpha', authorized: true, allowApproval: true,
    });

    const scriptRealPath = fileURLToPath(new URL('../mcp-server.mjs', import.meta.url));
    const symlinkPath = join(f.root, 'mcp-symlink.mjs');
    symlinkSync(scriptRealPath, symlinkPath);

    const child = spawn(process.execPath, [symlinkPath], {
      env: { ...process.env, DSH_BRIDGE_ENDPOINT: f.endpointPath },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const exited = new Promise((resolve) => child.once('exit', resolve));
    const responses = [];
    let buffer = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      let idx;
      while ((idx = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (line) responses.push(JSON.parse(line));
      }
    });

    const waitForCount = (n) => new Promise((resolve, reject) => {
      const deadline = setTimeout(() => reject(new Error(`Timed out waiting for ${n} MCP stdio responses (got ${responses.length})`)), 5000);
      const tick = () => {
        if (responses.length >= n) {
          clearTimeout(deadline);
          resolve();
        } else {
          setTimeout(tick, 10);
        }
      };
      tick();
    });

    try {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } })}\n`);
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })}\n`);
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'dsh_list_authorized_sessions', arguments: {} } })}\n`);
      child.stdin.end();

      await waitForCount(3);
      await exited;
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill();
    }

    assert.equal(responses[0].id, 1);
    assert.equal(responses[0].result.serverInfo.name, 'dsh-external-bridge');
    assert.equal(responses[1].id, 2);
    assert.equal(responses[1].result.tools.length, TOOLS.length);
    assert.equal(responses[2].id, 3);
    assert.equal(responses[2].result.isError, false);
    const listed = JSON.parse(responses[2].result.content[0].text);
    assert.equal(listed.sessions.length, 1);
    assert.equal(listed.sessions[0].sessionId, 'session-alpha');
  } finally {
    await f.unload();
  }
});
