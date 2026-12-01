/**
 * DSH Host entrypoint for @local/dsh-external-bridge.
 * Exposes owner-authenticated UI control routes on ctx.connection.fetch,
 * manages the private Unix socket bridge lifecycle, and hooks approval/question
 * waterfalls and session events for explicitly authorized sessions.
 */
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createBridgeStore, defaultBridgeDir, dshHome } from './store.js';
import { createBridgeCore } from './core.js';
import { resolveSocketPath, startSocketServer } from './socket-server.js';

export const name = 'external-bridge';
export const inject = ['agents', 'sessionQuery', 'sessionController', 'workspaceRegistry', 'connection'];

const API_PREFIX = '/api/external-bridge';
const MAX_UI_BODY = 32 * 1024;
const MCP_SCRIPT_PATH = join(dirname(fileURLToPath(import.meta.url)), 'mcp-server.mjs');

function jsonResponse(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}

async function readUiJson(request) {
  const text = await request.text();
  if (Buffer.byteLength(text, 'utf8') > MAX_UI_BODY) {
    throw Object.assign(new Error('Body too large'), { statusCode: 413, code: 'BODY_TOO_LARGE' });
  }
  let body;
  try {
    body = text.trim() ? JSON.parse(text) : {};
  } catch {
    throw Object.assign(new Error('Invalid JSON'), { statusCode: 400, code: 'INVALID_JSON' });
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw Object.assign(new Error('Expected JSON object'), { statusCode: 400, code: 'INVALID_REQUEST' });
  }
  return body;
}

