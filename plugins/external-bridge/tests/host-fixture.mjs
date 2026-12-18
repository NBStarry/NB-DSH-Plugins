import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply } from '../index.js';

// macOS limits the entire Unix socket path to 103 bytes, including a private test TMPDIR.
export function makeSocketDir() {
  return mkdtempSync(join(realpathSync(process.env.DSH_TEST_SOCKET_DIR ?? tmpdir()), '.s'));
}

export function makeHostFixture({ root = makeSocketDir(), events = [
  { seq: 1, type: 'assistant/message', time: 100, data: { turn: 1, message: { content: [{ type: 'text', text: 'Ready' }] } } },
] } = {}) {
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
      get seq() { return (events.at(-1)?.seq ?? -1) + 1; },
      firstLiveSeq: 0,
      snapshotEvents: () => events,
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
    socketPath: join(root, 's'),
    directory: join(root, 'storage'),
  });

  async function uiCall(path, method = 'GET', body) {
    const route = routes.get(path.split('?')[0]);
    assert.ok(route, `route ${path} must be registered`);
    const req = new Request(`http://127.0.0.1${path}`, {
      method,
      ...(body !== undefined ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}),
    });
    const res = await route.fetch(req);
    return { status: res.status, data: await res.json() };
  }

  return {
    root, routes, listeners, agent1, uiCall, ctx, liveAgents, events,
    endpointPath: join(root, 'storage', 'endpoint.json'),
    async unload({ keepRoot = false } = {}) {
      for (const dispose of effects.splice(0).reverse()) await dispose?.();
      if (!keepRoot) rmSync(root, { recursive: true, force: true });
    },
  };
}
