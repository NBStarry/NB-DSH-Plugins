import { bridgeError, isOrdinaryHeader, isOrdinaryLiveAgent, MESSAGE_SOURCE_KIND, validRequestId } from './core.js';
import { createPushQueue } from './push-queue.js';
import { deliverAgentapi, isRelaySurface, RELAY_SURFACES, validConversationId } from './push-transport.js';
import { assistantText, formatPush, peerTitle, safeText } from './push-content.js';

const EVENT_TYPES = ['turnEnd', 'approvalRequest', 'questionRequest'];
const LIVE_EVENTS = new Set(['turn/start', 'user/message', 'assistant/message', 'turn/end']);
const MAX_CALLERS = 8, MAX_RECENT_PEERS = 5;
const sameScope = (a, b) => a && b && a.sessionId === b.sessionId && a.memberId === b.memberId && a.teamId === b.teamId && a.target === b.target;

// A claim can route a pre-step failure, never a successful reply or an interaction.
const newTurn = number => ({ number, callers: new Map(), assistant: '',
  claimed: new Map(), claimedLocal: false, claimedDelegation: null });
const validCaller = source => source?.kind === MESSAGE_SOURCE_KIND && validConversationId(source.senderConversationId) &&
  (source.senderSurface === undefined || isRelaySurface(source.senderSurface));