export function apply(ctx, config = {}) {
  const home = typeof config.dshHome === 'string' && config.dshHome ? config.dshHome : dshHome();
  const directory = typeof config.directory === 'string' && config.directory ? config.directory : defaultBridgeDir(home);
  const socketPath = typeof config.socketPath === 'string' && config.socketPath ? config.socketPath : resolveSocketPath(home);

  const store = createBridgeStore({ directory, logger: ctx.logger });
  const core = createBridgeCore(ctx, store);

  let server = null;
  let serverError = null;
  let lifecycle = Promise.resolve();
  let disposed = false;

  const serializeLifecycle = (work) => {
    const next = lifecycle.then(work, work);
    lifecycle = next.then(() => {}, () => {});
    return next;
  };

  async function syncServer() {
    return serializeLifecycle(async () => {
      if (disposed || !store.isEnabled()) {
        const running = server;
        server = null;
        serverError = null;
        await store.removeEndpoint();
        if (running) await running.stop();
        return;
      }
      if (server) return;
      try {
        serverError = null;
        server = await startSocketServer({
          socketPath,
          verifyToken: store.verifyToken,
          dispatchRpc: core.dispatchRpc,
          recordAudit: store.recordAudit,
        });
        await store.writeEndpoint({ socketPath: server.socketPath });
        ctx.logger?.info?.(`external-bridge: private Unix socket listening at ${server.socketPath}`);
      } catch (error) {
        server = null;
        serverError = String(error?.message ?? error);
        await store.removeEndpoint();
        ctx.logger?.warn?.(`external-bridge: failed to start Unix socket: ${serverError}`);
      }
    });
  }

  async function buildUiStatus(signal) {
    const snap = store.snapshot();
    const sessions = [];
    for (const [sessionId, auth] of Object.entries(snap.authorizedSessions)) {
      const live = ctx.agents?.get?.(sessionId);
      let title = null;
      if (typeof ctx.sessionQuery?.readTitle === 'function') {
        try {
          const res = await ctx.sessionQuery.readTitle(sessionId, signal);
          if (typeof res?.title === 'string' && res.title.trim()) title = res.title.trim().slice(0, 200);
        } catch { /* ignore */ }
      }
      sessions.push({
        sessionId,
        title,
        live: Boolean(live),
        status: live ? (live.status === 'running' ? 'running' : 'idle') : 'persisted',
        authorizedAt: auth.authorizedAt,
        allowApproval: auth.allowApproval,
      });
    }
    return {
      ok: true,
      enabled: snap.enabled,
      listening: server !== null,
      socketPath: server?.socketPath ?? socketPath,
      endpointPath: snap.endpointPath,
      tokenConfigured: snap.tokenConfigured,
      tokenPrefix: snap.tokenPrefix,
      serverError,
      mcpConfigSnippet: {
        mcpServers: {
          'dsh-desktop': {
            command: 'node',
            args: [MCP_SCRIPT_PATH],
            env: {
              DSH_BRIDGE_ENDPOINT: snap.endpointPath,
            },
          },
        },
      },
      authorizedSessions: sessions,
      pending: core.pendingSummary(),
      audit: snap.audit,
    };
  }

  const statusRoute = async (request) => {
    if (request.method !== 'GET') return jsonResponse(405, { ok: false, error: 'Method not allowed' });
    try {
      return jsonResponse(200, await buildUiStatus(request.signal));
    } catch (error) {
      return jsonResponse(500, { ok: false, error: String(error?.message ?? error) });
    }
  };

  const sessionStateRoute = async (request) => {
    if (request.method !== 'GET') return jsonResponse(405, { ok: false, error: 'Method not allowed' });
    try {
      const sessionId = new URL(request.url).searchParams.get('sessionId') ?? '';
      if (!sessionId || sessionId.length > 256) return jsonResponse(400, { ok: false, error: 'Invalid sessionId' });
      const auth = store.getAuthorization(sessionId);
      let eligible = true;
      try {
        await core.inspectSessionEligibility(sessionId, request.signal);
      } catch {
        eligible = false;
      }
      return jsonResponse(200, {
        ok: true,
        enabled: store.isEnabled(),
        listening: server !== null,
        sessionId,
        eligible,
        authorized: auth !== null,
        allowApproval: auth?.allowApproval ?? true,
        authorizedAt: auth?.authorizedAt ?? null,
      });
    } catch (error) {
      return jsonResponse(500, { ok: false, error: String(error?.message ?? error) });
    }
  };

  const toggleRoute = async (request) => {
    if (request.method !== 'POST') return jsonResponse(405, { ok: false, error: 'Method not allowed' });
    try {
      const body = await readUiJson(request);
      if (typeof body.enabled !== 'boolean') {
        return jsonResponse(400, { ok: false, error: 'enabled must be boolean' });
      }
      await store.setEnabled(body.enabled);
      if (!body.enabled) core.onRevokeAll();
      await syncServer();
      return jsonResponse(200, await buildUiStatus(request.signal));
    } catch (error) {
      return jsonResponse(error?.statusCode ?? 500, { ok: false, error: String(error?.message ?? error) });
    }
  };

  const rotateTokenRoute = async (request) => {
    if (request.method !== 'POST') return jsonResponse(405, { ok: false, error: 'Method not allowed' });
    try {
      await store.rotateToken();
      if (server) await store.writeEndpoint({ socketPath: server.socketPath });
      return jsonResponse(200, await buildUiStatus(request.signal));
    } catch (error) {
      return jsonResponse(error?.statusCode ?? 500, { ok: false, error: String(error?.message ?? error) });
    }
  };

  const authorizeSessionRoute = async (request) => {
    if (request.method !== 'POST') return jsonResponse(405, { ok: false, error: 'Method not allowed' });
    try {
      const body = await readUiJson(request);
      const { sessionId, authorized, allowApproval } = body;
      if (typeof sessionId !== 'string' || !sessionId || typeof authorized !== 'boolean') {
        return jsonResponse(400, { ok: false, error: 'sessionId (string) and authorized (boolean) are required' });
      }
      if (allowApproval !== undefined && typeof allowApproval !== 'boolean') {
        return jsonResponse(400, { ok: false, error: 'allowApproval must be boolean' });
      }
      if (authorized) {
        await core.inspectSessionEligibility(sessionId, request.signal);
      }
      await store.setSessionAuthorization(sessionId, { authorized, allowApproval });
      if (!authorized) core.onSessionRevoked(sessionId);
      else if (allowApproval === false) core.onApprovalDisabled(sessionId);
      return jsonResponse(200, await buildUiStatus(request.signal));
    } catch (error) {
      return jsonResponse(error?.statusCode ?? 500, { ok: false, error: String(error?.message ?? error) });
    }
  };

  const revokeAllRoute = async (request) => {
    if (request.method !== 'POST') return jsonResponse(405, { ok: false, error: 'Method not allowed' });
    try {
      await store.revokeAllSessions();
      core.onRevokeAll();
      return jsonResponse(200, await buildUiStatus(request.signal));
    } catch (error) {
      return jsonResponse(error?.statusCode ?? 500, { ok: false, error: String(error?.message ?? error) });
    }
  };

  if (ctx.connection?.fetch?.register) {
    ctx.effect(() => ctx.connection.fetch.register({
      path: `${API_PREFIX}/status`, methods: ['GET'], requestBody: 'buffered', fetch: statusRoute,
    }), 'external-bridge: status route');
    ctx.effect(() => ctx.connection.fetch.register({
      path: `${API_PREFIX}/session`, methods: ['GET'], requestBody: 'buffered', fetch: sessionStateRoute,
    }), 'external-bridge: session route');
    ctx.effect(() => ctx.connection.fetch.register({
      path: `${API_PREFIX}/toggle`, methods: ['POST'], requestBody: 'buffered', fetch: toggleRoute,
    }), 'external-bridge: toggle route');
    ctx.effect(() => ctx.connection.fetch.register({
      path: `${API_PREFIX}/token/rotate`, methods: ['POST'], requestBody: 'buffered', fetch: rotateTokenRoute,
    }), 'external-bridge: rotate token route');
    ctx.effect(() => ctx.connection.fetch.register({
      path: `${API_PREFIX}/sessions/authorize`, methods: ['POST'], requestBody: 'buffered', fetch: authorizeSessionRoute,
    }), 'external-bridge: authorize route');
    ctx.effect(() => ctx.connection.fetch.register({
      path: `${API_PREFIX}/sessions/revoke-all`, methods: ['POST'], requestBody: 'buffered', fetch: revokeAllRoute,
    }), 'external-bridge: revoke-all route');
  }

  ctx.on('approval/request', (request, next) => core.handleApprovalRequest(request, next), { prepend: true });
  ctx.on('user-questions/request', (request, next) => core.handleQuestionRequest(request, next), { prepend: true });
  ctx.on('session/event', (session, event) => {
    try { core.onSessionEvent(session, event); } catch { /* never disrupt session stream */ }
  });

  void syncServer();

  ctx.effect(() => async () => {
    disposed = true;
    core.close();
    await syncServer();
  }, 'external-bridge: socket lifecycle');
}
