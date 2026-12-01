/**
 * Pure Host bridge controller for @local/dsh-external-bridge.
 *
 * Security & control invariants:
 *   1. Explicit per-session authorization only: unauthorized sessions are
 *      invisible and unreachable.
 *   2. Never creates new sessions: only operates on already-existing authorized
 *      ordinary sessions (may wake a persisted authorized session via
 *      sessionController.resolveAgent).
 *   3. Default delivery mode is `steer` (`agent.steer`); `followup` is also
 *      supported explicitly.
 *   4. Can cancel runaway turns (`agent.cancel`).
 *   5. Can decide pending approvals (`approval/request`) and interactive
 *      questions (`user-questions/request`) on authorized sessions when
 *      `allowApproval` is enabled, racing cleanly with the Desktop UI.
 */
import { randomUUID } from 'node:crypto';
import { peerTitle, pendingEvent, safeText } from './push-content.js';
import { isRelaySurface, validConversationId } from './push-transport.js';

export const MESSAGE_SOURCE_KIND = 'plugin:@local/dsh-external-bridge';
const peerEnvelope = id => '[From Antigravity: ' + id + ']\n\n';
export const validRequestId = id => typeof id === 'string' && id.length > 0 && id.length <= 128 && !/[\u0000-\u001f\u007f]/u.test(id);
const MAX_MESSAGE_LENGTH = 32_000;
const RATE_LIMIT = 20;
const RATE_WINDOW_MS = 60_000;
const REQUEST_ID_TTL_MS = 10 * 60_000;
const MAX_REQUEST_IDS = 500;
const DEFAULT_WAIT_MS = 60_000;
const MAX_WAIT_MS = 300_000;

export function bridgeError(code, message, statusCode = 400) {
  const err = new Error(message);
  err.code = code;
  err.statusCode = statusCode;
  return err;
}

export function isOrdinaryHeader(header, id) {
  if (!header || header.id !== id) return false;
  if (header.origin === 'subagent' || header.parentSession != null) return false;
  const depth = header.delegationDepth;
  if (depth !== undefined && (!Number.isSafeInteger(depth) || depth !== 0)) return false;
  return true;
}

export function isOrdinaryLiveAgent(agent, id) {
  if (!agent || agent.id !== id || agent.session?.id !== id) return false;
  if (!isOrdinaryHeader(agent.session.header, id)) return false;
  const runtimeDepth = agent.options?.subagentDepth;
  if (runtimeDepth !== undefined && (!Number.isSafeInteger(runtimeDepth) || runtimeDepth !== 0)) return false;
  return true;
}

function replyAddress(value) {
  if (value === undefined) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value) || !validConversationId(value.conversationId) ||
      Object.keys(value).some(key => !['conversationId', 'title', 'surface'].includes(key)) ||
      (value.title !== undefined && (typeof value.title !== 'string' || value.title.length > 120)) ||
      (value.surface !== undefined && !isRelaySurface(value.surface))) {
    throw bridgeError('INVALID_REQUEST', 'replyTo must name an existing Antigravity conversation, with an optional title (max 120 chars) and surface app, cli or ide');
  }
  const title = peerTitle(value.title);
  return { conversationId: value.conversationId, title, surface: value.surface };
}

function truncateText(text, limit) {
  if (typeof text !== 'string') return '';
  return text.length > limit ? `${text.slice(0, limit)}…[truncated]` : text;
}

function extractBlocksText(blocks) {
  if (!Array.isArray(blocks)) return '';
  const parts = [];
  for (const block of blocks) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text);
    } else if (block.type === 'tool-call' && typeof block.name === 'string') {
      parts.push(`[tool-call: ${block.name}]`);
    }
  }
  return parts.join('\n').trim();
}