export function createReversePush(ctx, store, core) {
  let queue, listening = false, edits = Promise.resolve();
  const holds = new Set(), sessions = new Map(), peers = new Map();
  const memberParents = new Map();
  let sweep;

  function retired(id, parent) {
    const archived = ctx.workspaceRegistry?.archivedSessionIds;
    return (Array.isArray(archived) && (archived.includes(id) || archived.includes(parent))) ||
      (!!parent && !store.isAuthorized(parent));
  }

  function sweepCursors() {
    if (!queue || !listening) return;
    if (sweep) return sweep;
    const current = queue;
    const ids = current.cursorIds(), removals = new Map();
    if (!ids.length) return;
    sweep = (async () => {
      const signal = AbortSignal.timeout(2000);
      let abort;
      const timeout = new Promise(resolve => {
        abort = () => resolve();
        signal.addEventListener('abort', abort, { once: true });
      });
      const catalogs = new Map();
      async function checkMember(id, parent) {
        if (retired(id, parent)) { removals.set(id, () => retired(id, parent)); return; }
        const lead = ctx.agents.get(parent);
        if (!isOrdinaryLiveAgent(lead, parent)) return;
        const service = ctx.get ? ctx.get('subagents') : ctx.subagents;
        if (!service || service.rootOf(lead) !== lead) return;
        if (!catalogs.has(lead)) {
          catalogs.set(lead, Promise.resolve().then(() => service.listDescendants(parent, signal)).catch(() => null));
        }
        const rows = await catalogs.get(lead);
        // Diagnostics also carry the child ID. Unreadable is not retired.
        if (!signal.aborted && Array.isArray(rows) && !rows.some(r => r.id === id)) {
          removals.set(id, () => ctx.agents.get(parent) === lead && memberParents.get(id) === parent);
        }
      }
      let next = 0;
      const inspect = async () => {
        while (next < ids.length && !signal.aborted && current === queue) {
          const id = ids[next++];
          try {
            const live = ctx.agents.get(id);
            const known = memberParents.get(id);
            if (known || retired(id)) { await checkMember(id, known); continue; }
            if (store.isAuthorized(id)) continue;
            const persistence = ctx.get?.('sessionPersistence');
            if (!live && !persistence?.stat) continue;
            const snapshot = live ? { header: live.session?.header } : await persistence.stat(id, { signal });
            if (signal.aborted || current !== queue || (!live && ctx.agents.get(id))) continue;
            if (!snapshot) { removals.set(id, () => !ctx.agents.get(id) && !store.isAuthorized(id)); continue; }
            const header = snapshot.header;
            if (header?.id !== id) continue;
            if (isOrdinaryHeader(header, id)) removals.set(id, () => !store.isAuthorized(id));
            else if (header.origin === 'subagent' && typeof header.parentSession === 'string' && header.parentSession &&
              header.parentSession !== id && (header.delegationDepth === undefined || header.delegationDepth === 1)) {
              const parent = header.parentSession;
              if (current.hasCursor(id) && !memberParents.has(id)) memberParents.set(id, parent);
              await checkMember(id, parent);
            }
          } catch { /* An unavailable or unverifiable header does not retire a cursor. */ }
        }
      };
      try { await Promise.race([Promise.all(Array.from({ length: 4 }, inspect)), timeout]); }
      finally { signal.removeEventListener('abort', abort); }
      if (current !== queue) return;
      const confirmed = [...removals].filter(([id, verify]) => current.hasCursor(id) && verify()).map(([id]) => id);
      for (const id of confirmed) { memberParents.delete(id); sessions.delete(id); }
      current.forgetMany(confirmed);
      for (const id of store.authorizedSessionIds()) baseline(id);
      await current.flushCursors();
    })().catch(() => { /* Unverifiable cursors are retained. */ }).finally(() => { sweep = undefined; });
    return sweep;
  }

  function permitted(e, config = store.getPushConfig(), committed = false) {
    if (!listening || !store.isEnabled() || !config.enabled || !config.events[e.type] || core.isArchived(e.sessionId)) return null;
    const auth = store.getAuthorization(e.sessionId);
    if (!auth || auth.push.mode === 'off' || (e.type !== 'turnEnd' && !auth.allowApproval)) return null;
    if (!committed) for (const held of holds) if (held(e)) return null;
    if (e.memberId) return core.checkTeamScope(e, { allowColdRoster: e.type === 'turnEnd' }) ? auth : null;
    const live = ctx.agents.get(e.sessionId);
    return live && !isOrdinaryLiveAgent(live, e.sessionId) ? null : auth;
  }

  function route(e, committed = false) {
    const config = store.getPushConfig(), auth = permitted(e, config, committed);
    if (!auth || (e.memberId && !e.peer) || (e.type !== 'turnEnd' && !core.isPending(e))) return null;
    if (e.peer?.surface && config.mode !== 'sidecar') return null;
    const conversationId = e.peer?.conversationId ?? (auth.push.conversationId || config.defaultConversationId);
    return conversationId ? { conversationId, mode: config.mode, agentapiPath: config.agentapiPath, surface: e.peer?.surface } : null;
  }

  async function prepare(e, signal) {
    // A turn can settle and its agent can go cold while waiting. Never wake it.
    const logId = e.memberId ?? e.sessionId;
    const title = await core.readTitleSafe(e.sessionId, signal);
    if (e.memberId && !ctx.agents.get(logId)) {
      const binding = await core.resolveTeam(e.sessionId, e.target, signal);
      if (!sameScope(binding.scope, e)) throw bridgeError('ABORTED', 'Ineligible member');
    } else if (!ctx.agents.get(logId)) {
      const observation = await ctx.sessionQuery.observeSession(logId, { signal, projectionMode: 'none' });
      try {
        if (!isOrdinaryHeader(observation.header, logId)) throw bridgeError('ABORTED', 'Ineligible session');
      } finally { observation[Symbol.dispose]?.(); }
    }
    return formatPush(e, title);
  }

  function attach(session, scope, seq) {
    if (!Number.isSafeInteger(seq) || seq < 0) return;
    // Do not read or reconstruct history. An already-open turn has unknown ownership.
    const state = { session, scope, seq: seq - 1, turn: null };
    queue?.baseline(session.id, seq - 1);
    if (seq > 0 && !queue?.hasFloor(session.id)) return;
    sessions.set(session.id, state);
    if (scope.memberId && queue?.hasFloor(scope.memberId)) memberParents.set(scope.memberId, scope.sessionId);
    return state;
  }
  function baseline(id, session = ctx.agents.get(id)?.session) {
    if (!listening || !session || sessions.get(id)?.session === session) return;
    if (store.isAuthorized(id) && isOrdinaryHeader(session.header, id) && !core.isArchived(id)) {
      attach(session, { sessionId: id }, session.seq);
    }
  }

  function start() {
    queue ??= createPushQueue({ directory: store.directory, route, prepare, deliver: deliverAgentapi, isPending: core.isPending, onOutcome: core.dispatchSettled });
    listening = true;
    for (const id of store.authorizedSessionIds()) baseline(id);
    return sweepCursors();
  }

  function addCaller(scope, turn, source, lastAt) {
    if (!validCaller(source)) return;
    const { senderConversationId: conversationId, senderSurface: surface, senderTitle, requestId } = source;
    const old = turn.callers.get(conversationId);
    if (surface && old?.surface && old.surface !== surface) return;
    const peer = { conversationId, surface: surface ?? old?.surface, title: peerTitle(senderTitle) ?? old?.title, lastAt };
    if (!scope.memberId) {
      const id = scope.sessionId;
      peers.set(id, [peer, ...(peers.get(id) ?? []).filter(p => p.conversationId !== conversationId)].slice(0, MAX_RECENT_PEERS));
    }
    if (old || turn.callers.size < MAX_CALLERS) {
      turn.callers.set(conversationId, { ...peer, requestId: validRequestId(requestId) ? requestId : old?.requestId });
    }
  }

  function notices(event, turn) {
    if (turn?.suppressFallback && !turn.callers.size) return [];
    if (turn?.inherited) {
      // A revoked delegation must not revive on re-enable or fall back to a static peer.
      const peer = core.delegationPeer?.(event.sessionId);
      const caller = peer && turn.callers.get(peer.conversationId);
      if (!caller || caller.surface !== peer.surface) return [];
    }
    return turn?.callers.size ? Array.from(turn.callers.values(), ({ conversationId, surface, requestId }) =>
      ({ ...event, peer: { conversationId, surface }, requestId })) : [event];
  }
  function offer(event, turn, claimedIds) {
    const recipients = notices(event, turn);
    core.dispatchTurnEnd?.(event, recipients, claimedIds);
    for (const notice of recipients) {
      if (!queue?.enqueue(notice)) core.dispatchSettled?.(notice, 'dropped', 'DELIVERY_UNAVAILABLE');
    }
    // Even a dropped turn can reserve a recipient cursor, including seq 0 start with no floor.
    if (event.type === 'turnEnd' && event.memberId && queue?.hasCursor(event.memberId)) {
      memberParents.set(event.memberId, event.sessionId);
    }
  }

  const delegated = (id, source) => source?.kind === 'subagent-settled' ||
    (source?.kind === 'agent-message' && core.isDescendantOf?.(id, source.senderSessionId));

  function inherit(id, turn, source) {
    if (source.kind === 'subagent-settled') turn.suppressFallback = true;
    const caller = core.claimDelegationTurn?.(id, turn.number, source.senderSessionId);
    turn.inherited = validCaller(caller);
    return caller;
  }

  function onClaimed(agent, message, number) {
    if (!listening || !message || (message.role !== undefined && message.role !== 'user') ||
        !Number.isSafeInteger(number) || number < 0 || !agent?.session ||
        ctx.agents.get(agent.id) !== agent || agent.session.id !== agent.id) return;
    const { id, session } = agent;
    const member = session.header?.origin === 'subagent';
    const scope = member ? core.teamScope(agent) : { sessionId: id };
    if (!scope || (member ? scope.memberId !== id : !isOrdinaryLiveAgent(agent, id)) ||
        !store.isAuthorized(scope.sessionId) || core.isArchived(scope.sessionId)) return;
    const source = member ? core.peekTeamOrigin(scope, message) : message.source;
    const local = !member && source?.kind === 'user';
    const continuation = !member && delegated(id, source);
    if (!local && !continuation && !(validCaller(source) && validRequestId(message.id))) return;

    let state = sessions.get(id);
    if (state && (state.session !== session || !sameScope(state.scope, scope))) return;
    if (!state?.turn) {
      // We missed turn/start: only an explicit bridge caller can receive this turn.
      if (local || continuation || (!member && !state)) return;
      const boundary = ctx.agents.turnBoundaryOf?.(session);
      if (!Number.isSafeInteger(boundary?.openTurnStartSeq) || boundary.openTurnStartSeq < 0 ||
          boundary.openTurnStartSeq >= session.seq || boundary.lastTurn !== number) return;
      if (!state) state = attach(session, scope, session.seq);
      if (!state) return;
      state.turn = newTurn(number);
      state.turn.suppressFallback = true;
    }
    const turn = state.turn;
    if (turn.number !== number) return;
    if (local) turn.claimedLocal = true;
    else if (continuation) {
      turn.claimedDelegation ??= { kind: source.kind, senderSessionId: source.senderSessionId, time: Date.now() };
    } else if (turn.claimed.has(message.id) || turn.claimed.size < MAX_CALLERS * 2) {
      turn.claimed.set(message.id, { source, time: Date.now() });
    }
  }

  function onEvent(session, event) {
    if (!listening || !LIVE_EVENTS.has(event?.type)) return;
    const id = session.id, live = ctx.agents.get(id), { seq, data, type } = event;
    if (!Number.isSafeInteger(seq) || seq < (session.firstLiveSeq ?? 0)) return;
    let state = sessions.get(id);
    const scope = session.header?.origin === 'subagent' && live?.session === session && core.teamScope(live);
    if (scope) {
      if (state?.session !== session || !sameScope(state.scope, scope)) {
        if (seq !== session.seq - 1) return;
        if (type === 'turn/start') state = attach(session, scope, seq);
        else if (type === 'user/message' && event.surfaceOp === 'append') {
          // A steer can enter a turn that was already open when the Lead granted
          // access. Bind only its new committed dispatch, never prior callers.
          const boundary = ctx.agents.turnBoundaryOf?.(session);
          if (!Number.isSafeInteger(boundary?.openTurnStartSeq) || boundary.openTurnStartSeq >= seq || !Number.isSafeInteger(boundary.lastTurn)) return;
          state = attach(session, scope, seq);
          if (!state) return;
          state.turn = newTurn(boundary.lastTurn);
        } else return;
      }
    } else if (state?.session !== session || state.scope.memberId || !store.isAuthorized(id) || !isOrdinaryHeader(session.header, id) || core.isArchived(id) ||
        (live && (!isOrdinaryLiveAgent(live, id) || live.session !== session))) return;
    if (!state || seq <= state.seq) return;
    state.seq = seq;
    if (type === 'turn/start') {
      state.turn = Number.isSafeInteger(data?.turn) && data.turn >= 0 ? newTurn(data.turn) : null;
      return;
    }
    if (!state.turn && !scope && type === 'user/message' && event.surfaceOp === 'append' && seq === session.seq - 1 && data?.source?.kind === MESSAGE_SOURCE_KIND) {
      const boundary = ctx.agents.turnBoundaryOf?.(session);
      if (Number.isSafeInteger(boundary?.openTurnStartSeq) && boundary.openTurnStartSeq < seq && Number.isSafeInteger(boundary.lastTurn)) {
        state.turn = newTurn(boundary.lastTurn);
      }
    }
    const turn = state.turn;
    if (!turn) return;
    if (type === 'user/message') {
      if (event.surfaceOp === 'append') {
        turn.claimed.delete(data?.id);
        let source = scope ? core.takeTeamOrigin(scope, data) : data?.source;
        if (scope && !source) return;
        core.dispatchAdmitted?.(session, event, turn.number, scope || null, source);
        if (!scope && (source?.kind === MESSAGE_SOURCE_KIND || source?.kind === 'user')) {
          turn.claimedDelegation = null;
          const disarmed = core.clearDelegation?.(id);
          if (source.kind === 'user' && (disarmed || turn.inherited)) turn.suppressFallback = true;
          // A fresh steer can supersede a settlement in the same turn, but not other direct callers.
          if (turn.inherited) {
            turn.callers.clear(); turn.assistant = ''; turn.inherited = false;
          }
        } else if (!scope && delegated(id, source)) {
          turn.claimedDelegation = null;
          if (!turn.callers.size) source = inherit(id, turn, source);
        }
        addCaller(state.scope, turn, source, Number.isFinite(event.time) ? event.time : Date.now());
      }
      return;
    }
    if (data?.turn !== turn.number) return;
    if (type === 'assistant/message') {
      // Only the last assistant message in this turn, even if it has no public text.
      turn.assistant = notices({ ...state.scope, type: 'turnEnd' }, turn).some(notice => route(notice))
        ? assistantText(data.message?.content ?? data.content) : '';
      return;
    }
    state.turn = null;
    const reason = safeText(data.reason?.kind ?? 'completed', 64);
    let claimedIds;
    if (['error', 'blocked', 'aborted'].includes(reason)) {
      if (turn.claimed.size) {
        claimedIds = new Set(turn.claimed.keys());
        for (const { source, time } of turn.claimed.values()) addCaller(state.scope, turn, source, time);
      }
      const continuation = turn.claimedDelegation;
      if (!scope && !turn.callers.size && !turn.claimedLocal && continuation) {
        addCaller(state.scope, turn, inherit(id, turn, continuation), continuation.time);
      }
    }
    offer({ ...state.scope, type: 'turnEnd', seq, turn: turn.number, assistant: turn.assistant, reason,
      error: safeText(data.reason?.error?.message ?? data.reason?.reason?.reason ?? data.reason?.reason?.kind, 400) }, turn, claimedIds);
  }

  function pending(e) {
    const state = sessions.get(e.memberId ?? e.sessionId), turn = state?.turn;
    if (e.memberId) {
      const child = ctx.agents.get(e.memberId);
      if (!child || (e.type !== 'approvalRequest' && e.type !== 'questionRequest')) return;
      if (turn?.callers.size) {
        if (child.session === state.session && sameScope(state.scope, e)) offer(e, turn);
      } else if (sameScope(core.teamScope(child), e)) {
        const peer = core.delegationPeer?.(e.sessionId, e.memberId);
        if (peer) offer({ ...e, peer });
      }
      return;
    }
    // If we attached mid-turn, don't send to a fallback on the assumption that
    // the already-committed origin was local. Genuine idle requests can fall back.
    if (turn || ctx.agents.get(e.sessionId)?.status === 'idle') offer(e, turn);
  }

  async function change(affects, work, resetBackoff = false) {
    // Close the affected gate before any asynchronous policy inspection or write.
    holds.add(affects);
    const held = [];
    queue?.cancel(affects, e => held.push(e));
    for (const { scope, turn } of sessions.values()) {
      if (turn?.assistant && notices({ ...scope, type: 'turnEnd' }, turn).every(affects)) turn.assistant = '';
    }
    const commit = edits.then(work);
    edits = commit.catch(() => {});
    let saved = false;
    try { const result = await commit; saved = true; return result; }
    finally {
      for (const id of store.authorizedSessionIds()) baseline(id);
      holds.delete(affects);
      if (saved) core.dispatchPolicy?.(affects);
      for (const e of held) core.dispatchSettled?.(e, 'cancelled');
      queue?.reconcile({ resetBackoff: resetBackoff && saved });
    }
  }

  function clearTeam(id) {
    for (const [logId, { scope }] of sessions) {
      if (scope.memberId && (scope.sessionId === id || logId === id)) sessions.delete(logId);
    }
    queue?.cancel(e => e.memberId && (e.sessionId === id || e.memberId === id));
  }
  function forget(id) {
    clearTeam(id);
    sessions.delete(id); peers.delete(id);
    const owned = [...memberParents].filter(([child, parent]) => child === id || parent === id).map(([child]) => child);
    for (const child of owned) memberParents.delete(child);
    queue?.forgetMany([id, ...owned]);
    return sweepCursors() ?? queue?.flushCursors();
  }
  function archived(ids) {
    if (!Array.isArray(ids)) return;
    for (const id of ids) void forget(id);
    if (ids.length) queue?.cancel(e => ids.includes(e.sessionId));
    for (const id of store.authorizedSessionIds()) baseline(id);
  }
  function revalidateTeam(id) {
    for (const [logId, { scope }] of sessions) {
      if (scope.memberId && (!id || id === scope.sessionId) && !core.checkTeamScope(scope)) sessions.delete(logId);
    }
    queue?.cancel(e => e.memberId && (!id || e.sessionId === id) && !core.checkTeamScope(e, { allowColdRoster: e.type === 'turnEnd' }));
    void sweepCursors();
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

  function dispatchMeta(scopeOrId, peer) {
    const scope = typeof scopeOrId === 'string' ? { sessionId: scopeOrId } : scopeOrId;
    // Status reads the committed policy. Actual enqueue/watch/ACK still enforce live holds.
    const pushEnabled = !!route({ ...scope, peer, type: 'turnEnd' }, true);
    const relayOnline = pushEnabled && store.getPushConfig().mode === 'sidecar'
      ? queue?.status().relays.find(r => r.surface === (peer?.surface ?? 'app'))?.count ?? 0 : 0;
    return { pushEnabled, relayOnline };
  }

  function rpc(method, params, signal) {
    if (method === 'push_wait_state') {
      if (!params || typeof params !== 'object' || Array.isArray(params) || Object.keys(params).some(k => k !== 'surface') || !isRelaySurface(params.surface)) {
        throw bridgeError('INVALID_REQUEST', 'An exact relay surface is required');
      }
      return listening && store.isEnabled() && store.getPushConfig().enabled && store.getPushConfig().mode === 'sidecar'
        ? core.waitState(params.surface) : { conversations: [] };
    }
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
  return { start, onEvent, onClaimed, change, baseline, forget, archived, clearTeam, revalidateTeam, status, summary, describe, dispatchMeta, rpc, pending,
    settled: e => queue?.cancel(item => item.type === e.type && item.sessionId === e.sessionId && item.id === e.id),
    detached({ id, session }) {
      if (sessions.get(id)?.session === session) sessions.delete(id);
      queue?.cancel(e => e.memberId && e.sessionId === id && !core.checkTeamScope(e, { allowColdRoster: e.type === 'turnEnd' }));
    },
    async stop() { listening = false; sessions.clear(); peers.clear(); memberParents.clear(); const old = queue; queue = undefined; await old?.close(); await sweep; },
  };
}
