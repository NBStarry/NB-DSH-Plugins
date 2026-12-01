import { bridgeError, isOrdinaryHeader, isOrdinaryLiveAgent } from './core.js';
import { createPushQueue } from './push-queue.js';
import { deliverAgentapi } from './push-transport.js';
import { assistantText, formatPush, safeText } from './push-content.js';

// A single Host owns the cursor, execution attempts and sidecar leases. Only local UI routes
// mutate the policy. No body, executable, destination or routing override comes from an RPC.
export function createReversePush(ctx, store, core) {
  let queue, listening = false, edits = Promise.resolve();
  const holds = new Set(), latest = new Map(), floor = new Map();
  const turnFor = sessionId => ({ sessionId, type: 'turnEnd' });

  function destination(e, config = store.getPushConfig()) {
    if (!listening || !store.isEnabled() || !config.enabled || !config.events[e.type]) return null;
    const auth = store.getAuthorization(e.sessionId);
    if (!auth || auth.push.mode === 'off' || (e.type !== 'turnEnd' && !auth.allowApproval)) return null;
    const conversationId = auth.push.conversationId || config.defaultConversationId;
    return conversationId ? { conversationId, mode: config.mode, agentapiPath: config.agentapiPath } : null;
  }

  function route(e) {
    const target = destination(e);
    if (!target || core.isArchived(e.sessionId)) return null;
    for (const held of holds) if (held(e)) return null;
    const live = ctx.agents.get(e.sessionId);
    if (live && !isOrdinaryLiveAgent(live, e.sessionId)) return null;
    return e.type === 'turnEnd' || core.isPending(e) ? target : null;
  }

  async function prepare(e, signal) {
    // A turn can settle and its agent can go cold while waiting in the queue. Never wake it.
    if (!ctx.agents.get(e.sessionId)) {
      const observation = await ctx.sessionQuery.observeSession(e.sessionId, { signal, projectionMode: 'none' });
      try { if (!isOrdinaryHeader(observation.header, e.sessionId)) throw bridgeError('ABORTED', 'Ineligible session'); }
      finally { observation[Symbol.dispose]?.(); }
    }
    return formatPush(e, await core.readTitleSafe(e.sessionId, signal));
  }

  function baseline(sessionId, session = ctx.agents.get(sessionId)?.session) {
    latest.delete(sessionId);
    floor.delete(sessionId);
    if (!destination(turnFor(sessionId)) || !session || !isOrdinaryHeader(session.header, sessionId) || core.isArchived(sessionId)) return;
    // Session.seq is the next append offset. Do not read bodies or re-emit the existing tail.
    const seq = session.seq;
    if (Number.isSafeInteger(seq) && seq >= 0) {
      floor.set(sessionId, seq - 1);
      queue?.baseline(sessionId, seq - 1);
    }
  }

  function start() {
    if (!queue) queue = createPushQueue({ directory: store.directory, route, prepare, deliver: deliverAgentapi, isPending: core.isPending });
    listening = true;
    for (const id of store.authorizedSessionIds()) baseline(id);
  }

  function onEvent(session, event) {
    if (!queue || (event?.type !== 'turn/end' && event?.type !== 'assistant/message')) return;
    const id = session.id, e = turnFor(id);
    if (!route(e) || !isOrdinaryHeader(session.header, id)) return;
    // Disposal can remove the live Agent just before its committed terminal event is observed.
    if (!ctx.agents.get(id) && !floor.has(id)) return;
    const { seq, data } = event;
    if (!Number.isSafeInteger(seq) || !Number.isSafeInteger(data?.turn) || seq < (session.firstLiveSeq ?? 0) || seq <= (floor.get(id) ?? -1)) return;
    floor.set(id, seq);
    if (event.type === 'assistant/message') {
      // Do not substitute a prior step's prose if the final assistant message has no public text.
      latest.set(id, { turn: data.turn, text: assistantText(data.message?.content ?? data.content) });
      return;
    }
    const msg = latest.get(id);
    latest.delete(id);
    queue.enqueue({ ...e, seq, turn: data.turn, assistant: msg?.turn === data.turn ? msg.text : '',
      reason: safeText(data.reason?.kind ?? 'completed', 64),
      error: safeText(data.reason?.error?.message ?? data.reason?.reason?.reason ?? data.reason?.reason?.kind, 400) });
  }

  // Close the window *before* the first await of a policy edit. Holds are composable when
  // two owner requests overlap. No work queued under one target is redirected to another.
  async function change(affects, work, resetBackoff = false) {
    holds.add(affects);
    queue?.cancel(affects);
    for (const id of latest.keys()) if (affects(turnFor(id))) latest.delete(id);
    // Preserve click order even if an earlier grant is still inspecting a cold session.
    const commit = edits.then(work);
    edits = commit.catch(() => {});
    let saved = false;
    try { const result = await commit; saved = true; return result; }
    finally {
      for (const id of store.authorizedSessionIds()) if (affects(turnFor(id))) baseline(id);
      holds.delete(affects);
      queue?.reconcile({ resetBackoff: resetBackoff && saved });
    }
  }

  function forget(id) {
    latest.delete(id); floor.delete(id); queue?.forget(id);
  }
  function archived(ids) {
    if (!Array.isArray(ids)) return;
    for (const id of ids) { latest.delete(id); floor.delete(id); }
    queue?.cancel(e => ids.includes(e.sessionId));
  }
  function status() {
    const state = queue?.status() ?? { queueLength: 0, backoffUntil: null, lastSuccessAt: null, lastError: null, paused: false, recent: [] };
    state.recent = state.recent.filter(e => store.isAuthorized(e.sessionId) && !core.isArchived(e.sessionId));
    return state;
  }
  function rpc(method, params, signal) {
    if (!listening || !store.isEnabled() || !store.getPushConfig().enabled || store.getPushConfig().mode !== 'sidecar') {
      throw bridgeError('PUSH_DISABLED', 'Sidecar channel is not enabled', 503);
    }
    if (method === 'push_pull') return queue.pull(signal);
    if (typeof params?.leaseId !== 'string' || params.leaseId.length > 128) throw bridgeError('INVALID_REQUEST', 'Invalid lease ID');
    if (method === 'push_watch') return queue.watch(params.leaseId, signal);
    return queue.ack(params);
  }
  return { start, onEvent, change, baseline, forget, archived, status, rpc,
    configured: id => !queue?.status().paused && ['turnEnd', 'approvalRequest', 'questionRequest'].some(type => destination({ sessionId: id, type })),
    pending: e => queue?.enqueue(e), settled: e => queue?.cancel(item => item.type === e.type && item.sessionId === e.sessionId && item.id === e.id),
    async stop() { listening = false; latest.clear(); floor.clear(); const old = queue; queue = undefined; await old?.close(); },
  };
}