function summarizeEvents(events, { sinceSeq = -1, maxMessages = 10, maxChars = 16_000 } = {}) {
  const filtered = [];
  let latestSeq = -1;
  let lastTurnEnd = null;
  for (const event of events) {
    if (!event || typeof event !== 'object') continue;
    if (typeof event.seq === 'number' && event.seq > latestSeq) latestSeq = event.seq;
    if (typeof event.seq === 'number' && event.seq <= sinceSeq) continue;
    if (event.type === 'user/message') {
      const blocks = event.data?.content ?? event.data?.message?.content;
      const text = extractBlocksText(blocks);
      filtered.push({
        seq: event.seq,
        type: 'user',
        time: event.time ?? null,
        sourceKind: event.data?.source?.kind ?? 'user',
        text,
      });
    } else if (event.type === 'assistant/message') {
      const blocks = event.data?.message?.content ?? event.data?.content;
      const text = extractBlocksText(blocks);
      if (text) {
        filtered.push({
          seq: event.seq,
          type: 'assistant',
          time: event.time ?? null,
          turn: event.data?.turn ?? null,
          interrupted: event.data?.interrupted === true,
          text,
        });
      }
    } else if (event.type === 'turn/end') {
      lastTurnEnd = {
        seq: event.seq,
        turn: event.data?.turn ?? null,
        kind: event.data?.reason?.kind ?? 'completed',
        error: typeof event.data?.reason?.error?.message === 'string'
          ? truncateText(event.data.reason.error.message, 500)
          : undefined,
      };
    } else if (event.type === 'approval/asked') {
      filtered.push({
        seq: event.seq,
        type: 'approval_asked',
        time: event.time ?? null,
        toolName: event.data?.toolName ?? 'unknown',
        reason: truncateText(event.data?.displayReason ?? event.data?.reason ?? '', 400),
      });
    } else if (event.type === 'approval/decided') {
      filtered.push({
        seq: event.seq,
        type: 'approval_decided',
        time: event.time ?? null,
        outcome: event.data?.outcome ?? 'unknown',
      });
    }
  }

  const tail = filtered.slice(-Math.max(1, Math.min(50, maxMessages)));
  let remaining = Math.max(512, Math.min(64_000, maxChars));
  const bounded = [];
  for (let i = tail.length - 1; i >= 0; i -= 1) {
    const item = { ...tail[i] };
    if (typeof item.text === 'string') {
      if (remaining <= 0) break;
      if (item.text.length > remaining) {
        item.text = truncateText(item.text, remaining);
        remaining = 0;
      } else {
        remaining -= item.text.length;
      }
    }
    bounded.unshift(item);
  }
  return { latestSeq, messages: bounded, lastTurnEnd };
}

function createUserMessage({ source, content }) {
  return Object.freeze({
    id: randomUUID(),
    role: 'user',
    source: Object.freeze({ ...source }),
    content: Object.freeze(content.map((item) => Object.freeze({ ...item }))),
  });
}

function defaultValidateQuestionAnswers(questions, answers) {
  if (!Array.isArray(answers) || answers.length === 0) {
    throw bridgeError('INVALID_REQUEST', 'answers must be a non-empty array');
  }
  const byId = new Map(questions.map((q) => [q.id, q]));
  const seen = new Set();
  const normalized = [];
  for (const item of answers) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw bridgeError('INVALID_REQUEST', 'Each answer must be an object');
    }
    if (typeof item.id !== 'string' || !byId.has(item.id) || seen.has(item.id)) {
      throw bridgeError('INVALID_REQUEST', `Unknown or duplicate question id: ${String(item.id)}`);
    }
    seen.add(item.id);
    const question = byId.get(item.id);
    const selected = Array.isArray(item.selected)
      ? item.selected.filter((entry) => typeof entry === 'string')
      : [];
    if (Array.isArray(question.options) && question.options.length > 0) {
      const validLabels = new Set(question.options.map((opt) => opt.label));
      for (const label of selected) {
        if (!validLabels.has(label)) {
          throw bridgeError('INVALID_REQUEST', `Option ${JSON.stringify(label)} is not valid for question ${item.id}`);
        }
      }
      if (!question.multiSelect && selected.length > 1) {
        throw bridgeError('INVALID_REQUEST', `Question ${item.id} does not allow multiple selections`);
      }
    }
    const custom = typeof item.custom === 'string' && item.custom.trim() !== ''
      ? item.custom.slice(0, 4000)
      : undefined;
    normalized.push({
      id: item.id,
      selected,
      ...(custom !== undefined ? { custom } : {}),
    });
  }
  return normalized;
}

