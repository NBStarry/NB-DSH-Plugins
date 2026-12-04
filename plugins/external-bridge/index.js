/**
 * DSH Host entrypoint for @local/dsh-external-bridge.
 * Exposes owner-authenticated UI control routes on ctx.connection.fetch,
 * manages the private Unix socket bridge lifecycle, and hooks approval/question
 * waterfalls and session events for explicitly authorized sessions.
 */
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { bindingAddress, createBridgeStore, defaultBridgeDir, dshHome, pushConfig, sessionPush } from './store.js';
import { bridgeError, createBridgeCore } from './core.js';
import { createReversePush } from './reverse-push.js';
import { safeText } from './push-content.js';
import { isRelaySurface } from './push-transport.js';
import { resolveSocketPath, startSocketServer } from './socket-server.js';

export const name = 'external-bridge';
export const inject = ['agents', 'sessionQuery', 'sessionController', 'workspaceRegistry', 'connection'];

const API_PREFIX = '/api/external-bridge';
const MAX_UI_BODY = 32 * 1024;
const TITLE_TTL_MS = 15_000;
const PACKAGE_DIR = dirname(fileURLToPath(import.meta.url));
const PUSH_METHODS = new Set(['push_pull', 'push_watch', 'push_ack', 'push_wait_state']);
const AGY_LIMIT = 60;
const RUN_STATES = ['unspecified', 'idle', 'running', 'cancelling'];
const AGY_ROW_KEYS = new Set(['id', 'title', 'surface', 'runState', 'updateTime']);
const plain = value => value && typeof value === 'object' && !Array.isArray(value);

function agyMetadata(row) {
  const invalid = () => bridgeError('INVALID_REQUEST', 'Invalid AGY conversation metadata');
  if (!plain(row) || Object.keys(row).some(key => !AGY_ROW_KEYS.has(key))) throw invalid();
  const { id, title, surface, runState, updateTime } = row;
  if (!isRelaySurface(surface) || id === undefined) throw invalid();
  const peer = bindingAddress({ conversationId: id, title, surface }, 'AGY conversation metadata');
  const state = typeof runState === 'string' ? runState.replace(/^RUN_STATE_/, '').toLowerCase()
    : Number.isInteger(runState) ? RUN_STATES[runState] : undefined;
  if (runState !== undefined && !RUN_STATES.includes(state)) throw invalid();
  const time = typeof updateTime === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(updateTime) ? Date.parse(updateTime) : updateTime;
  if (updateTime !== undefined && (!Number.isSafeInteger(time) || time < 0 || time > 8.64e15)) throw invalid();
  return { id, title: peer.title ?? null, surface, runState: state ?? null, updateTime: time ?? null };
}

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

