import { bridgeError, isOrdinaryHeader, isOrdinaryLiveAgent, MESSAGE_SOURCE_KIND, validRequestId } from './core.js';
import { createPushQueue } from './push-queue.js';
import { deliverAgentapi, isRelaySurface, RELAY_SURFACES, validConversationId } from './push-transport.js';
import { assistantText, formatPush, peerTitle, safeText } from './push-content.js';

const EVENT_TYPES = ['turnEnd', 'approvalRequest', 'questionRequest'];
const LIVE_EVENTS = new Set(['turn/start', 'user/message', 'assistant/message', 'turn/end']);
const MAX_CALLERS = 8, MAX_RECENT_PEERS = 5;

// Only a committed user message can add a return address. Inbox entries and RPC
// acceptances do not belong to a turn until the driver admits them to history.
export function createReversePush(ctx, store, core) {
  let queue, listening = false, edits = Promise.resolve();
  const holds = new Set(), sessions = new Map(), peers = new Map();

  function permitted(e, config = store.getPushConfig()) {
    if (!listening || !store.isEnabled() || !config.enabled || !config.events[e.type] || core.isArchived(e.sessionId)) return null;
    const auth = store.getAuthorization(e.sessionId);
    if (!auth || auth.push.mode === 'off' || (e.type !== 'turnEnd' && !auth.allowApproval)) return null;
    for (const held of holds) if (held(e)) return null;
    const live = ctx.agents.get(e.sessionId);
    return live && !isOrdinaryLiveAgent(live, e.sessionId) ? null : auth;
  }

  function route(e) {
    const config = store.getPushConfig(), auth = permitted(e, config);
    if (!auth || (e.type !== 'turnEnd' && !core.isPending(e))) return null;
    if (e.peer?.surface && config.mode !== 'sidecar') return null;
    const conversationId = e.peer?.conversationId ?? (auth.push.conversationId || config.defaultConversationId);
    return conversationId ? { conversationId, mode: config.mode, agentapiPath: config.agentapiPath, surface: e.peer?.surface } : null;
  }

  async function prepare(e, signal) {
    // A turn can settle and its agent can go cold while waiting. Never wake it.
    if (!ctx.agents.get(e.sessionId)) {
      const observation = await ctx.sessionQuery.observeSession(e.sessionId, { signal, projectionMode: 'none' });
      try { if (!isOrdinaryHeader(observation.header, e.sessionId)) throw bridgeError('ABORTED', 'Ineligible session'); }
      finally { observation[Symbol.dispose]?.(); }
    }
    return formatPush(e, await core.readTitleSafe(e.sessionId, signal));
  }

  function baseline(id, session = ctx.agents.get(id)?.session) {
    if (!listening || !store.isAuthorized(id) || !isOrdinaryHeader(session?.header, id) || core.isArchived(id) || sessions.get(id)?.session === session) return;
    const seq = session.seq;
    if (!Number.isSafeInteger(seq) || seq < 0) return;
    // Do not read or reconstruct history. An already-open turn has unknown ownership.
    sessions.set(id, { session, seq: seq - 1, turn: null });
    queue?.baseline(id, seq - 1);
  }

  function start() {
    queue ??= createPushQueue({ directory: store.directory, route, prepare, deliver: deliverAgentapi, isPending: core.isPending });
    listening = true;
    for (const id of store.authorizedSessionIds()) baseline(id);
  }

  function addCaller(id, turn, source, lastAt) {
    const { kind, senderConversationId: conversationId, senderSurface: surface, senderTitle, requestId } = source ?? {};
    if (kind !== MESSAGE_SOURCE_KIND || !validConversationId(conversationId) || (surface !== undefined && !isRelaySurface(surface))) return;
    const old = turn.callers.get(conversationId);
    if (surface && old?.surface && old.surface !== surface) return;
    const peer = { conversationId, surface: surface ?? old?.surface, title: peerTitle(senderTitle) ?? old?.title, lastAt };
    peers.set(id, [peer, ...(peers.get(id) ?? []).filter(p => p.conversationId !== conversationId)].slice(0, MAX_RECENT_PEERS));
    if (old || turn.callers.size < MAX_CALLERS) {
      turn.callers.set(conversationId, { ...peer, requestId: validRequestId(requestId) ? requestId : old?.requestId });
    }
  }

  function notices(event, turn) {
    return turn?.callers.size ? Array.from(turn.callers.values(), ({ conversationId, surface, requestId }) =>
      ({ ...event, peer: { conversationId, surface }, requestId })) : [event];
  }
  function offer(event, turn) {
    for (const notice of notices(event, turn)) queue?.enqueue(notice);
  }

  function onEvent(session, event) {
    if (!listening || !LIVE_EVENTS.has(event?.type)) return;
    const id = session.id, state = sessions.get(id), live = ctx.agents.get(id);
    if (state?.session !== session || !store.isAuthorized(id) || !isOrdinaryHeader(session.header, id) || core.isArchived(id) ||
        (live && (!isOrdinaryLiveAgent(live, id) || live.session !== session))) return;
    const { seq, data, type } = event;
    if (!Number.isSafeInteger(seq) || seq < (session.firstLiveSeq ?? 0) || seq <= state.seq) return;
    state.seq = seq;
    if (type === 'turn/start') {
      state.turn = Number.isSafeInteger(data?.turn) && data.turn >= 0 ? { number: data.turn, callers: new Map(), assistant: '' } : null;
      return;
    }
    const turn = state.turn;
    if (!turn) return;
    if (type === 'user/message') {
      if (event.surfaceOp === 'append') addCaller(id, turn, data?.source, Number.isFinite(event.time) ? event.time : Date.now());
      return;
    }
    if (data?.turn !== turn.number) return;
    if (type === 'assistant/message') {
      // Only the last assistant message in this turn, even if it has no public text.
      turn.assistant = notices({ sessionId: id, type: 'turnEnd' }, turn).some(route)
        ? assistantText(data.message?.content ?? data.content) : '';
      return;
    }
    state.turn = null;
    offer({ sessionId: id, type: 'turnEnd', seq, turn: turn.number, assistant: turn.assistant,
      reason: safeText(data.reason?.kind ?? 'completed', 64),
      error: safeText(data.reason?.error?.message ?? data.reason?.reason?.reason ?? data.reason?.reason?.kind, 400) }, turn);
  }

  function pending(e) {
    const turn = sessions.get(e.sessionId)?.turn;
    // If we attached mid-turn, don't send to a fallback on the assumption that
    // the already-committed origin was local. Genuine idle requests can fall back.
    if (turn || ctx.agents.get(e.sessionId)?.status === 'idle') offer(e, turn);
  }

  async function change(affects, work, resetBackoff = false) {
    // Close the affected gate before any asynchronous policy inspection or write.
    holds.add(affects);
    queue?.cancel(affects);
    for (const [sessionId, { turn }] of sessions) {
      if (turn?.assistant && notices({ sessionId, type: 'turnEnd' }, turn).every(affects)) turn.assistant = '';
    }
    const commit = edits.then(work);
    edits = commit.catch(() => {});
    let saved = false;
    try { const result = await commit; saved = true; return result; }
    finally {
      for (const id of store.authorizedSessionIds()) baseline(id);
      holds.delete(affects);
      queue?.reconcile({ resetBackoff: resetBackoff && saved });
    }
  }

  function forget(id) {
    sessions.delete(id); peers.delete(id); queue?.forget(id);
  }
  function archived(ids) {
    if (!Array.isArray(ids)) return;
    for (const id of ids) { sessions.delete(id); peers.delete(id); }
    if (ids.length) queue?.cancel(e => ids.includes(e.sessionId));
    for (const id of store.authorizedSessionIds()) baseline(id);
  }

  const emptyRelays = () => RELAY_SURFACES.map(surface => ({ surface, count: 0 }));
  function status() {
    const state = queue?.status() ?? { queueLength: 0, backoffUntil: null, lastSuccessAt: null, lastError: null, paused: false, pausedChannels: [], recent: [], relays: [] };
    const { enabled, mode } = store.getPushConfig();
    if (!enabled || mode !== 'sidecar' || !state.relays.length) state.relays = emptyRelays();
    state.recent = state.recent.filter(e => store.isAuthorized(e.sessionId) && !core.isArchived(e.sessionId));
    return state;
  }
  function summary() {
    const { enabled, mode } = store.getPushConfig();
    return { enabled, mode, relays: status().relays };
  }
  function describe(sessionId) {
    const live = ctx.agents.get(sessionId);
    const allowed = store.isAuthorized(sessionId) && !core.isArchived(sessionId) && (!live || isOrdinaryLiveAgent(live, sessionId));
    return { pushEnabled: allowed && EVENT_TYPES.some(type => !!permitted({ sessionId, type })), recentPeers: allowed ? peers.get(sessionId) ?? [] : [] };
  }

  function rpc(method, params, signal) {
    if (!listening || !store.isEnabled() || !store.getPushConfig().enabled || store.getPushConfig().mode !== 'sidecar') {
      throw bridgeError('PUSH_DISABLED', 'Sidecar channel is not enabled', 503);
    }
    if (!params || typeof params !== 'object' || Array.isArray(params)) throw bridgeError('INVALID_REQUEST', 'Invalid relay parameters');
    const { surface = 'app', workerId, leaseId, code } = params;
    const allowed = method === 'push_pull' ? ['surface', 'workerId'] : method === 'push_watch' ? ['leaseId', 'workerId'] : ['leaseId', 'workerId', 'code'];
    if (Object.keys(params).some(key => !allowed.includes(key)) || !isRelaySurface(surface) ||
        (workerId !== undefined && (typeof workerId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(workerId)))) {
      throw bridgeError('INVALID_REQUEST', 'Invalid relay parameters');
    }
    if (method === 'push_pull') return queue.pull(signal, surface, workerId);
    if (typeof leaseId !== 'string' || !leaseId || leaseId.length > 128) throw bridgeError('INVALID_REQUEST', 'Invalid lease ID');
    if (method === 'push_watch') return queue.watch(leaseId, signal, workerId);
    return queue.ack({ leaseId, code, workerId });
  }
  return { start, onEvent, change, baseline, forget, archived, status, summary, describe, rpc, pending,
    settled: e => queue?.cancel(item => item.type === e.type && item.sessionId === e.sessionId && item.id === e.id),
    detached({ id, session }) { if (sessions.get(id)?.session === session) sessions.delete(id); },
    async stop() { listening = false; sessions.clear(); peers.clear(); const old = queue; queue = undefined; await old?.close(); },
  };
}