export function createBridgeCore(ctx, store, { now = Date.now, onPending, onSettled, pushSummary, describePush } = {}) {
  const rateLog = new Map();
  const seenRequests = new Map();
  const pendingApprovals = new Map(); // approvalId -> entry
  const pendingQuestions = new Map(); // questionRequestId -> entry
  const waiters = new Map(); // sessionId -> Set<waiter>
  let closed = false;

  function isArchived(sessionId) {
    const archived = ctx.workspaceRegistry?.archivedSessionIds;
    return !Array.isArray(archived) || archived.includes(sessionId);
  }

  function assertEnabled() {
    if (closed || !store.isEnabled()) {
      throw bridgeError('BRIDGE_DISABLED', 'External session bridge is disabled', 503);
    }
  }

  function assertAuthorized(sessionId) {
    assertEnabled();
    if (typeof sessionId !== 'string' || !sessionId || sessionId !== sessionId.trim() || sessionId.length > 256) {
      throw bridgeError('INVALID_REQUEST', 'An exact sessionId is required', 400);
    }
    if (!store.isAuthorized(sessionId)) {
      throw bridgeError('FORBIDDEN', 'Session is not explicitly authorized for external control', 403);
    }
    if (isArchived(sessionId)) {
      throw bridgeError('FORBIDDEN', 'Archived sessions cannot be controlled', 403);
    }
    return store.getAuthorization(sessionId);
  }

  function chargeRate(sessionId) {
    const t = now();
    for (const [key, times] of rateLog) {
      if (!times.length || times[times.length - 1] <= t - RATE_WINDOW_MS) rateLog.delete(key);
    }
    const times = (rateLog.get(sessionId) ?? []).filter((ts) => ts > t - RATE_WINDOW_MS);
    if (times.length >= RATE_LIMIT) {
      throw bridgeError('RATE_LIMITED', 'Per-session message rate limit exceeded', 429);
    }
    times.push(t);
    rateLog.set(sessionId, times);
  }

  function checkIdempotency(key, requestId) {
    if (requestId === undefined) return null;
    if (!validRequestId(requestId)) {
      throw bridgeError('INVALID_REQUEST', 'requestId must be a non-empty string (max 128 chars)', 400);
    }
    const t = now();
    for (const [k, entry] of seenRequests) {
      if (t - entry.at > REQUEST_ID_TTL_MS) seenRequests.delete(k);
    }
    return seenRequests.get(key)?.result ?? null;
  }

  function rememberIdempotency(key, requestId, result) {
    if (!requestId) return;
    seenRequests.set(key, { at: now(), result });
    while (seenRequests.size > MAX_REQUEST_IDS) {
      seenRequests.delete(seenRequests.keys().next().value);
    }
  }

  function isPending({ type, sessionId, id }) {
    const table = type === 'approvalRequest' ? pendingApprovals : pendingQuestions;
    return table.get(id)?.sessionId === sessionId;
  }

  function pendingChanged(type, entry) {
    try { onPending?.(pendingEvent(type, entry)); } catch { /* observers cannot decide requests */ }
  }

  function removePending(table, type, id) {
    const entry = table.get(id);
    if (!entry || !table.delete(id)) return;
    try { onSettled?.({ type, sessionId: entry.sessionId, id }); } catch { /* never affect the waterfall */ }
  }

  function publicApprovalsFor(sessionId) {
    const list = [];
    for (const entry of pendingApprovals.values()) {
      if (entry.sessionId === sessionId) {
        list.push({
          approvalId: entry.approvalId,
          sessionId: entry.sessionId,
          toolName: entry.toolName,
          callId: entry.callId ?? null,
          reason: entry.reason,
          createdAt: entry.createdAt,
        });
      }
    }
    return list;
  }

  function publicQuestionsFor(sessionId) {
    const list = [];
    for (const entry of pendingQuestions.values()) {
      if (entry.sessionId === sessionId) {
        list.push({
          questionRequestId: entry.questionRequestId,
          sessionId: entry.sessionId,
          questions: entry.questions,
          createdAt: entry.createdAt,
        });
      }
    }
    return list;
  }

  function notifyWaiters(sessionId, payload) {
    const set = waiters.get(sessionId);
    if (!set || set.size === 0) return;
    for (const waiter of [...set]) {
      waiter.notify(payload);
    }
  }

  function releaseWaitersForSession(sessionId, reason) {
    const set = waiters.get(sessionId);
    if (!set) return;
    for (const waiter of [...set]) {
      waiter.cancel(reason);
    }
  }

  function releasePendingForSession(sessionId) {
    for (const [id, entry] of pendingApprovals) {
      if (entry.sessionId === sessionId) {
        removePending(pendingApprovals, 'approvalRequest', id);
        entry.detachExternal();
      }
    }
    for (const [id, entry] of pendingQuestions) {
      if (entry.sessionId === sessionId) {
        removePending(pendingQuestions, 'questionRequest', id);
        entry.detachExternal();
      }
    }
  }

  async function inspectSessionEligibility(sessionId, signal) {
    if (typeof sessionId !== 'string' || !sessionId || sessionId !== sessionId.trim() || sessionId.length > 256) {
      throw bridgeError('INVALID_REQUEST', 'Invalid sessionId', 400);
    }
    if (isArchived(sessionId)) {
      throw bridgeError('FORBIDDEN', 'Archived sessions cannot be authorized', 403);
    }
    const live = ctx.agents?.get?.(sessionId);
    if (live) {
      if (!isOrdinaryLiveAgent(live, sessionId)) {
        throw bridgeError('FORBIDDEN', 'Only ordinary root sessions can be authorized', 403);
      }
      return { sessionId, live: true, header: live.session.header };
    }
    const records = await ctx.sessionQuery.listSessions(signal);
    const match = records.find((r) => r?.header?.id === sessionId);
    if (!match || !isOrdinaryHeader(match.header, sessionId)) {
      throw bridgeError('FORBIDDEN', 'Session not found or is not an ordinary session', 403);
    }
    return { sessionId, live: Boolean(match.live), header: match.header };
  }

  async function readTitleSafe(sessionId, signal) {
    if (typeof ctx.sessionQuery?.readTitle !== 'function') return null;
    try {
      const res = await ctx.sessionQuery.readTitle(sessionId, signal);
      return typeof res?.title === 'string' ? res.title.trim() || null : null;
    } catch {
      return null;
    }
  }

  function sessionStatusOf(sessionId, liveAgent) {
    if (publicApprovalsFor(sessionId).length > 0) return 'waiting_approval';
    if (publicQuestionsFor(sessionId).length > 0) return 'waiting_question';
    if (liveAgent) return liveAgent.status === 'running' ? 'running' : 'idle';
    return 'persisted';
  }

  async function listAuthorizedSessions(signal) {
    assertEnabled();
    const ids = store.authorizedSessionIds();
    const push = () => pushSummary?.() ?? { enabled: store.getPushConfig().enabled, mode: store.getPushConfig().mode, relays: [] };
    if (ids.length === 0) return { sessions: [], push: push() };
    const records = await ctx.sessionQuery.listSessions(signal);
    const byId = new Map();
    for (const record of records) {
      const id = record?.header?.id;
      if (typeof id !== 'string' || !id) continue;
      const prev = byId.get(id);
      if (!prev || (record.live && !prev.live)) byId.set(id, record);
    }
    const sessions = [];
    for (const sessionId of ids) {
      if (isArchived(sessionId)) continue;
      const auth = store.getAuthorization(sessionId);
      const liveAgent = ctx.agents?.get?.(sessionId);
      const record = byId.get(sessionId);
      if (liveAgent) {
        if (!isOrdinaryLiveAgent(liveAgent, sessionId)) continue;
      } else if (!record || !isOrdinaryHeader(record.header, sessionId)) {
        continue;
      }
      const title = await readTitleSafe(sessionId, signal);
      const header = liveAgent?.session?.header ?? record?.header;
      const events = typeof liveAgent?.session?.snapshotEvents === 'function'
        ? liveAgent.session.snapshotEvents()
        : null;
      const latestSeq = events && events.length > 0 ? (events[events.length - 1]?.seq ?? -1) : null;
      sessions.push({
        sessionId,
        title: title?.slice(0, 200) ?? null,
        cwd: header?.cwd ?? null,
        status: sessionStatusOf(sessionId, liveAgent),
        live: Boolean(liveAgent),
        latestSeq,
        allowApproval: auth?.allowApproval === true,
        authorizedAt: auth?.authorizedAt ?? null,
        pendingApprovals: publicApprovalsFor(sessionId),
        pendingQuestions: publicQuestionsFor(sessionId),
      });
    }
    assertEnabled();
    return { sessions: sessions.filter(row => store.isAuthorized(row.sessionId) && !isArchived(row.sessionId))
      .map(row => ({ ...row, ...(describePush?.(row.sessionId) ?? { pushEnabled: false, recentPeers: [] }) })), push: push() };
  }

  async function resolveAuthorizedAgent(sessionId, signal) {
    assertAuthorized(sessionId);
    const existing = ctx.agents?.get?.(sessionId);
    if (existing) {
      if (!isOrdinaryLiveAgent(existing, sessionId)) {
        throw bridgeError('FORBIDDEN', 'Target is not an ordinary session agent', 403);
      }
      return existing;
    }
    // Verify the session already exists in persistence before waking; never create a new session.
    const records = await ctx.sessionQuery.listSessions(signal);
    const record = records.find((r) => r?.header?.id === sessionId);
    if (!record || !isOrdinaryHeader(record.header, sessionId)) {
      throw bridgeError('NOT_FOUND', 'Authorized session no longer exists as an ordinary session', 404);
    }
    const resolved = await ctx.sessionController.resolveAgent(sessionId);
    if (resolved?.error) {
      const detail = typeof resolved.error === 'string' ? resolved.error : resolved.error.message;
      throw bridgeError('UNAVAILABLE', `Failed to wake authorized session: ${detail ?? 'unknown'}`, 502);
    }
    const target = resolved?.agent;
    if (!isOrdinaryLiveAgent(target, sessionId) || ctx.agents.get(sessionId) !== target) {
      throw bridgeError('FORBIDDEN', 'Resolved target is not an eligible live ordinary session agent', 403);
    }
    // Re-check authorization after async resolution.
    assertAuthorized(sessionId);
    return target;
  }

  async function sendMessage({ sessionId, text, mode = 'steer', requestId, replyTo, signal } = {}) {
    assertAuthorized(sessionId);
    if (typeof text !== 'string' || !text.trim() || text.length > MAX_MESSAGE_LENGTH) {
      throw bridgeError('INVALID_REQUEST', `text must be non-empty and at most ${MAX_MESSAGE_LENGTH} characters`, 400);
    }
    if (mode !== 'steer' && mode !== 'followup') {
      throw bridgeError('INVALID_REQUEST', 'mode must be "steer" or "followup"', 400);
    }
    const peer = replyAddress(replyTo);
    const key = JSON.stringify([sessionId, peer?.conversationId ?? null, requestId]);
    const duplicate = checkIdempotency(key, requestId);
    if (duplicate) return { ...duplicate, deduplicated: true };

    const target = await resolveAuthorizedAgent(sessionId, signal);
    signal?.throwIfAborted();
    assertAuthorized(sessionId);
    const concurrent = checkIdempotency(key, requestId);
    if (concurrent) return { ...concurrent, deduplicated: true };
    if (typeof target.steer !== 'function' || typeof target.followup !== 'function') {
      throw bridgeError('UNAVAILABLE', 'Target agent does not expose steer/followup', 502);
    }

    const beforeSeq = Number.isSafeInteger(target.session.seq) ? target.session.seq - 1 : target.session.snapshotEvents?.().at(-1)?.seq ?? -1;

    chargeRate(sessionId);
    const message = createUserMessage({
      source: {
        kind: MESSAGE_SOURCE_KIND,
        mode,
        ...(requestId ? { requestId } : {}),
        ...(peer ? { senderConversationId: peer.conversationId,
          ...(peer.title ? { senderTitle: peer.title } : {}), ...(peer.surface ? { senderSurface: peer.surface } : {}) } : {}),
      },
      content: [{ type: 'text', text: peer ? peerEnvelope(peer.conversationId) + text : text }],
    });
    const wasRunning = target.status === 'running';
    if (mode === 'steer') target.steer(message);
    else target.followup(message);

    const result = {
      accepted: true,
      sessionId,
      mode,
      wasRunning,
      messageId: message.id,
      beforeSeq,
      status: sessionStatusOf(sessionId, target),
      pendingApprovals: publicApprovalsFor(sessionId),
      pendingQuestions: publicQuestionsFor(sessionId),
    };
    rememberIdempotency(key, requestId, result);
    store.recordAudit({ action: `mcp.send.${mode}`, sessionId, ok: true, detail: `chars=${text.length}` });
    return result;
  }

  async function cancelTurn({ sessionId, clearQueue = true } = {}) {
    assertAuthorized(sessionId);
    if (typeof clearQueue !== 'boolean') {
      throw bridgeError('INVALID_REQUEST', 'clearQueue must be boolean', 400);
    }
    const target = ctx.agents?.get?.(sessionId);
    if (!target || !isOrdinaryLiveAgent(target, sessionId)) {
      store.recordAudit({ action: 'mcp.cancel', sessionId, ok: true, detail: 'not-live' });
      return { cancelled: false, sessionId, status: 'persisted' };
    }
    if (target.status !== 'running') {
      store.recordAudit({ action: 'mcp.cancel', sessionId, ok: true, detail: 'already-idle' });
      return { cancelled: false, sessionId, status: 'idle' };
    }
    target.cancel({ kind: 'user' }, { keepInbox: !clearQueue });
    store.recordAudit({ action: 'mcp.cancel', sessionId, ok: true, detail: `clearQueue=${clearQueue}` });
    return { cancelled: true, sessionId, clearQueue, status: sessionStatusOf(sessionId, target) };
  }

  async function readRecent({ sessionId, sinceSeq = -1, maxMessages = 10, maxChars = 16_000, signal } = {}) {
    assertAuthorized(sessionId);
    if (!Number.isSafeInteger(sinceSeq) || sinceSeq < -1) {
      throw bridgeError('INVALID_REQUEST', 'sinceSeq must be an integer >= -1', 400);
    }
    const live = ctx.agents?.get?.(sessionId);
    let events;
    if (live && isOrdinaryLiveAgent(live, sessionId) && typeof live.session?.snapshotEvents === 'function') {
      events = live.session.snapshotEvents();
    } else if (typeof ctx.sessionQuery?.observeSession === 'function') {
      const obs = await ctx.sessionQuery.observeSession(sessionId, { signal, projectionMode: 'none' });
      try {
        if (!isOrdinaryHeader(obs.header, sessionId)) {
          throw bridgeError('FORBIDDEN', 'Session is not an ordinary session', 403);
        }
        events = obs.events ?? obs.snapshotEvents?.() ?? [];
      } finally {
        obs[Symbol.dispose]?.();
      }
    } else {
      events = [];
    }
    assertAuthorized(sessionId);
    const summary = summarizeEvents(events, { sinceSeq, maxMessages, maxChars });
    return {
      sessionId,
      status: sessionStatusOf(sessionId, live),
      ...summary,
      pendingApprovals: publicApprovalsFor(sessionId),
      pendingQuestions: publicQuestionsFor(sessionId),
    };
  }

  async function waitTurn({ sessionId, sinceSeq = -1, timeoutMs = DEFAULT_WAIT_MS, signal } = {}) {
    assertAuthorized(sessionId);
    if (!Number.isSafeInteger(sinceSeq) || sinceSeq < -1) {
      throw bridgeError('INVALID_REQUEST', 'sinceSeq must be an integer >= -1', 400);
    }
    const boundedMs = Number.isSafeInteger(timeoutMs) && timeoutMs > 0
      ? Math.min(timeoutMs, MAX_WAIT_MS)
      : DEFAULT_WAIT_MS;

    // Immediate checks: pending approval/question or turn already ended after sinceSeq.
    const openApprovals = publicApprovalsFor(sessionId);
    if (openApprovals.length > 0) {
      return { event: 'approval_pending', sessionId, status: 'waiting_approval', pendingApprovals: openApprovals };
    }
    const openQuestions = publicQuestionsFor(sessionId);
    if (openQuestions.length > 0) {
      return { event: 'question_pending', sessionId, status: 'waiting_question', pendingQuestions: openQuestions };
    }
    const live = ctx.agents?.get?.(sessionId);
    if (live && isOrdinaryLiveAgent(live, sessionId) && typeof live.session?.snapshotEvents === 'function') {
      const snap = summarizeEvents(live.session.snapshotEvents(), { sinceSeq, maxMessages: 5 });
      if (snap.lastTurnEnd && snap.lastTurnEnd.seq > sinceSeq && live.status !== 'running') {
        return {
          event: 'turn_end',
          sessionId,
          status: sessionStatusOf(sessionId, live),
          turnEnd: snap.lastTurnEnd,
          latestSeq: snap.latestSeq,
        };
      }
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      let timer;
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        const set = waiters.get(sessionId);
        if (set) {
          set.delete(waiter);
          if (set.size === 0) waiters.delete(sessionId);
        }
      };
      const done = (value) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      };
      const fail = (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };
      const onAbort = () => fail(bridgeError('ABORTED', 'Wait cancelled by caller', 499));
      const waiter = {
        notify(payload) {
          if (payload.event === 'turn_end' && typeof payload.turnEnd?.seq === 'number' && payload.turnEnd.seq <= sinceSeq) {
            return;
          }
          done(payload);
        },
        cancel(reason) {
          fail(bridgeError('FORBIDDEN', reason, 403));
        },
      };
      if (signal?.aborted) return onAbort();
      signal?.addEventListener('abort', onAbort, { once: true });
      let set = waiters.get(sessionId);
      if (!set) {
        set = new Set();
        waiters.set(sessionId, set);
      }
      set.add(waiter);
      timer = setTimeout(() => {
        const current = ctx.agents?.get?.(sessionId);
        done({
          event: 'timeout',
          sessionId,
          status: sessionStatusOf(sessionId, current),
          pendingApprovals: publicApprovalsFor(sessionId),
          pendingQuestions: publicQuestionsFor(sessionId),
        });
      }, boundedMs);
      timer.unref?.();
    });
  }

  function handleApprovalRequest(request, next) {
    const agent = request?.agent;
    const sessionId = agent?.session?.id;
    if (
      closed
      || !store.isEnabled()
      || !sessionId
      || !store.isApprovalAllowed(sessionId)
      || isArchived(sessionId)
      || !isOrdinaryLiveAgent(agent, sessionId)
    ) {
      return next();
    }

    const approvalId = randomUUID();
    const uiCancel = new AbortController();
    const origSignal = request.signal;
    const canSwapSignal = !Object.isFrozen(request);
    let uiPromise;
    if (canSwapSignal) {
      request.signal = origSignal ? AbortSignal.any([origSignal, uiCancel.signal]) : uiCancel.signal;
      try {
        uiPromise = Promise.resolve(next());
      } catch (err) {
        uiPromise = Promise.reject(err);
      } finally {
        request.signal = origSignal;
      }
    } else {
      try {
        uiPromise = Promise.resolve(next());
      } catch (err) {
        uiPromise = Promise.reject(err);
      }
    }

    let resolveExternal;
    let externalActive = true;
    let uiUnavailable = false;
    const externalPromise = new Promise((resolve) => {
      resolveExternal = resolve;
    });

    const entry = {
      approvalId,
      sessionId,
      toolName: typeof request.toolName === 'string' ? request.toolName : 'unknown',
      callId: typeof request.callId === 'string' ? request.callId : undefined,
      reason: truncateText(typeof request.displayReason === 'string' ? request.displayReason
        : (request.displayReason?.zh ?? request.displayReason?.en ?? request.reason ?? ''), 1000),
      createdAt: now(),
      decide(outcome) {
        if (!externalActive) return false;
        externalActive = false;
        removePending(pendingApprovals, 'approvalRequest', approvalId);
        uiCancel.abort(new Error('Decided by external bridge'));
        resolveExternal({ source: 'external', outcome });
        return true;
      },
      detachExternal() {
        externalActive = false;
        if (uiUnavailable) {
          resolveExternal({ source: 'detached', outcome: 'unavailable' });
        }
      },
    };
    pendingApprovals.set(approvalId, entry);
    pendingChanged('approvalRequest', entry);
    notifyWaiters(sessionId, {
      event: 'approval_pending',
      sessionId,
      status: 'waiting_approval',
      pendingApprovals: publicApprovalsFor(sessionId),
    });

    // If no Desktop UI peer is attached, next() resolves 'unavailable' immediately;
    // keep waiting for MCP rather than failing closed prematurely.
    const uiRace = new Promise((resolve) => {
      uiPromise.then(
        (outcome) => {
          if (outcome === 'unavailable') {
            uiUnavailable = true;
            if (!externalActive) resolve({ source: 'ui', outcome: 'unavailable' });
            return;
          }
          resolve({ source: 'ui', outcome });
        },
        () => {
          uiUnavailable = true;
          if (!externalActive) resolve({ source: 'ui', outcome: 'unavailable' });
        },
      );
    });
    const abortRace = origSignal
      ? new Promise((resolve) => {
          if (origSignal.aborted) resolve({ source: 'abort', outcome: 'cancelled' });
          else origSignal.addEventListener('abort', () => resolve({ source: 'abort', outcome: 'cancelled' }), { once: true });
        })
      : null;

    const racers = [externalPromise, uiRace, ...(abortRace ? [abortRace] : [])];
    return Promise.race(racers).then((winner) => {
      externalActive = false;
      removePending(pendingApprovals, 'approvalRequest', approvalId);
      if (winner.source !== 'ui') {
        uiCancel.abort();
      }
      return winner.outcome;
    });
  }

  function decideApproval({ sessionId, approvalId, decision } = {}) {
    assertAuthorized(sessionId);
    if (!store.isApprovalAllowed(sessionId)) {
      throw bridgeError('FORBIDDEN', 'External approval is disabled for this session', 403);
    }
    if (typeof approvalId !== 'string' || !approvalId) {
      throw bridgeError('INVALID_REQUEST', 'approvalId is required', 400);
    }
    if (decision !== 'allow' && decision !== 'reject') {
      throw bridgeError('INVALID_REQUEST', 'decision must be "allow" or "reject"', 400);
    }
    const entry = pendingApprovals.get(approvalId);
    if (!entry || entry.sessionId !== sessionId) {
      throw bridgeError('NOT_FOUND', 'Pending approval not found or already resolved', 404);
    }
    const outcome = decision === 'allow' ? 'allowed-once' : 'rejected';
    const accepted = entry.decide(outcome);
    if (!accepted) {
      throw bridgeError('CONFLICT', 'Approval was already settled elsewhere', 409);
    }
    store.recordAudit({
      action: `mcp.approval.${decision}`,
      sessionId,
      ok: true,
      detail: `tool=${safeText(entry.toolName, 80)} id=${approvalId.slice(0, 8)}`,
    });
    return { decided: true, sessionId, approvalId, toolName: entry.toolName, outcome };
  }

  function handleQuestionRequest(request, next) {
    const agent = request?.agent;
    const sessionId = agent?.session?.id;
    if (
      closed
      || !store.isEnabled()
      || !sessionId
      || !store.isApprovalAllowed(sessionId)
      || isArchived(sessionId)
      || !isOrdinaryLiveAgent(agent, sessionId)
      || !Array.isArray(request.questions)
    ) {
      return next();
    }

    const questionRequestId = randomUUID();
    const uiCancel = new AbortController();
    const origSignal = request.signal;
    const canSwapSignal = !Object.isFrozen(request);
    let uiPromise;
    if (canSwapSignal) {
      request.signal = origSignal ? AbortSignal.any([origSignal, uiCancel.signal]) : uiCancel.signal;
      try {
        uiPromise = Promise.resolve(next());
      } catch (err) {
        uiPromise = Promise.reject(err);
      } finally {
        request.signal = origSignal;
      }
    } else {
      try {
        uiPromise = Promise.resolve(next());
      } catch (err) {
        uiPromise = Promise.reject(err);
      }
    }

    let resolveExternal;
    let externalActive = true;
    let uiNoProvider = null;
    const externalPromise = new Promise((resolve) => {
      resolveExternal = resolve;
    });

    const sanitizedQuestions = request.questions.map((q) => ({
      id: q.id,
      header: q.header ?? null,
      question: truncateText(q.question ?? '', 1000),
      detail: typeof q.detail === 'string' ? truncateText(q.detail, 4000) : undefined,
      multiSelect: q.multiSelect === true,
      options: Array.isArray(q.options) ? q.options.map((o) => ({ label: o.label, description: o.description })) : [],
    }));

    const entry = {
      questionRequestId,
      sessionId,
      questions: sanitizedQuestions,
      createdAt: now(),
      answer(answers) {
        if (!externalActive) return false;
        const normalized = defaultValidateQuestionAnswers(sanitizedQuestions, answers);
        externalActive = false;
        removePending(pendingQuestions, 'questionRequest', questionRequestId);
        uiCancel.abort(new Error('Answered by external bridge'));
        resolveExternal({ source: 'external', result: { answers: normalized } });
        return true;
      },
      detachExternal() {
        externalActive = false;
        if (uiNoProvider) {
          resolveExternal({ source: 'detached', error: uiNoProvider });
        }
      },
    };
    pendingQuestions.set(questionRequestId, entry);
    pendingChanged('questionRequest', entry);
    notifyWaiters(sessionId, {
      event: 'question_pending',
      sessionId,
      status: 'waiting_question',
      pendingQuestions: publicQuestionsFor(sessionId),
    });

    const uiRace = new Promise((resolve) => {
      uiPromise.then(
        (result) => resolve({ source: 'ui', result }),
        (error) => {
          if (error?.code === 'NO_PROVIDER') {
            uiNoProvider = error;
            if (!externalActive) resolve({ source: 'ui', error });
            return;
          }
          resolve({ source: 'ui', error });
        },
      );
    });
    const abortRace = origSignal
      ? new Promise((resolve) => {
          const makeAbort = () => resolve({ source: 'abort', error: Object.assign(new Error('Question aborted'), { name: 'AbortError' }) });
          if (origSignal.aborted) makeAbort();
          else origSignal.addEventListener('abort', makeAbort, { once: true });
        })
      : null;

    const racers = [externalPromise, uiRace, ...(abortRace ? [abortRace] : [])];
    return Promise.race(racers).then((winner) => {
      externalActive = false;
      removePending(pendingQuestions, 'questionRequest', questionRequestId);
      if (winner.source !== 'ui') uiCancel.abort();
      if (winner.error) throw winner.error;
      return winner.result;
    });
  }

  function answerQuestion({ sessionId, questionRequestId, answers } = {}) {
    assertAuthorized(sessionId);
    if (!store.isApprovalAllowed(sessionId)) {
      throw bridgeError('FORBIDDEN', 'External interaction answering is disabled for this session', 403);
    }
    if (typeof questionRequestId !== 'string' || !questionRequestId) {
      throw bridgeError('INVALID_REQUEST', 'questionRequestId is required', 400);
    }
    const entry = pendingQuestions.get(questionRequestId);
    if (!entry || entry.sessionId !== sessionId) {
      throw bridgeError('NOT_FOUND', 'Pending question request not found or already resolved', 404);
    }
    const accepted = entry.answer(answers);
    if (!accepted) {
      throw bridgeError('CONFLICT', 'Question request was already settled elsewhere', 409);
    }
    store.recordAudit({
      action: 'mcp.question.answer',
      sessionId,
      ok: true,
      detail: `id=${questionRequestId.slice(0, 8)} count=${answers.length}`,
    });
    return { answered: true, sessionId, questionRequestId };
  }

  function onSessionEvent(session, event) {
    const sessionId = session?.id;
    if (!sessionId || !store.isAuthorized(sessionId)) return;
    if (event?.type === 'turn/end') {
      const turnEnd = {
        seq: event.seq,
        turn: event.data?.turn ?? null,
        kind: event.data?.reason?.kind ?? 'completed',
        error: typeof event.data?.reason?.error?.message === 'string'
          ? truncateText(event.data.reason.error.message, 500)
          : undefined,
      };
      notifyWaiters(sessionId, {
        event: 'turn_end',
        sessionId,
        status: 'idle',
        turnEnd,
        latestSeq: event.seq,
      });
    }
  }

  function onSessionRevoked(sessionId) {
    releasePendingForSession(sessionId);
    releaseWaitersForSession(sessionId, 'Session authorization was revoked');
  }

  function onApprovalDisabled(sessionId) {
    releasePendingForSession(sessionId);
  }

  function onRevokeAll() {
    for (const id of [...waiters.keys()]) releaseWaitersForSession(id, 'All external authorizations were revoked');
    for (const entry of pendingApprovals.values()) entry.detachExternal();
    pendingApprovals.clear();
    for (const entry of pendingQuestions.values()) entry.detachExternal();
    pendingQuestions.clear();
  }

  function close() {
    closed = true;
    onRevokeAll();
  }

  async function dispatchRpc(method, params = {}, signal) {
    if (typeof method !== 'string' || !method) {
      throw bridgeError('INVALID_REQUEST', 'method is required', 400);
    }
    if (params !== null && (typeof params !== 'object' || Array.isArray(params))) {
      throw bridgeError('INVALID_REQUEST', 'params must be an object', 400);
    }
    const input = params ?? {};
    switch (method) {
      case 'list_authorized_sessions':
        return listAuthorizedSessions(signal);
      case 'send_message':
        return sendMessage({ ...input, signal });
      case 'wait_turn':
        return waitTurn({ ...input, signal });
      case 'read_recent':
        return readRecent({ ...input, signal });
      case 'cancel_turn':
        return cancelTurn(input);
      case 'decide_approval':
        return decideApproval(input);
      case 'answer_question':
        return answerQuestion(input);
      default:
        throw bridgeError('METHOD_NOT_FOUND', `Unknown or disallowed method: ${method}`, 404);
    }
  }

  return {
    inspectSessionEligibility,
    isArchived, isPending, readTitleSafe,
    listAuthorizedSessions,
    sendMessage,
    cancelTurn,
    readRecent,
    waitTurn,
    handleApprovalRequest,
    decideApproval,
    handleQuestionRequest,
    answerQuestion,
    onSessionEvent,
    onSessionRevoked,
    onApprovalDisabled,
    onRevokeAll,
    close,
    dispatchRpc,
    pendingSummary: () => ({
      approvals: [...pendingApprovals.values()].map((e) => ({
        approvalId: e.approvalId, sessionId: e.sessionId, toolName: safeText(e.toolName, 96), reason: safeText(e.reason, 240), createdAt: e.createdAt,
      })),
      questions: [...pendingQuestions.values()].map((e) => ({
        questionRequestId: e.questionRequestId, sessionId: e.sessionId, count: e.questions.length, createdAt: e.createdAt,
      })),
    }),
  };
}