function uiError(error) {
  return jsonResponse(error?.statusCode ?? 500, { ok: false, error: String(error?.message ?? error),
    ...(error?.code === 'SESSION_BOUND_CONFLICT' ? { code: error.code, boundTo: error.boundTo } : {}) });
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
  const core = createBridgeCore(ctx, store, {
    onPending: e => push.pending(e), onSettled: e => push.settled(e),
    pushSummary: () => push.summary(), describePush: id => push.describe(id), dispatchPush: (id, peer) => push.dispatchMeta(id, peer),
  });
  const push = createReversePush(ctx, store, core);

  let server = null;
  let serverError = null;
  let lifecycle = Promise.resolve();
  let disposed = false;
  let sidecarRows = [];
  const titleCache = new Map(); // One slot per authorized, unarchived session (bounded by the store).
  const titleLifetime = new AbortController();

  function syncAgyConversations(params) {
    if (!plain(params) || Object.keys(params).some(key => key !== 'conversations') || !Array.isArray(params.conversations)) {
      throw bridgeError('INVALID_REQUEST', 'Expected AGY conversation metadata array');
    }
    const rows = params.conversations.map(agyMetadata);
    const surfaces = new Set(rows.map(row => row.surface));
    const perSurface = new Map();
    for (const row of [...sidecarRows.filter(row => !surfaces.has(row.surface)), ...rows]) {
      const key = JSON.stringify([row.surface, row.id]);
      if (!perSurface.has(key) || (row.updateTime ?? 0) > (perSurface.get(key).updateTime ?? 0)) perSurface.set(key, row);
    }
    sidecarRows = [...perSurface.values()].sort((a, b) => (b.updateTime ?? 0) - (a.updateTime ?? 0)).slice(0, AGY_LIMIT);
    return { accepted: true, count: sidecarRows.length };
  }

  function agyConversations() {
    const candidates = new Map();
    const merge = row => {
      const prev = candidates.get(row.id);
      const latest = (row.updateTime ?? 0) >= (prev?.updateTime ?? 0);
      const first = latest ? row : prev, second = latest ? prev : row;
      candidates.set(row.id, { id: row.id, title: first.title ?? second?.title ?? null,
        surface: first.surface ?? second?.surface ?? 'app', runState: first.runState ?? second?.runState ?? null,
        updateTime: first.updateTime ?? second?.updateTime ?? null });
    };
    for (const id of store.authorizedSessionIds()) {
      if (core.isArchived(id)) continue;
      const boundTo = store.getBinding(id);
      if (boundTo) merge({ id: boundTo.conversationId, title: boundTo.title, surface: boundTo.surface, updateTime: boundTo.boundAt });
      for (const peer of push.describe(id).recentPeers) merge({ id: peer.conversationId, title: peer.title,
        surface: peer.surface, updateTime: peer.lastAt });
    }
    for (const row of sidecarRows) merge(row);
    return [...candidates.values()].sort((a, b) => (b.updateTime ?? 0) - (a.updateTime ?? 0));
  }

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
        sidecarRows = [];
        await push.stop();
        if (running) {
          await store.removeEndpoint();
          await running.stop();
        }
        return;
      }
      if (server) return;
      let starting;
      try {
        serverError = null;
        starting = await startSocketServer({
          socketPath,
          verifyToken: token => !!server && store.verifyToken(token),
          dispatchRpc: (method, params, signal) => method === 'agy_conversations_sync' ? syncAgyConversations(params)
            : PUSH_METHODS.has(method) ? push.rpc(method, params, signal) : core.dispatchRpc(method, params, signal),
          recordAudit: store.recordAudit,
        });
        // Attach live cursors before advertising readiness; otherwise a new
        // turn can enter the startup floor instead of being delivered.
        await push.start();
        await store.writeEndpoint({ socketPath: starting.socketPath });
        server = starting;
        ctx.logger?.info?.(`external-bridge: private Unix socket listening at ${server.socketPath}`);
      } catch (error) {
        await push.stop();
        if (starting) {
          await store.removeEndpoint();
          await starting.stop();
        }
        server = null;
        serverError = String(error?.message ?? error);
        ctx.logger?.warn?.(`external-bridge: failed to start Unix socket: ${serverError}`);
      }
    });
  }

  function freshTitle(entry) {
    const age = Date.now() - entry?.cached?.at;
    return age >= 0 && age < TITLE_TTL_MS ? entry.cached.title : null;
  }

  async function loadUiTitle(sessionId, signal) {
    signal.throwIfAborted();
    if (typeof ctx.sessionQuery?.readTitle !== 'function') return null;
    let entry = titleCache.get(sessionId);
    if (!entry) titleCache.set(sessionId, entry = { serial: 0 });
    if (freshTitle(entry)) return null;

    const serial = ++entry.serial;
    try {
      const result = await ctx.sessionQuery.readTitle(sessionId, signal);
      signal.throwIfAborted();
      const title = safeText(typeof result?.title === 'string' ? result.title.trim() : null, 200);
      return title ? { sessionId, entry, title, at: Date.now(), serial } : null;
    } catch {
      signal.throwIfAborted();
      return null;
    }
  }

  async function buildUiStatus(requestSignal) {
    const signal = requestSignal ? AbortSignal.any([requestSignal, titleLifetime.signal]) : titleLifetime.signal;
    signal.throwIfAborted();
    const titles = await Promise.all(store.authorizedSessionIds().filter(id => !core.isArchived(id))
      .map(id => loadUiTitle(id, signal)));
    signal.throwIfAborted();
    // Detached entries cannot be filled after revoke, archive or unload.
    for (const read of titles) {
      if (!read) continue;
      const { sessionId, entry, ...cached } = read;
      if (titleCache.get(sessionId) === entry && store.isAuthorized(sessionId) && !core.isArchived(sessionId) &&
          cached.serial > (entry.cached?.serial ?? 0)) entry.cached = cached;
    }

    // Authorization, bindings and runtime state may all have changed while reading titles.
    const snap = store.snapshot();
    const sessions = [];
    for (const [sessionId, auth] of Object.entries(snap.authorizedSessions)) {
      const archived = core.isArchived(sessionId);
      const live = ctx.agents?.get?.(sessionId);
      sessions.push({
        sessionId,
        title: archived ? null : freshTitle(titleCache.get(sessionId)),
        push: auth.push,
        ...push.describe(sessionId),
        live: Boolean(live),
        status: live ? (live.status === 'running' ? 'running' : 'idle') : 'persisted',
        authorizedAt: auth.authorizedAt,
        allowApproval: auth.allowApproval,
        boundTo: archived ? null : store.getBinding(sessionId),
      });
    }
    return {
      ok: true,
      enabled: snap.enabled,
      listening: server !== null,
      socketPath: server?.socketPath ?? socketPath,
      endpointPath: snap.endpointPath,
      tokenConfigured: snap.tokenConfigured,
      push: snap.push,
      pushStatus: push.status(),
      serverError,
      mcpConfigSnippet: {
        mcpServers: {
          'dsh-desktop': {
            command: 'node',
            args: [join(PACKAGE_DIR, 'mcp-server.mjs')],
            env: {
              DSH_BRIDGE_ENDPOINT: snap.endpointPath,
            },
          },
        },
      },
      sidecarConfigSnippet: {
        display_name: 'DSH External Bridge Push Relay',
        description: 'Relays reverse push notifications from authorized DSH sessions into Antigravity.',
        command: 'node', args: [join(PACKAGE_DIR, 'push-sidecar.mjs')],
        env: { DSH_BRIDGE_ENDPOINT: snap.endpointPath }, restart_policy: 'always',
      },
      authorizedSessions: sessions,
      agyConversations: agyConversations(),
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
      let eligible = true;
      try {
        await core.inspectSessionEligibility(sessionId, request.signal);
      } catch {
        eligible = false;
      }
      const auth = store.getAuthorization(sessionId);
      return jsonResponse(200, {
        ok: true,
        enabled: store.isEnabled(),
        listening: server !== null,
        sessionId,
        eligible,
        authorized: auth !== null,
        allowApproval: auth?.allowApproval ?? true,
        authorizedAt: auth?.authorizedAt ?? null,
        sessionPush: auth?.push ?? null,
        boundTo: eligible && !core.isArchived(sessionId) ? store.getBinding(sessionId) : null,
        agyConversations: agyConversations(),
        ...(eligible ? push.describe(sessionId) : { pushEnabled: false, recentPeers: [] }),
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
      const release = !body.enabled ? core.holdTeam() : undefined;
      try {
        await push.change(() => true, async () => {
          await store.setEnabled(body.enabled);
          if (!body.enabled) core.onRevokeAll();
          await syncServer();
        }, true);
      } finally { release?.(); }
      return jsonResponse(200, await buildUiStatus(request.signal));
    } catch (error) {
      return jsonResponse(error?.statusCode ?? 500, { ok: false, error: String(error?.message ?? error) });
    }
  };

  const rotateTokenRoute = async (request) => {
    if (request.method !== 'POST') return jsonResponse(405, { ok: false, error: 'Method not allowed' });
    try {
      await push.change(() => store.getPushConfig().mode === 'sidecar', async () => {
        await store.rotateToken();
        if (server) {
          await server.disconnect();
          await store.writeEndpoint({ socketPath: server.socketPath });
        }
      });
      return jsonResponse(200, await buildUiStatus(request.signal));
    } catch (error) {
      return jsonResponse(error?.statusCode ?? 500, { ok: false, error: String(error?.message ?? error) });
    }
  };

  const authorizeSessionRoute = async (request) => {
    if (request.method !== 'POST') return jsonResponse(405, { ok: false, error: 'Method not allowed' });
    try {
      const body = await readUiJson(request);
      const { sessionId, authorized, allowApproval, requireAuthorized, bindTo } = body;
      if (bindTo !== undefined) {
        if (authorized !== true) throw bridgeError('INVALID_REQUEST', 'bindTo requires authorized=true');
        bindingAddress(bindTo, 'bindTo');
      }
      if (typeof sessionId !== 'string' || !sessionId || typeof authorized !== 'boolean') {
        return jsonResponse(400, { ok: false, error: 'sessionId (string) and authorized (boolean) are required' });
      }
      if (allowApproval !== undefined && typeof allowApproval !== 'boolean') {
        return jsonResponse(400, { ok: false, error: 'allowApproval must be boolean' });
      }
      if (typeof requireAuthorized !== 'undefined' && typeof requireAuthorized !== 'boolean') {
        return jsonResponse(400, { ok: false, error: 'requireAuthorized must be boolean' });
      }
      // Apply the narrow gate before any asynchronous eligibility query; approval changes do not cancel unrelated turns.
      const changingGrant = !authorized || !store.isAuthorized(sessionId);
      const disablingApproval = authorized && allowApproval === false;
      const release = !authorized || disablingApproval ? core.holdTeam(sessionId, disablingApproval) : undefined;
      if (!authorized) push.clearTeam(sessionId);
      try {
        await push.change(e => e.sessionId === sessionId && (changingGrant || (disablingApproval && e.type !== 'turnEnd')), async () => {
          if (authorized) await core.inspectSessionEligibility(sessionId, request.signal);
          await store.setSessionAuthorization(sessionId, { authorized, allowApproval, requireAuthorized, bindTo,
            validate: authorized ? () => checkActiveSession(sessionId, request.signal) : undefined,
            onBindingChanged: next => core.cancelIncompatibleTeamSends(sessionId, next) });
          if (!authorized) {
            titleCache.delete(sessionId);
            core.onSessionRevoked(sessionId);
            await push.forget(sessionId);
          } else if (disablingApproval) core.onApprovalDisabled(sessionId);
        });
      } finally { release?.(); }
      return jsonResponse(200, await buildUiStatus(request.signal));
    } catch (error) {
      return uiError(error);
    }
  };

  function checkActiveSession(sessionId, signal) {
    signal?.throwIfAborted();
    if (core.isArchived(sessionId)) throw bridgeError('FORBIDDEN', 'Archived sessions cannot be bound or authorized', 403);
  }

  const sessionBindingRoute = unbind => async request => {
    if (request.method !== 'POST') return jsonResponse(405, { ok: false, error: 'Method not allowed' });
    try {
      const { sessionId, force, ...address } = await readUiJson(request);
      if (typeof sessionId !== 'string' || !sessionId || sessionId !== sessionId.trim() || sessionId.length > 256) {
        throw bridgeError('INVALID_REQUEST', 'Invalid sessionId');
      }
      if (unbind ? force !== undefined || Object.keys(address).length !== 0 : force !== undefined && typeof force !== 'boolean') {
        throw bridgeError('INVALID_REQUEST', 'Invalid binding parameters');
      }
      if (!unbind) bindingAddress(address);
      if (!store.isAuthorized(sessionId)) throw bridgeError('FORBIDDEN', 'Explicit session authorization required', 403);
      await core.inspectSessionEligibility(sessionId, request.signal);
      await store.setSessionBinding(sessionId, unbind ? null : address, { force,
        validate: () => checkActiveSession(sessionId, request.signal),
        onBindingChanged: next => core.cancelIncompatibleTeamSends(sessionId, next) });
      return jsonResponse(200, await buildUiStatus(request.signal));
    } catch (error) { return uiError(error); }
  };

  const revokeAllRoute = async (request) => {
    if (request.method !== 'POST') return jsonResponse(405, { ok: false, error: 'Method not allowed' });
    try {
      const release = core.holdTeam();
      try {
        await push.change(() => true, async () => {
          const ids = store.authorizedSessionIds();
          await store.revokeAllSessions();
          titleCache.clear();
          core.onRevokeAll();
          await Promise.all(ids.map(id => push.forget(id)));
        });
      } finally { release(); }
      return jsonResponse(200, await buildUiStatus(request.signal));
    } catch (error) {
      return jsonResponse(error?.statusCode ?? 500, { ok: false, error: String(error?.message ?? error) });
    }
  };

  const pushRoute = (perSession) => async request => {
    if (request.method !== 'POST') return jsonResponse(405, { ok: false, error: 'Method not allowed' });
    try {
      const body = await readUiJson(request);
      if (perSession) {
        const { sessionId, ...patch } = body;
        const auth = store.getAuthorization(sessionId);
        if (!auth) return jsonResponse(403, { ok: false, error: 'Explicit session authorization required' });
        sessionPush(patch, auth.push); // Reject bad input before touching queued notifications.
        await push.change(e => e.sessionId === sessionId && (Object.hasOwn(patch, 'mode') || !e.peer),
          () => store.setSessionPush(sessionId, patch));
      } else {
        pushConfig(body, store.getPushConfig());
        // A prior edit may still be waiting for disk. Gate the fields actually requested,
        // not a diff against a snapshot which that edit is about to replace.
        const affects = e => ['enabled', 'mode', 'agentapiPath'].some(k => Object.hasOwn(body, k)) ||
          Object.hasOwn(body.events ?? {}, e.type) ||
          (Object.hasOwn(body, 'defaultConversationId') && !e.peer && !store.getAuthorization(e.sessionId)?.push.conversationId);
        await push.change(affects, () => store.setPushConfig(body), true);
      }
      return jsonResponse(200, await buildUiStatus(request.signal));
    } catch (error) {
      return jsonResponse(error?.statusCode ?? 500, { ok: false, error: String(error?.message ?? 'Could not save push settings') });
    }
  };

  function ownerOnly(route) {
    return async request => {
      // Exact Fetch callbacks do not receive the admitted Peer; re-admit through Connection.
      const admission = ctx.connection.admit?.({ headers: request.headers });
      if (admission?.peer?.principal?.kind !== 'owner' || admission.peer.signal?.aborted) {
        return jsonResponse(admission?.rejection ?? 403, { ok: false, error: 'Owner access required' });
      }
      return route(request);
    };
  }

  if (ctx.connection?.fetch?.register) {
    for (const [path, unbind] of [['/sessions/bind', false], ['/sessions/unbind', true]]) {
      ctx.effect(() => ctx.connection.fetch.register({
        path: API_PREFIX + path, methods: ['POST'], requestBody: 'buffered', fetch: ownerOnly(sessionBindingRoute(unbind)),
      }), 'external-bridge: ' + path);
    }
    for (const [path, perSession] of [['/push/config', false], ['/sessions/push', true]]) {
      ctx.effect(() => ctx.connection.fetch.register({
        path: API_PREFIX + path, methods: ['POST'], requestBody: 'buffered', fetch: ownerOnly(pushRoute(perSession)),
      }), 'external-bridge: ' + path);
    }
    ctx.effect(() => ctx.connection.fetch.register({
      path: `${API_PREFIX}/status`, methods: ['GET'], requestBody: 'buffered', fetch: ownerOnly(statusRoute),
    }), 'external-bridge: status route');
    ctx.effect(() => ctx.connection.fetch.register({
      path: `${API_PREFIX}/session`, methods: ['GET'], requestBody: 'buffered', fetch: ownerOnly(sessionStateRoute),
    }), 'external-bridge: session route');
    ctx.effect(() => ctx.connection.fetch.register({
      path: `${API_PREFIX}/toggle`, methods: ['POST'], requestBody: 'buffered', fetch: ownerOnly(toggleRoute),
    }), 'external-bridge: toggle route');
    ctx.effect(() => ctx.connection.fetch.register({
      path: `${API_PREFIX}/token/rotate`, methods: ['POST'], requestBody: 'buffered', fetch: ownerOnly(rotateTokenRoute),
    }), 'external-bridge: rotate token route');
    ctx.effect(() => ctx.connection.fetch.register({
      path: `${API_PREFIX}/sessions/authorize`, methods: ['POST'], requestBody: 'buffered', fetch: ownerOnly(authorizeSessionRoute),
    }), 'external-bridge: authorize route');
    ctx.effect(() => ctx.connection.fetch.register({
      path: `${API_PREFIX}/sessions/revoke-all`, methods: ['POST'], requestBody: 'buffered', fetch: ownerOnly(revokeAllRoute),
    }), 'external-bridge: revoke-all route');
  }

  ctx.on('approval/request', (request, next) => core.handleApprovalRequest(request, next), { prepend: true });
  ctx.on('user-questions/request', (request, next) => core.handleQuestionRequest(request, next), { prepend: true });
  ctx.on('session/event', (session, event) => {
    try {
      if (event.type === 'team/member') {
        core.onTeamRosterChanged(session.id); push.revalidateTeam(session.id);
      } else { core.onSessionEvent(session, event); push.onEvent(session, event); }
    } catch { /* never disrupt session stream */ }
  });
  ctx.on('agent/created', ({ agent }) => { core.onAgentCreated(agent); push.baseline(agent.id, agent.session); });
  ctx.on('agent/inbox/discarded', ({ agent, message }) => core.dispatchDiscarded(agent, message));
  ctx.on('agent/disposed', ({ agent }) => { core.onAgentDisposed(agent); push.detached(agent); });
  ctx.on('domain/changed', change => {
    if (change.domain === 'workspace' && change.table === '' && change.operation === 'put') {
      const ids = change.value?.archivedSessionIds;
      if (Array.isArray(ids)) {
        for (const id of ids) titleCache.delete(id);
        core.onArchived(ids);
        clearArchivedBindings(ids);
      }
      push.archived(ids);
    }
  });

  function clearArchivedBindings(ids) {
    void store.clearArchivedBindings(ids).catch(() => ctx.logger?.warn?.('external-bridge: failed to clear archived bindings'));
  }
  const archived = ctx.workspaceRegistry?.archivedSessionIds;
  if (Array.isArray(archived) && archived.length) clearArchivedBindings(archived);
  void syncServer();

  ctx.effect(() => async () => {
    disposed = true;
    titleCache.clear();
    titleLifetime.abort();
    core.close();
    await push.stop();
    await syncServer();
  }, 'external-bridge: socket lifecycle');
}
