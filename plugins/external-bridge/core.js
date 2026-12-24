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
import { createTeamAccess, teamHeader, validTarget } from './team-access.js';
import { createDispatchState } from './dispatch-state.js';
import { randomUUID } from 'node:crypto';
import { pendingEvent, safeText } from './push-content.js';
import { isRelaySurface, validConversationId } from './push-transport.js';
import { assertCompatibleBinding, bindingAddress } from './store.js';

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
const SESSION_LIST_TTL_MS = 30_000;
const SESSION_LIST_KEY = Symbol('session directory');

// An underlying read belongs to all remaining consumers, not to the first request.
function sharedRead(reads, key, signal, load, commit) {
  signal?.throwIfAborted();
  let job = reads.get(key);
  if (!job) {
    const controller = new AbortController();
    job = { controller, users: 0 };
    reads.set(key, job);
    job.done = Promise.resolve().then(() => {
      controller.signal.throwIfAborted();
      return load(controller.signal);
    }).then(value => {
      controller.signal.throwIfAborted();
      if (reads.get(key) === job) commit(value);
      return value;
    }).finally(() => { if (reads.get(key) === job) reads.delete(key); });
  }
  job.users++;
  const controller = job.controller;
  const waitSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  return new Promise((resolve, reject) => {
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      waitSignal.removeEventListener('abort', abort);
      if (--job.users === 0 && reads.get(key) === job) {
        reads.delete(key);
        controller.abort();
      }
    };
    const abort = () => { release(); reject(waitSignal.reason); };
    waitSignal.addEventListener('abort', abort, { once: true });
    job.done.then(value => { release(); resolve(value); }, error => { release(); reject(error); });
  });
}

// Host errors can carry both RPC-like codes and private configuration in their messages.
const bridgeErrors = new WeakSet();
export function bridgeError(code, message, statusCode = 400) {
  const err = new Error(message);
  bridgeErrors.add(err);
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

const modelFields = ['provider', 'model', 'reasoningEffort', 'serviceTier'];
const validModelId = s => typeof s === 'string' && s.length > 0 && s.length <= 256 && s === s.trim() && !/[\p{Cc}\p{Cf}]/u.test(s);
const invalidModel = () => bridgeError('INVALID_REQUEST', 'Invalid model parameters');
const modelUnavailable = () => bridgeError('UNAVAILABLE', 'Model service or selection unavailable', 503);
const sameSelection = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function modelKeys(input, allowed) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(k => !allowed.includes(k) || input[k] === undefined)) throw invalidModel();
}

// Fixed order for CAS; never forward runtime configuration or adapter defaults.
function selectionOf(value) {
  if (value === null) return null;
  if (!validModelId(value?.provider) || !validModelId(value.model) ||
      (value.reasoningEffort !== undefined && !validModelId(value.reasoningEffort)) ||
      (value.serviceTier !== undefined && !['default', 'priority'].includes(value.serviceTier))) throw invalidModel();
  return { provider: value.provider, model: value.model,
    ...(value.reasoningEffort !== undefined && { reasoningEffort: value.reasoningEffort }),
    ...(value.serviceTier !== undefined && { serviceTier: value.serviceTier }) };
}

function modelRequest(input) {
  const fields = ['sessionId', 'target', 'action', 'callerConversationId'];
  if (input?.action === 'set') fields.push(...modelFields, 'wake', 'expectedSelection');
  modelKeys(input, fields);
  const { sessionId, target, action, callerConversationId, wake, expectedSelection } = input;
  if (!validModelId(sessionId) || !['status', 'set'].includes(action) ||
      (target !== undefined && !validTarget(target)) || (wake !== undefined && typeof wake !== 'boolean') ||
      (callerConversationId !== undefined && !validConversationId(callerConversationId))) throw invalidModel();
  if (expectedSelection != null) modelKeys(expectedSelection, modelFields);
  return { sessionId, target, callerConversationId, wake, next: action === 'set' ? selectionOf(input) : null,
    expected: expectedSelection === undefined ? undefined : selectionOf(expectedSelection) };
}

function currentSelection(agent) {
  try { return selectionOf(agent.model.current() ?? null); } catch { throw modelUnavailable(); }
}

function replyAddress(value) {
  if (value === undefined) return null;
  return bindingAddress(value, 'replyTo (expected conversationId, optional title up to 120 chars and app/cli/ide surface)');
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

export function createBridgeCore(ctx, store, { now = Date.now, onPending, onSettled, pushSummary, describePush, dispatchPush } = {}) {
  const rateLog = new Map();
  const seenRequests = new Map();
  const pendingApprovals = new Map(); // approvalId -> entry
  const pendingQuestions = new Map(); // questionRequestId -> entry
  const waiters = new Map(); // sessionId -> Set<waiter>
  let closed = false;
  const titles = new Map();
  const reads = new Map();
  let sessionList;

  function invalidateRead(key) {
    const job = reads.get(key);
    reads.delete(key);
    job?.controller.abort();
  }
  function forgetTitle(id) {
    titles.delete(id);
    invalidateRead(id);
  }
  const dispatches = createDispatchState({ now });
  const pushMeta = row => dispatchPush?.({ sessionId: row.sessionId, ...fields(row) }, row.peer) ?? { pushEnabled: false, relayOnline: 0 };
  const receiptMeta = (row, fallback) => {
    if (!row) return fallback;
    const { relayOnline, pushEnabled } = pushMeta(row);
    return { sessionTitle: row.sessionTitle, dispatchState: row.dispatchState, ...(row.errorCode ? { errorCode: row.errorCode } : {}),
      relayOnline, pushEnabled: row.pushEnabled && pushEnabled, sentAt: row.sentAt };
  };
  function duplicateReceipt(sessionId, original) {
    const row = dispatches.get(sessionId, original.messageId);
    return { ...original, ...receiptMeta(row, {}), deduplicated: true,
      ...(row?.finishedAt !== undefined ? { elapsedMs: Math.max(0, row.finishedAt - row.sentAt) } : {}) };
  }
  function dispatchAuthorized(id) {
    if (held(id)) return false;
    try { assertAuthorized(id); } catch { return false; }
    const agent = ctx.agents.get(id);
    return !agent || isOrdinaryLiveAgent(agent, id);
  }
  function getDispatchStatus({ sessionId, messageId }) {
    const missing = () => bridgeError('NOT_FOUND', 'Dispatch not found', 404);
    if (typeof sessionId !== 'string' || !validRequestId(messageId) || !dispatchAuthorized(sessionId)) throw missing();
    const row = dispatches.get(sessionId, messageId);
    if (!row) throw missing();
    const effective = receiptMeta(row);
    if (!effective.pushEnabled && ['queued', 'running', 'waiting_approval', 'waiting_question', 'delivering'].includes(effective.dispatchState)) effective.dispatchState = 'cancelled';
    return { sessionId, messageId, surface: row.surface, ...effective,
      sessionStatus: sessionStatusOf(sessionId, ctx.agents.get(row.memberId ?? sessionId), row),
      elapsedMs: Math.max(0, (row.finishedAt ?? now()) - row.sentAt) };
  }
  const activeSubagents = new Map(), delegations = new Map();
  const delegationTtl = 60 * 60_000;
  const clearDelegation = id => delegations.delete(id);
  const directDispatch = id => dispatches.forAgent(id).some(row => row.memberId && row.finishedAt === undefined);

  function rootOf(agent) {
    if (!agent) return;
    try {
      const root = (ctx.get?.('subagents') ?? ctx.subagents)?.rootOf?.(agent);
      if (root && ctx.agents.get(root.id) === root) return root.id;
    } catch { /* The native service may be absent or the child already detached. */ }
  }
  function isDescendantOf(id, sender) {
    if (!validRequestId(sender) || sender === id || isArchived(sender) || directDispatch(sender)) return false;
    const seen = new Set();
    while (sender && !seen.has(sender)) {
      seen.add(sender);
      const agent = ctx.agents.get(sender), root = rootOf(agent);
      if (root) return root === id;
      for (const run of activeSubagents.values()) if (run.childId === sender) return run.rootId === id;
      if (!agent) return delegations.get(id)?.senders.has(sender) ?? false;
      const header = agent.session?.header;
      if (header?.id !== sender || header.origin !== 'subagent') return false;
      sender = header.parentSession;
      if (sender === id) return true;
    }
    return false;
  }
  function onSubagentStart(info) {
    const { runId, id, parentSessionId, local } = info ?? {};
    if (![runId, id, parentSessionId].every(validRequestId) || id === parentSessionId || activeSubagents.has(runId)) return;
    let rootId = rootOf(ctx.agents.get(id) ?? ctx.agents.get(parentSessionId));
    if (!rootId) {
      for (const run of activeSubagents.values()) if (run.childId === parentSessionId) rootId = run.rootId;
      rootId ??= parentSessionId;
    }
    if (rootId === id || !dispatchAuthorized(rootId) || isArchived(id)) return;
    activeSubagents.set(runId, { runId, rootId, childId: id, parentSessionId, local });
  }
  // A child can leave the registry before the first Lead turn ends. Keep proof only for its queued relay.
  function queuedRelay(root, sender) {
    const inbox = ctx.agents.get(root)?.inbox;
    const match = ({ source }) => source?.kind === 'agent-message' && source.senderSessionId === sender;
    return inbox?.nextTurn?.some(match) || inbox?.nextStep?.some(match);
  }
  function rememberRelay({ rootId, childId }) {
    if (!queuedRelay(rootId, childId) || directDispatch(childId)) return;
    for (const row of dispatches.forAgent(rootId)) {
      if (row.turn !== undefined && row.turnEndSeq === undefined && row.finishedAt === undefined) {
        (row.pendingSenders ??= new Set()).add(childId);
      }
    }
  }
  function onSubagentEnd(info) {
    const runId = info?.runId;
    if (!validRequestId(runId)) return;
    const run = activeSubagents.get(runId);
    if (run) rememberRelay(run);
    activeSubagents.delete(runId);
    for (const [id, d] of delegations) {
      const disposed = d.handoffs.get(runId);
      if (run?.rootId !== id && !disposed) continue;
      d.handoffs.delete(runId);
      if (disposed && d.state === 'handoff') {
        d.state = 'waiting_children'; d.settling = disposed;
      }
      if (run && !directDispatch(run.childId)) d.senders.add(run.childId);
      reconcile(id);
    }
  }
  function hasChildrenOrInbox(id) {
    for (const run of activeSubagents.values()) if (run.rootId === id && !directDispatch(run.childId)) return true;
    for (const child of ctx.agents.list?.() ?? []) {
      if (child.status === 'running' && isDescendantOf(id, child.id)) return true;
    }
    const inbox = ctx.agents.get(id)?.inbox;
    const pending = ({ source }) => source?.kind === 'subagent-settled' ||
      (source?.kind === 'agent-message' && isDescendantOf(id, source.senderSessionId));
    return inbox?.nextTurn?.some(pending) || inbox?.nextStep?.some(pending);
  }
  function waitForChildren(d) {
    d.state = 'waiting_children'; d.activeTurn = d.turnEndSeq = d.deliverySurface = undefined;
    d.expiresAt = now() + delegationTtl;
    delegations.set(d.sessionId, d);
  }
  function delegation(id) {
    const d = delegations.get(id);
    if (!d) return;
    if (d.expiresAt <= now() || !dispatchAuthorized(id) || !pushMeta(d).pushEnabled ||
        store.getBinding(id)?.conversationId !== d.peer.conversationId) clearDelegation(id);
    else return d;
  }
  function reconcile(id) {
    const d = delegation(id);
    if (d?.state === 'handoff') return;
    if (d?.state !== 'waiting_children' || hasChildrenOrInbox(id)) return d;
    // Disposal precedes the native settlement. An unrelated running turn must not revive it.
    if (d.handoffs.size) d.state = 'handoff';
    else if (ctx.agents.get(id)?.status === 'running') return d;
    else clearDelegation(id);
  }
  function forgetDelegations(id, disposed = false) {
    clearDelegation(id);
    for (const [key, run] of activeSubagents) {
      if (run.rootId === id) activeSubagents.delete(key);
      else if (run.childId === id) {
        if (disposed) rememberRelay(run);
        activeSubagents.delete(key);
        const d = delegations.get(run.rootId);
        if (disposed && d) { d.handoffs.set(key, id); d.senders.add(id); }
      }
    }
    for (const [root, d] of delegations) {
      if (!disposed) d.senders.delete(id);
      reconcile(root);
    }
  }
  function delegationPeer(id, memberId) {
    const d = reconcile(id);
    if (!d || d.state === 'delivering' || (memberId && !isDescendantOf(id, memberId))) return null;
    return d.peer;
  }
  function claimDelegationTurn(id, turn, senderSessionId) {
    const d = delegation(id);
    if (!d || d.state === 'delivering' || !Number.isSafeInteger(turn)) return null;
    if (d.state === 'handoff' && ![...d.handoffs.values()].includes(senderSessionId)) return null;
    if (d.settling && d.settling !== senderSessionId) return null;
    d.settling = undefined;
    d.state = 'running'; d.activeTurn = turn; d.expiresAt = now() + delegationTtl;
    return { kind: MESSAGE_SOURCE_KIND, senderConversationId: d.peer.conversationId, senderSurface: d.peer.surface,
      ...(d.requestId && { requestId: d.requestId }) };
  }

  const waitKind = row => row.approvalWaits ? 'waiting_approval' : row.questionWaits ? 'waiting_question' : null;
  function waitState(surface) {
    const priority = ['queued', 'running', 'delivering', 'waiting_question', 'waiting_approval'];
    const groups = new Map();
    function add({ sessionId, memberId, target, sessionTitle, peer }, state, startedAt) {
      const key = JSON.stringify([sessionId, memberId]);
      const { conversationId } = peer;
      const group = groups.get(conversationId) ?? { conversationId, state, count: 0, sessions: new Map() };
      group.count++;
      if (priority.indexOf(state) > priority.indexOf(group.state)) group.state = state;
      const prev = group.sessions.get(key);
      group.sessions.set(key, { sessionId, ...(memberId && { target }), title: sessionTitle,
        state: prev && priority.indexOf(prev.state) > priority.indexOf(state) ? prev.state : state,
        startedAt: Math.min(startedAt, prev?.startedAt ?? startedAt) });
      groups.set(conversationId, group);
    }
    for (const row of dispatches.forSurface(surface)) {
      if (row.finishedAt === undefined && dispatchAuthorized(row.sessionId) && pushMeta(row).pushEnabled) {
        add(row, row.dispatchState, row.sentAt);
      }
    }
    for (const id of delegations.keys()) {
      const d = reconcile(id);
      if (d?.surface === surface) add(d, waitKind(d) ?? (d.state === 'delivering' ? 'delivering' : 'running'), d.startedAt);
    }
    return { conversations: [...groups.values()].map(g => ({ ...g, sessions: [...g.sessions.values()] })) };
  }
  function dispatchAdmitted(session, event, turn, scope = null, verifiedSource = event.data?.source) {
    const id = scope?.sessionId ?? session.id;
    if (ctx.agents.get(session.id)?.session !== session || !dispatchAuthorized(id) || event.surfaceOp !== 'append' ||
        !Number.isSafeInteger(turn) || !Number.isSafeInteger(event.seq)) return;
    if (scope && (scope.memberId !== session.id || !checkTeamScope(scope))) return;
    const row = dispatches.get(id, event.data?.id);
    if (!row || !exact(row, scope ?? { sessionId: id }) || row.dispatchState !== 'queued' || event.seq <= row.beforeSeq ||
        verifiedSource?.kind !== MESSAGE_SOURCE_KIND || verifiedSource.senderConversationId !== row.peer.conversationId ||
        verifiedSource.senderSurface !== row.peer.surface) return;
    row.turn = turn;
    dispatches.update(row, 'running');
  }
  function dispatchSettled(event, status, code) {
    if (event.type !== 'turnEnd' || !event.peer || !Number.isSafeInteger(event.seq)) return;
    const matches = row => row.turnEndSeq === event.seq && row.peer.conversationId === event.peer.conversationId &&
      row.deliverySurface === event.peer.surface;
    for (const row of dispatches.forAgent(event.memberId ?? event.sessionId)) {
      if (row.sessionId !== event.sessionId || row.memberId !== (event.memberId ?? undefined) || !matches(row)) continue;
      if (status === 'sent') dispatches.update(row, 'delivered');
      else if (status === 'failed' || status === 'dropped') dispatches.update(row, 'failed', code ?? 'DELIVERY_UNAVAILABLE');
      else if (status === 'cancelled' && !code) dispatches.update(row, 'cancelled');
    }
    const d = !event.memberId && delegations.get(event.sessionId);
    if (d?.state === 'delivering' && matches(d) && ['sent', 'failed', 'dropped', 'cancelled'].includes(status)) clearDelegation(event.sessionId);
  }
  function dispatchTurnEnd(event, notices, claimedIds) {
    if (event.type !== 'turnEnd' || !Number.isSafeInteger(event.turn) || !Number.isSafeInteger(event.seq)) return;
    const sessionId = event.sessionId, memberId = event.memberId ?? undefined;
    const cancelled = ['aborted', 'interrupted', 'forked'].includes(event.reason) || !dispatchAuthorized(sessionId);
    const failed = event.reason === 'error' || event.reason === 'blocked';
    const notice = row => notices.find(n => n.peer?.conversationId === row.peer.conversationId &&
      (row.peer.surface === undefined || n.peer.surface === row.peer.surface));
    const d = !memberId && delegations.get(sessionId);
    if (d?.activeTurn === event.turn) {
      const matched = notice(d);
      if (cancelled || !matched || !delegation(sessionId)) clearDelegation(sessionId);
      else if (!failed && hasChildrenOrInbox(sessionId)) waitForChildren(d);
      else {
        d.state = 'delivering'; d.activeTurn = undefined;
        d.turnEndSeq = event.seq; d.deliverySurface = matched.peer.surface;
      }
    }
    for (const row of dispatches.forAgent(memberId ?? sessionId)) {
      if (row.sessionId !== sessionId || row.memberId !== memberId ||
          row.finishedAt !== undefined || row.turnEndSeq !== undefined) continue;
      const preStepMatched = (failed || event.reason === 'aborted') && row.turn === undefined &&
        row.dispatchState === 'queued' && claimedIds?.has(row.messageId) &&
        (row.beforeSeq === undefined || event.seq > row.beforeSeq);
      if (row.turn !== event.turn && !preStepMatched) continue;
      if (cancelled || !pushMeta(row).pushEnabled) dispatches.update(row, 'cancelled');
      else {
        const matched = notice(row);
        if (!matched) dispatches.update(row, 'failed', 'DELIVERY_UNAVAILABLE');
        else {
          row.turn ??= event.turn;
          row.turnEndSeq = event.seq; row.deliverySurface = matched.peer.surface;
          dispatches.update(row, 'delivering');
          const senders = row.pendingSenders ?? new Set();
          delete row.pendingSenders;
          for (const sender of senders) {
            if (isArchived(sender) || directDispatch(sender) || !queuedRelay(sessionId, sender)) senders.delete(sender);
          }
          if (!memberId && !failed && !preStepMatched && !row.disarmed &&
              store.getBinding(sessionId)?.conversationId === row.peer.conversationId &&
              (senders.size || hasChildrenOrInbox(sessionId))) {
            waitForChildren({ sessionId, peer: row.peer, surface: row.surface, sessionTitle: row.sessionTitle,
              requestId: matched.requestId ?? row.requestId, startedAt: row.sentAt, approvalWaits: 0, questionWaits: 0,
              senders, handoffs: new Map() });
          }
        }
      }
    }
  }
  function dispatchPolicy(affects) {
    for (const id of store.authorizedSessionIds()) for (const row of dispatches.forSession(id)) {
      if (affects({ sessionId: id, ...fields(row), type: 'turnEnd', peer: row.peer }) && !pushMeta(row).pushEnabled) dispatches.update(row, 'cancelled');
    }
    for (const [sessionId, d] of delegations) {
      if (affects({ sessionId, type: 'turnEnd', peer: d.peer }) && !pushMeta(d).pushEnabled) clearDelegation(sessionId);
    }
  }
  function observeInteraction(request, kind, run) {
    const agent = request?.agent, id = agent?.id;
    if (!id || ctx.agents.get(id) !== agent) return run();
    const scope = isOrdinaryLiveAgent(agent, id) ? { sessionId: id } : teamScope(agent);
    const turn = ctx.agents.turnBoundaryOf?.(agent.session)?.lastTurn;
    const rows = scope && dispatchAuthorized(scope.sessionId) && Number.isSafeInteger(turn) ?
      dispatches.forAgent(id).filter(row => exact(row, scope) && row.turn === turn &&
        ['running', 'waiting_approval', 'waiting_question'].includes(row.dispatchState)) : [];
    const directCount = rows.length;
    if (!directCount && !directDispatch(id)) {
      for (const leadId of delegations.keys()) {
        const d = delegation(leadId);
        if (!d || d.state === 'delivering') continue;
        if (leadId === id ? Number.isSafeInteger(turn) && d.activeTurn === turn : isDescendantOf(leadId, id)) {
          rows.push(d); break;
        }
      }
    }
    if (!rows.length) return run();
    const refresh = row => { if (directCount) dispatches.update(row, waitKind(row) ?? 'running'); };
    const settle = () => { for (const row of rows) { row[kind]--; refresh(row); } };
    for (const row of rows) { row[kind] = (row[kind] ?? 0) + 1; refresh(row); }
    try {
      const result = run();
      if (result && typeof result.then === 'function') return Promise.resolve(result).finally(settle);
      settle(); return result;
    } catch (error) { settle(); throw error; }
  }
  function dispatchDiscarded(agent, message) {
    if (!agent || (ctx.agents.get(agent.id) && ctx.agents.get(agent.id) !== agent)) return;
    for (const row of dispatches.forAgent(agent.id)) {
      if (row.messageId === message?.id && row.dispatchState === 'queued') dispatches.update(row, 'cancelled');
    }
    reconcile(agent.id);
  }
  function dispatchDisposed(agent) {
    if (ctx.agents.get(agent.id) && ctx.agents.get(agent.id) !== agent) return;
    for (const row of dispatches.forSession(agent.id, { includeMember: true })) {
      if (row.turnEndSeq === undefined) dispatches.update(row, 'cancelled');
    }
    forgetDelegations(agent.id, true);
  }
  const team = createTeamAccess(ctx, { assertAuthorized, isArchived, isOrdinaryHeader, isOrdinaryLiveAgent, bridgeError });
  const fields = e => e.memberId ? { memberId: e.memberId, target: e.target, teamId: e.teamId } : {};
  const exact = (a, b) => a.sessionId === b.sessionId && a.memberId === b.memberId && a.teamId === b.teamId && a.target === b.target;
  const holds = new Set();
  const held = (id, approval = false) => [...holds].some(h => (!h.id || h.id === id) && (!h.approvalOnly || approval));
  function holdTeam(id, approvalOnly = false) {
    const token = { id, approvalOnly }; holds.add(token);
    if (approvalOnly) releaseInteractions(id, true);
    else releaseMembers(id, 'Team permission changing');
    return () => holds.delete(token);
  }
  const teamScope = a => { const s = team.scope(a); return s && !held(s.sessionId) ? s : null; };
  const checkTeamScope = (s, options) => !!s && !held(s.sessionId) && team.check(s, options);
  function assertScope(s) {
    assertAuthorized(s.sessionId);
    if (s.memberId && !checkTeamScope(s)) throw bridgeError('FORBIDDEN', 'Team member identity changed', 403);
  }
  function interactionScope(agent) {
    const id = agent?.session?.id;
    const s = id && isOrdinaryLiveAgent(agent, id) ? { sessionId: id } : team.scope(agent);
    return !closed && s && (!s.memberId || !held(s.sessionId, true)) && store.isEnabled() && !isArchived(s.sessionId) && store.isApprovalAllowed(s.sessionId) ? s : null;
  }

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

  function checkSendBinding(sessionId, peer, signal, claimed = false) {
    assertAuthorized(sessionId);
    if (held(sessionId)) throw bridgeError('FORBIDDEN', 'Session authorization changing', 403);
    signal?.throwIfAborted();
    const boundTo = store.getBinding(sessionId);
    assertCompatibleBinding(boundTo, peer);
    if (claimed && peer && !boundTo) throw bridgeError('CONFLICT', 'Session binding changed before delivery', 409);
  }

  function claimSendBinding(sessionId, peer, signal, validate) {
    return store.setSessionBinding(sessionId, peer, { forSend: true, validate: () => {
      checkSendBinding(sessionId, peer, signal);
      validate?.();
    }, onBindingChanged: next => cancelIncompatibleTeamSends(sessionId, next) });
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
    try { onPending?.({ ...pendingEvent(type, entry), ...fields(entry) }); } catch { /* observers cannot decide requests */ }
  }

  function removePending(table, type, id) {
    const entry = table.get(id);
    if (!entry || !table.delete(id)) return;
    try { onSettled?.({ type, sessionId: entry.sessionId, ...fields(entry), id }); } catch { /* never affect the waterfall */ }
  }

  function publicApprovalsFor(sessionId, scope = { sessionId }) {
    const list = [];
    for (const entry of pendingApprovals.values()) {
      if (exact(entry, scope)) {
        list.push({
          ...fields(entry),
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

  function publicQuestionsFor(sessionId, scope = { sessionId }) {
    const list = [];
    for (const entry of pendingQuestions.values()) {
      if (exact(entry, scope)) {
        list.push({
          ...fields(entry),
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

  function releaseInteractions(sessionId, memberOnly = false) {
    for (const [table, type] of [[pendingApprovals, 'approvalRequest'], [pendingQuestions, 'questionRequest']]) {
      for (const [key, entry] of table) {
        if ((!memberOnly || entry.memberId) && (!sessionId || entry.sessionId === sessionId || entry.memberId === sessionId)) {
          removePending(table, type, key);
          entry.detachExternal();
        }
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
    const cached = freshSessionList();
    let match = (cached ?? await readSessionList(signal)).get(sessionId);
    if (cached && !match) match = (await readSessionList(signal, true)).get(sessionId);
    signal?.throwIfAborted();
    if (isArchived(sessionId) || !match || !isOrdinaryHeader(match.header, sessionId)) {
      throw bridgeError('FORBIDDEN', 'Session not found or is not an ordinary session', 403);
    }
    const current = ctx.agents?.get?.(sessionId);
    if (current && !isOrdinaryLiveAgent(current, sessionId)) {
      throw bridgeError('FORBIDDEN', 'Only ordinary root sessions can be authorized', 403);
    }
    return { sessionId, live: Boolean(current ?? match.live), header: current?.session.header ?? match.header };
  }

  function freshSessionList() {
    const age = now() - sessionList?.at;
    return age >= 0 && age < SESSION_LIST_TTL_MS ? sessionList.records : undefined;
  }

  function readSessionList(signal, refresh = false) {
    signal?.throwIfAborted();
    if (closed) throw bridgeError('BRIDGE_DISABLED', 'External session bridge is disabled', 503);
    const cached = !refresh && freshSessionList();
    if (cached) return cached;
    return sharedRead(reads, SESSION_LIST_KEY, signal, async readSignal => {
      const byId = new Map();
      for (const record of await ctx.sessionQuery.listSessions(readSignal)) {
        const id = record?.header?.id;
        if (typeof id !== 'string' || !id) continue;
        const prev = byId.get(id);
        if (!prev || (record.live && !prev.live)) byId.set(id, { header: record.header, live: record.live });
      }
      return byId;
    }, records => { sessionList = { at: now(), records }; });
  }

  function titleEligible(id) {
    const live = ctx.agents?.get?.(id);
    return !closed && store.isAuthorized(id) && !isArchived(id) && (!live || isOrdinaryLiveAgent(live, id));
  }

  function readCachedTitle(sessionId, header) {
    try {
      const projections = ctx.get?.('sessionProjections') ?? ctx.sessionProjections;
      if (!projections) return undefined;
      const liveSession = ctx.agents?.get?.(sessionId)?.session;
      if (liveSession && typeof projections.getProjections === 'function') {
        const snap = projections.getProjections(liveSession, ['title']);
        if (snap && !snap.error && snap.values && Object.hasOwn(snap.values, 'title')) {
          return typeof snap.values.title === 'string' ? snap.values.title.trim() || null : null;
        }
      }
      if (header && typeof projections.getProjectionsFromCache === 'function') {
        const snap = projections.getProjectionsFromCache(header, ['title'], { acceptLowerFormatVersion: true });
        if (snap && !snap.error && snap.values && Object.hasOwn(snap.values, 'title')) {
          return typeof snap.values.title === 'string' ? snap.values.title.trim() || null : null;
        }
      }
    } catch { /* fall back to sessionQuery */ }
    return undefined;
  }

  // Redact before bounding either presentation; the notification limit has its own secret lookahead.
  const titleViews = value => ({ display: safeText(value, 200) || null, notice: safeText(value, 128) || null });
  function cachedTitle(id) {
    return titleEligible(id) ? titles.get(id)?.display ?? null : null;
  }

  async function readTitleSafe(id, signal, header, batch) {
    signal?.throwIfAborted();
    if (!titleEligible(id) || (header && !isOrdinaryHeader(header, id))) return null;
    if (titles.has(id)) return titles.get(id)?.notice ?? null;
    const wasCold = !ctx.agents?.get?.(id);
    const projected = readCachedTitle(id, header);
    if (projected !== undefined) {
      const title = titleViews(projected);
      if (title.display || wasCold) {
        titles.set(id, title);
        invalidateRead(id);
      }
      return title.notice;
    }
    if (batch && !reads.has(id)) batch.push(id);
    try {
      await sharedRead(reads, id, signal, async readSignal => {
        if (batch) {
          // Each ID owns a share of the batch, so invalidating one title cannot cancel its siblings.
          const results = await sharedRead(reads, batch, readSignal, async batchSignal => {
            try {
              const rows = await ctx.sessionQuery.readTitleSnapshots(batch, batchSignal);
              if (Array.isArray(rows)) return new Map(rows.map(row => [row?.sessionId, row]));
            } catch { batchSignal.throwIfAborted(); }
          }, () => {});
          if (results) {
            const entry = results.get(id);
            if (entry?.status !== 'fulfilled' || (entry.value?.session && !isOrdinaryHeader(entry.value.session, id))) return null;
            const value = entry.value?.title?.title;
            return titleViews(typeof value === 'string' ? value.trim() : null);
          }
        }
        if (typeof ctx.sessionQuery?.readTitle !== 'function') return null;
        const result = await ctx.sessionQuery.readTitle(id, readSignal);
        return titleViews(typeof result?.title === 'string' ? result.title.trim() : null);
      }, title => {
        if (title && titleEligible(id) && (title.display || (wasCold && !ctx.agents?.get?.(id)))) titles.set(id, title);
      });
    } catch { signal?.throwIfAborted(); }
    signal?.throwIfAborted();
    return titleEligible(id) ? titles.get(id)?.notice ?? null : null;
  }

  async function readTitlesSafe(items, signal) {
    let records;
    try {
      const projections = ctx.get?.('sessionProjections') ?? ctx.sessionProjections;
      if (typeof projections?.getProjectionsFromCache === 'function' &&
          items.some(({ sessionId, header }) => !header && !titles.has(sessionId) && titleEligible(sessionId))) {
        records = await readSessionList(signal);
      }
    } catch { signal?.throwIfAborted(); }
    const batch = typeof ctx.sessionQuery?.readTitleSnapshots === 'function' ? [] : null;
    await Promise.all(items.map(({ sessionId, header }) =>
      readTitleSafe(sessionId, signal, header ?? records?.get(sessionId)?.header, batch)));
    return new Map(items.map(({ sessionId }) => [sessionId, cachedTitle(sessionId)]));
  }

  function sessionStatusOf(sessionId, liveAgent, scope) {
    if (publicApprovalsFor(sessionId, scope).length > 0) return 'waiting_approval';
    if (publicQuestionsFor(sessionId, scope).length > 0) return 'waiting_question';
    if (liveAgent) return liveAgent.status === 'running' ? 'running' : 'idle';
    return 'persisted';
  }

  async function listAuthorizedSessions(signal) {
    assertEnabled();
    const ids = store.authorizedSessionIds();
    const push = () => pushSummary?.() ?? { enabled: store.getPushConfig().enabled, mode: store.getPushConfig().mode, relays: [] };
    if (ids.length === 0) return { sessions: [], push: push() };
    const byId = await readSessionList(signal);
    const eligible = id => {
      const live = ctx.agents?.get?.(id);
      return titleEligible(id) && (live || isOrdinaryHeader(byId.get(id)?.header, id));
    };
    assertEnabled();
    await readTitlesSafe(ids.filter(eligible).map(sessionId => ({
      sessionId, header: ctx.agents?.get?.(sessionId)?.session?.header ?? byId.get(sessionId)?.header,
    })), signal);
    signal?.throwIfAborted();
    assertEnabled();
    const sessions = [];
    for (const sessionId of ids) {
      if (!eligible(sessionId)) continue;
      const auth = store.getAuthorization(sessionId);
      const liveAgent = ctx.agents?.get?.(sessionId);
      const record = byId.get(sessionId);
      const header = liveAgent?.session?.header ?? record?.header;
      const events = typeof liveAgent?.session?.snapshotEvents === 'function'
        ? liveAgent.session.snapshotEvents()
        : null;
      const latestSeq = events && events.length > 0 ? (events[events.length - 1]?.seq ?? -1) : null;
      sessions.push({
        sessionId,
        cwd: header?.cwd ?? null,
        status: sessionStatusOf(sessionId, liveAgent),
        live: Boolean(liveAgent),
        ...(liveAgent ? { hasTeam: await team.hasTeam(sessionId, signal) } : {}),
        latestSeq,
        allowApproval: auth?.allowApproval === true,
        authorizedAt: auth?.authorizedAt ?? null,
        pendingApprovals: publicApprovalsFor(sessionId),
        pendingQuestions: publicQuestionsFor(sessionId),
      });
    }
    assertEnabled();
    return { sessions: sessions.filter(row => eligible(row.sessionId))
      .map(row => ({ ...row, title: cachedTitle(row.sessionId),
        ...(describePush?.(row.sessionId) ?? { pushEnabled: false, recentPeers: [] }), boundTo: store.getBinding(row.sessionId) })), push: push() };
  }

  // Optional Cordis services: a missing provider must not disable unrelated RPCs.
  function modelLlm() {
    let llm;
    try { llm = ctx.get?.('llm') ?? ctx.llm; } catch { throw modelUnavailable(); }
    if (typeof llm?.listProviders !== 'function' || typeof llm.listModels !== 'function') throw modelUnavailable();
    return llm;
  }

  async function modelCatalog(llm, provider, signal) {
    const check = () => checkModelRequest(signal);
    check();
    let providers;
    try {
      providers = llm.listProviders().filter(p => provider === undefined || p.id === provider)
        .map(({ id, displayName, name }) => {
          if (!validModelId(id)) throw modelUnavailable();
          return { id, displayName: typeof displayName === 'string' ? displayName : typeof name === 'string' ? name : id };
        });
    } catch { throw modelUnavailable(); }
    if (provider !== undefined && !providers.length) throw bridgeError('NOT_FOUND', 'Unknown model provider', 404);
    const strings = list => Array.isArray(list) ? list.filter(s => typeof s === 'string') : [];
    const available = [];
    for (const row of providers) {
      let models;
      try { models = await llm.listModels(row.id); }
      catch { check(); continue; }
      check();
      row.models = await Promise.all(models.map(async model => {
        check();
        const { id, name } = model;
        if (!validModelId(id)) throw modelUnavailable();
        let resolved;
        if (typeof llm.resolveModelInfo === 'function') {
          try { resolved = await llm.resolveModelInfo(row.id, id, signal); }
          catch { /* The advertised model remains usable without richer metadata. */ }
          check();
        }
        const efforts = resolved?.reasoning?.efforts;
        const ids = Array.isArray(efforts) ? efforts.map(e => e?.id).filter(validModelId) : [];
        const contextWindow = resolved?.context?.contextWindow;
        const maxTokens = resolved?.defaultMaxTokens;
        return { id, name: typeof name === 'string' ? name : id,
          reasoningEfforts: ids.length ? ids : strings(model.reasoningEfforts),
          contextWindow: Number.isFinite(contextWindow) ? contextWindow : Number.isFinite(model.contextWindow) ? model.contextWindow : null,
          maxTokens: Number.isFinite(maxTokens) ? maxTokens : Number.isFinite(model.maxTokens) ? model.maxTokens : null,
          input: strings(resolved?.inputModalities ?? model.input ?? model.inputModalities) };
      }));
      check();
      available.push(row);
    }
    if (providers.length && !available.length) throw modelUnavailable();
    return { providers: available };
  }

  async function readColdModel(scope, signal, check) {
    const id = scope.memberId ?? scope.sessionId;
    let obs;
    try { obs = await ctx.sessionQuery.observeSession(id, { signal, projectionMode: 'all' }); }
    catch { check(); throw modelUnavailable(); }
    try {
      check();
      if (scope.memberId ? !teamHeader(obs.header, scope) || obs.source !== 'prepared' : !isOrdinaryHeader(obs.header, id)) {
        throw bridgeError('FORBIDDEN', 'Invalid model session identity', 403);
      }
      const view = obs.projections?.values?.modelSelection;
      if (!view || !Object.hasOwn(view, 'next')) throw modelUnavailable();
      return modelStatus(null, view);
    } finally { obs[Symbol.dispose]?.(); }
  }

  function modelStatus(agent, cold) {
    let view = cold;
    if (agent) {
      try {
        const projections = ctx.get?.('sessionProjections') ?? ctx.sessionProjections;
        view = projections?.snapshot(agent.session)?.values?.modelSelection;
      } catch { /* Optional live history; current() remains authoritative. */ }
    }
    try {
      const selection = agent ? currentSelection(agent) : selectionOf(view.next);
      const lastUsed = selectionOf(view?.lastUsed ?? null);
      const pending = typeof view?.pending === 'boolean' ? view.pending : view?.next != null && !sameSelection(selection, lastUsed);
      return { selection, lastUsed, pending };
    } catch { throw modelUnavailable(); }
  }

  const modelLifetime = new AbortController();
  let modelQueue = Promise.resolve();
  function checkModelRequest(signal) {
    assertEnabled();
    if (signal.aborted) throw bridgeError('ABORTED', 'Model request cancelled', 499);
  }

  async function validateModel(next, signal, check) {
    const llm = modelLlm();
    if (typeof llm?.resolveCallConfig !== 'function') throw modelUnavailable();
    check();
    if (!llm.listProviders().some(p => p.id === next.provider)) throw bridgeError('NOT_FOUND', 'Unknown model provider', 404);
    let models;
    try { models = await llm.listModels(next.provider); }
    catch { check(); throw modelUnavailable(); }
    check();
    if (!models.some(m => m.id === next.model)) throw bridgeError('NOT_FOUND', 'Unknown model', 404);
    try { await llm.resolveCallConfig({ ...next }, signal); }
    catch { check(); throw bridgeError('INVALID_REQUEST', 'Model selection rejected'); }
    check();
    // Older adapters echo unsupported tiers in resolveCallConfig without enforcing them.
    if (next.serviceTier) {
      let info;
      try { info = await llm.resolveModelInfo?.(next.provider, next.model, signal); }
      catch { check(); throw modelUnavailable(); }
      check();
      if (!Array.isArray(info?.serviceTiers) || !info.serviceTiers.includes(next.serviceTier)) {
        throw bridgeError('INVALID_REQUEST', 'Unsupported model service tier');
      }
    }
  }

  // Both MCP entry points share native admission, cold maintenance and the durability barrier.
  async function selectMemberModel({ teams, lead, scope: s }, selection, signal, action, callerConversationId) {
    assertScope(s);
    signal?.throwIfAborted();
    if (typeof teams.selectModel !== 'function') throw bridgeError('TEAM_UNAVAILABLE', 'Member selection unavailable', 503);
    if (ctx.agents.get(s.sessionId) !== lead) throw bridgeError('FORBIDDEN', 'Team Lead changed', 403);
    chargeRate(s.sessionId);
    const pending = { scope: s, abort: new AbortController(), callerConversationId };
    selections.add(pending);
    const cancel = signal ? AbortSignal.any([signal, pending.abort.signal]) : pending.abort.signal;
    let ok = false;
    try {
      const saved = await teams.selectModel(s.memberId, { ...selection }, { kind: 'ancestor', agent: lead }, cancel);
      const binding = callerConversationId && store.getBinding(s.sessionId);
      if (cancel.aborted || ctx.agents.get(s.sessionId) !== lead || !checkTeamScope(s, { allowColdRoster: true }) ||
          (binding && binding.conversationId !== callerConversationId) || modelFields.some(key => saved?.[key] !== selection[key])) {
        throw bridgeError('PERSISTENCE_UNCONFIRMED', 'Selection not confirmed', 502);
      }
      ok = true;
    } catch (error) {
      const code = error?.code;
      if (cancel.aborted || error?.name === 'AbortError' || ['ABORTED', 'CANCELLED', 'PERSISTENCE_UNCONFIRMED'].includes(code)) {
        throw bridgeError('UNAVAILABLE', 'Model selection not confirmed; check team_status before retrying', 502);
      }
      if (code === 'UNAUTHORIZED') throw bridgeError('FORBIDDEN', 'Member selection denied', 403);
      if (error?.name === 'LlmError' || ['INVALID_REQUEST', 'INVALID_CONFIG', 'UNKNOWN_MODEL', 'NOT_FOUND',
        'NO_ADAPTER', 'LLM_PROVIDER_NOT_FOUND', 'UNSUPPORTED_REASONING_EFFORT', 'MODEL_ROUTE_NOT_ALLOWED'].includes(code)) {
        throw bridgeError('INVALID_REQUEST', 'Invalid model selection', 400);
      }
      throw bridgeError('TEAM_UNAVAILABLE', 'Member selection unavailable', 503);
    } finally {
      selections.delete(pending);
      store.recordAudit({ action, sessionId: s.sessionId, ok, ...(action === 'session_model_set' && { detail: s.target }) });
    }
  }

  function queueModel(run) {
    const result = modelQueue.then(run);
    modelQueue = result.catch(() => {});
    return result;
  }

  function sessionModel({ sessionId, target, next, expected, wake, callerConversationId }, signal) {
    function admit() {
      checkModelRequest(signal);
      assertAuthorized(sessionId);
      if (held(sessionId)) throw bridgeError('FORBIDDEN', 'Session authorization changing', 403);
      if (next && callerConversationId) {
        const boundTo = store.getBinding(sessionId);
        try { assertCompatibleBinding(boundTo, { conversationId: callerConversationId }); }
        catch (error) { bridgeErrors.add(error); throw error; }
      }
    }
    admit();
    async function run() {
      admit();
      const binding = target ? await team.resolve(sessionId, target, signal) : null;
      const scope = binding?.scope ?? { sessionId };
      const id = scope.memberId ?? sessionId;
      const address = target ? { sessionId, target, memberId: id } : { sessionId };
      const start = binding ? binding.agent : ctx.agents.get(id);
      function check(agent) {
        admit();
        if (ctx.agents.get(id) !== agent || (binding ? ctx.agents.get(sessionId) !== binding.lead || !checkTeamScope(scope)
          : agent && !isOrdinaryLiveAgent(agent, id))) throw bridgeError('FORBIDDEN', 'Model session identity changed', 403);
      }
      const unchanged = () => check(start);
      unchanged();
      if (!next) {
        const state = start ? modelStatus(start) : await readColdModel(scope, signal, unchanged);
        unchanged();
        return { ...address, live: !!start, status: sessionStatusOf(sessionId, start, scope), ...state, requiresWake: !start };
      }

      function compare(selection) {
        if (expected === undefined) expected = selection;
        else if (!sameSelection(selection, expected)) throw bridgeError('CONFLICT', 'Model selection changed; read status again', 409);
      }
      if (start) compare(currentSelection(start));
      else {
        if (!binding) {
          // An authorized ID alone is not proof that a resumable ordinary session exists.
          let records;
          try { records = await ctx.sessionQuery.listSessions(signal); } catch { unchanged(); throw modelUnavailable(); }
          unchanged();
          const record = records.find(r => r?.header?.id === sessionId);
          if (!record || record.live || record.persisted === false) throw bridgeError('NOT_FOUND', 'Persisted ordinary session not found', 404);
          if (!isOrdinaryHeader(record.header, sessionId)) throw bridgeError('FORBIDDEN', 'Not an ordinary session', 403);
        }
        if (!wake) throw bridgeError(target ? 'MEMBER_COLD' : 'SESSION_COLD', 'Explicit wake:true required', 409);
        if (expected !== undefined) {
          compare((await readColdModel(scope, signal, unchanged)).selection);
          unchanged();
        }
      }
      await validateModel(next, signal, unchanged);
      unchanged();
      if (binding) {
        // The native API has no expectedSelection: recheck immediately before admission.
        if (start) compare(currentSelection(start));
        else if (expected !== undefined) {
          compare((await readColdModel(scope, signal, unchanged)).selection);
          unchanged();
        }
        await selectMemberModel(binding, next, signal, 'session_model_set', callerConversationId);
      } else {
        let sessions;
        try { sessions = ctx.get?.('sessions') ?? ctx.sessions; } catch { throw modelUnavailable(); }
        if (typeof sessions?.flush !== 'function') throw modelUnavailable();
        let agent = start;
        if (!agent) {
          // Unlike message delivery, restoring a model must never claim a binding.
          let resolved;
          if (typeof ctx.sessionController?.resolveAgent !== 'function') throw modelUnavailable();
          try { resolved = await ctx.sessionController.resolveAgent(sessionId); } catch { /* mask host details */ }
          admit();
          if (!resolved?.agent || resolved.error) throw bridgeError('UNAVAILABLE', 'Session wake failed', 502);
          agent = resolved.agent;
          check(agent);
          compare(currentSelection(agent));
          await validateModel(next, signal, () => check(agent));
          check(agent);
        }
        if (typeof agent.model?.select !== 'function') throw modelUnavailable();
        // No await between the final identity/CAS check and the synchronous append.
        compare(currentSelection(agent));
        try { agent.model.select({ ...next }); }
        catch { throw bridgeError('UNAVAILABLE', 'Model selection failed', 502); }
        if (!sameSelection(currentSelection(agent), next)) throw bridgeError('UNAVAILABLE', 'Model selection not retained; inspect status', 502);
        let saved = false;
        try { saved = await sessions.flush(agent.session) === true; }
        catch { /* The selection may already have been appended. Never retry or roll back. */ }
        store.recordAudit({ action: 'session_model_set', sessionId, ok: saved, detail: 'root' });
        if (!saved) throw bridgeError('UNAVAILABLE', 'Model selected but persistence unconfirmed; inspect status before retrying', 502);
        check(agent);
      }
      return { applied: true, saved: true, ...address, selection: next, effective: 'next-unprepared-model-step',
        woke: !start, changedGlobalDefault: false };
    }
    return next ? queueModel(run) : run();
  }

  async function resolveAuthorizedAgent(sessionId, signal, peer) {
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
    // The claim must win before cold restoration, not just before delivery.
    await claimSendBinding(sessionId, peer, signal);
    checkSendBinding(sessionId, peer, signal, true);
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
    if (held(sessionId)) throw bridgeError('FORBIDDEN', 'Session authorization changing', 403);
    if (typeof text !== 'string' || !text.trim() || text.length > MAX_MESSAGE_LENGTH) {
      throw bridgeError('INVALID_REQUEST', `text must be non-empty and at most ${MAX_MESSAGE_LENGTH} characters`, 400);
    }
    if (mode !== 'steer' && mode !== 'followup') {
      throw bridgeError('INVALID_REQUEST', 'mode must be "steer" or "followup"', 400);
    }
    const peer = replyAddress(replyTo);
    checkSendBinding(sessionId, peer, signal);
    const key = JSON.stringify([sessionId, peer?.conversationId ?? null, requestId]);
    const duplicate = checkIdempotency(key, requestId);
    if (duplicate) return duplicateReceipt(sessionId, duplicate);

    const target = await resolveAuthorizedAgent(sessionId, signal, peer);
    checkSendBinding(sessionId, peer, signal);
    const concurrent = checkIdempotency(key, requestId);
    if (concurrent) return duplicateReceipt(sessionId, concurrent);
    if (typeof target.steer !== 'function' || typeof target.followup !== 'function') {
      throw bridgeError('UNAVAILABLE', 'Target agent does not expose steer/followup', 502);
    }

    await readTitleSafe(sessionId, signal);
    const validateTarget = () => {
      if (ctx.agents.get(sessionId) !== target || !isOrdinaryLiveAgent(target, sessionId)) throw bridgeError('FORBIDDEN', 'Session identity changed', 403);
    };
    await claimSendBinding(sessionId, peer, signal, validateTarget);
    checkSendBinding(sessionId, peer, signal, true);
    validateTarget();
    const latest = checkIdempotency(key, requestId);
    if (latest) return duplicateReceipt(sessionId, latest);
    const beforeSeq = Number.isSafeInteger(target.session.seq) ? target.session.seq - 1 : target.session.snapshotEvents?.().at(-1)?.seq ?? -1;
    const sessionTitle = titles.get(sessionId)?.notice ?? null;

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
    const sentAt = now(), meta = peer ? pushMeta({ sessionId, peer }) : { pushEnabled: false, relayOnline: 0 };
    const row = peer ? dispatches.add({ sessionId, messageId: message.id, sessionTitle, peer,
      surface: peer.surface ?? 'app', sentAt, pushEnabled: meta.pushEnabled }) : null;
    if (row) { row.beforeSeq = beforeSeq; row.requestId = requestId; }
    try {
      if (mode === 'steer') target.steer(message);
      else target.followup(message);
    } catch (error) {
      if (row) dispatches.update(row, 'failed', 'SEND_FAILED');
      throw error;
    }

    const result = {
      accepted: true,
      sessionId,
      mode,
      wasRunning,
      messageId: message.id,
      beforeSeq,
      ...receiptMeta(row, { sessionTitle, ...meta, sentAt, dispatchState: 'push_disabled' }),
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

  async function readRecent({ sessionId, sinceSeq = -1, maxMessages = 10, maxChars = 16_000, signal } = {}, scope = { sessionId }, observedEvents) {
    assertScope(scope);
    if (!Number.isSafeInteger(sinceSeq) || sinceSeq < -1) {
      throw bridgeError('INVALID_REQUEST', 'sinceSeq must be an integer >= -1', 400);
    }
    const id = scope.memberId ?? sessionId;
    const live = ctx.agents?.get?.(id);
    let events;
    if (observedEvents) {
      events = observedEvents;
    } else if (live && (scope.memberId ? exact(team.scope(live) ?? {}, scope) : isOrdinaryLiveAgent(live, id)) && typeof live.session?.snapshotEvents === 'function') {
      events = live.session.snapshotEvents(scope.memberId ? live.session.inheritedEventCount ?? 0 : undefined);
    } else if (typeof ctx.sessionQuery?.observeSession === 'function') {
      const obs = await ctx.sessionQuery.observeSession(id, { signal, projectionMode: 'none' });
      try {
        assertScope(scope);
        if (scope.memberId ? (!teamHeader(obs.header, scope) || (obs.source !== 'prepared' && !exact(teamScope(ctx.agents.get(id)) ?? {}, scope))) : !isOrdinaryHeader(obs.header, id)) {
          throw bridgeError('FORBIDDEN', 'Session is not an ordinary session', 403);
        }
        events = obs.events ?? obs.snapshotEvents?.();
        if (!Array.isArray(events)) throw bridgeError('UNAVAILABLE', 'Session observation does not expose events', 502);
        if (scope.memberId && obs.inheritedEventCount) events = events.slice(obs.inheritedEventCount);
      } finally {
        obs[Symbol.dispose]?.();
      }
    } else {
      throw bridgeError('UNAVAILABLE', 'Session observation unavailable', 502);
    }
    assertScope(scope);
    const summary = summarizeEvents(events, { sinceSeq, maxMessages, maxChars });
    return {
      ...scope,
      status: sessionStatusOf(sessionId, live, scope),
      ...summary,
      pendingApprovals: publicApprovalsFor(sessionId, scope),
      pendingQuestions: publicQuestionsFor(sessionId, scope),
    };
  }

  async function waitTurn({ sessionId, sinceSeq = -1, timeoutMs = DEFAULT_WAIT_MS, signal, messageId } = {}, scope = { sessionId }, observedEvents) {
    assertScope(scope);
    const id = scope.memberId ?? sessionId;
    if (!Number.isSafeInteger(sinceSeq) || sinceSeq < -1) {
      throw bridgeError('INVALID_REQUEST', 'sinceSeq must be an integer >= -1', 400);
    }
    const boundedMs = Number.isSafeInteger(timeoutMs) && timeoutMs > 0
      ? Math.min(timeoutMs, MAX_WAIT_MS)
      : DEFAULT_WAIT_MS;

    const message = scope.memberId ? messageId : undefined;
    if (message !== undefined && !validRequestId(message)) throw bridgeError('INVALID_REQUEST', 'Invalid messageId');
    const live = ctx.agents.get(id);
    const memberEvents = a => a?.session?.snapshotEvents?.(a.session.inheritedEventCount ?? 0) ?? [];
    const history = observedEvents ?? (scope.memberId ? memberEvents(live) : isOrdinaryLiveAgent(live, id) ? live.session.snapshotEvents?.() ?? [] : []);
    const admitted = events => {
      const i = events.findIndex(e => e.type === 'user/message' && e.surfaceOp === 'append' && e.seq > sinceSeq && e.data?.id === message);
      if (i >= 0) return { ended: events.find((e, n) => n > i && e.type === 'turn/end') };
      const failed = failedClaims.get(claimKey(id, message));
      if (!failed || failed.seq <= sinceSeq || !exact(failed.scope, scope)) return null;
      const ended = events.find(e => e.type === 'turn/end' && e.seq === failed.seq && e.data?.turn === failed.turn &&
        ['error', 'blocked', 'aborted'].includes(e.data?.reason?.kind));
      return ended ? { ended } : null;
    };
    const matching = message ? admitted(history) : null;
    // A pending request in a later turn cannot replace this send's terminal result.
    if (!message || (matching && !matching.ended)) {
      const approvals = publicApprovalsFor(sessionId, scope), questions = publicQuestionsFor(sessionId, scope);
      if (approvals.length) return { event: 'approval_pending', ...scope, status: 'waiting_approval', pendingApprovals: approvals };
      if (questions.length) return { event: 'question_pending', ...scope, status: 'waiting_question', pendingQuestions: questions };
    }
    const snapshot = message ? (matching?.ended ? [matching.ended] : []) :
      (scope.memberId || isOrdinaryLiveAgent(live, id) ? history : []);
    const snap = summarizeEvents(snapshot, { sinceSeq, maxMessages: 5 });
    if (snap.lastTurnEnd && snap.lastTurnEnd.seq > sinceSeq && (message || live?.status !== 'running')) {
      return { event: 'turn_end', ...scope, status: sessionStatusOf(sessionId, live, scope), turnEnd: snap.lastTurnEnd, latestSeq: snap.latestSeq };
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      let timer;
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        const set = waiters.get(id);
        if (set) {
          set.delete(waiter);
          if (set.size === 0) waiters.delete(id);
        }
      };
      const done = (value) => {
        if (settled) return;
        try { assertScope(scope); } catch (e) { return fail(e); }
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
        scope,
        notify(payload) {
          if (payload.event === 'turn_end' && typeof payload.turnEnd?.seq === 'number' && payload.turnEnd.seq <= sinceSeq) {
            return;
          }
          if (!exact(payload, scope)) return;
          if (message) {
            const match = admitted(memberEvents(ctx.agents.get(id)));
            if (!match || (payload.event === 'turn_end' ? match.ended?.seq !== payload.turnEnd.seq : match.ended)) return;
          }
          done(payload);
        },
        cancel(reason) {
          fail(bridgeError('FORBIDDEN', reason, 403));
        },
      };
      if (signal?.aborted) return onAbort();
      signal?.addEventListener('abort', onAbort, { once: true });
      let set = waiters.get(id);
      if (!set) {
        set = new Set();
        waiters.set(id, set);
      }
      set.add(waiter);
      timer = setTimeout(() => {
        const current = ctx.agents?.get?.(id);
        const match = message ? admitted(memberEvents(current)) : null;
        const showPending = !message || (match && !match.ended);
        done({
          event: 'timeout',
          ...scope,
          status: sessionStatusOf(sessionId, current, scope),
          pendingApprovals: showPending ? publicApprovalsFor(sessionId, scope) : [],
          pendingQuestions: showPending ? publicQuestionsFor(sessionId, scope) : [],
        });
      }, boundedMs);
      timer.unref?.();
    });
  }

  function callNextWithSignal(request, next, origSignal, uiSignal) {
    // dsh-api-remotes queues the raw request and dsh-api-gateway reads request.signal
    // on a later microtask, so keep the combined signal installed until next() settles.
    const origDesc = Object.getOwnPropertyDescriptor(request, 'signal');
    const canSwap = origDesc
      ? Object.hasOwn(origDesc, 'value') && origDesc.writable === true
      : Object.isExtensible(request);
    let combined;
    let swapped = false;
    const restore = () => {
      if (!swapped) return;
      swapped = false;
      try {
        if (request.signal !== combined) return;
        if (origDesc) Object.defineProperty(request, 'signal', origDesc);
        else delete request.signal;
      } catch { /* ignore if downstream froze request */ }
    };
    if (canSwap) {
      combined = origSignal ? AbortSignal.any([origSignal, uiSignal]) : uiSignal;
      try {
        if (origDesc) Object.defineProperty(request, 'signal', { ...origDesc, value: combined });
        else Object.defineProperty(request, 'signal', { value: combined, writable: true, enumerable: true, configurable: true });
        swapped = true;
      } catch { /* leave request untouched if non-writable via proxy */ }
    }
    try {
      const raw = next();
      if (raw && (typeof raw === 'object' || typeof raw === 'function') && typeof raw.then === 'function') {
        const uiPromise = Promise.resolve(raw);
        uiPromise.then(restore, restore);
        return uiPromise;
      }
      restore();
      return Promise.resolve(raw);
    } catch (err) {
      restore();
      const rejected = Promise.reject(err);
      rejected.catch(() => {});
      return rejected;
    }
  }

  const handleApprovalRequest = (request, next) => observeInteraction(request, 'approvalWaits', () => runApprovalRequest(request, next));
  function runApprovalRequest(request, next) {
    const agent = request?.agent;
    const scope = interactionScope(agent);
    if (!scope) return next();
    const { sessionId } = scope;

    const approvalId = randomUUID();
    const uiCancel = new AbortController();
    const origSignal = request.signal;
    const uiPromise = callNextWithSignal(request, next, origSignal, uiCancel.signal);

    // A synchronous UI provider can change permissions inside next().
    if (scope.memberId && !exact(interactionScope(agent) ?? {}, scope)) return uiPromise;
    let resolveExternal;
    let externalActive = true;
    let externalSettled = false;
    let uiUnavailable = false;
    const externalPromise = new Promise((resolve) => {
      resolveExternal = resolve;
    });

    const entry = {
      approvalId,
      ...scope,
      toolName: typeof request.toolName === 'string' ? request.toolName : 'unknown',
      callId: typeof request.callId === 'string' ? request.callId : undefined,
      reason: truncateText(typeof request.displayReason === 'string' ? request.displayReason
        : (request.displayReason?.zh ?? request.displayReason?.en ?? request.reason ?? ''), 1000),
      createdAt: now(),
      decide(outcome) {
        if (!externalActive) return false;
        externalActive = false;
        externalSettled = true;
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
    notifyWaiters(scope.memberId ?? sessionId, {
      event: 'approval_pending',
      ...scope,
      status: 'waiting_approval',
      pendingApprovals: publicApprovalsFor(sessionId, scope),
    });

    // If no Desktop UI peer is attached, next() resolves 'unavailable' immediately;
    // keep waiting for MCP rather than failing closed prematurely.
    const uiRace = new Promise((resolve) => {
      uiPromise.then(
        (outcome) => {
          if (externalSettled) return;
          if (outcome === 'unavailable') {
            uiUnavailable = true;
            if (!externalActive) resolve({ source: 'ui', outcome: 'unavailable' });
            return;
          }
          resolve({ source: 'ui', outcome });
        },
        () => {
          if (externalSettled) return;
          uiUnavailable = true;
          if (!externalActive) resolve({ source: 'ui', outcome: 'unavailable' });
        },
      );
    });
    let onOrigAbort;
    const abortRace = origSignal
      ? new Promise((resolve) => {
          if (origSignal.aborted) resolve({ source: 'abort', outcome: 'cancelled' });
          else {
            onOrigAbort = () => resolve({ source: 'abort', outcome: 'cancelled' });
            origSignal.addEventListener('abort', onOrigAbort, { once: true });
          }
        })
      : null;

    const racers = [externalPromise, uiRace, ...(abortRace ? [abortRace] : [])];
    return Promise.race(racers).then((winner) => {
      externalActive = false;
      if (onOrigAbort) origSignal.removeEventListener('abort', onOrigAbort);
      removePending(pendingApprovals, 'approvalRequest', approvalId);
      if (winner.source !== 'ui') {
        uiCancel.abort();
      }
      return winner.outcome;
    });
  }

  function decideApproval({ sessionId, approvalId, decision } = {}, scope = { sessionId }) {
    assertScope(scope);
    if ((scope.memberId && held(sessionId, true)) || !store.isApprovalAllowed(sessionId)) {
      throw bridgeError('FORBIDDEN', 'External approval is disabled for this session', 403);
    }
    if (typeof approvalId !== 'string' || !approvalId) {
      throw bridgeError('INVALID_REQUEST', 'approvalId is required', 400);
    }
    if (decision !== 'allow' && decision !== 'reject') {
      throw bridgeError('INVALID_REQUEST', 'decision must be "allow" or "reject"', 400);
    }
    const entry = pendingApprovals.get(approvalId);
    if (!entry || !exact(entry, scope)) {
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
    return { decided: true, ...scope, approvalId, toolName: entry.toolName, outcome };
  }

  const handleQuestionRequest = (request, next) => observeInteraction(request, 'questionWaits', () => runQuestionRequest(request, next));
  function runQuestionRequest(request, next) {
    const agent = request?.agent;
    const scope = interactionScope(agent);
    if (!scope || !Array.isArray(request.questions)) return next();
    const { sessionId } = scope;

    const questionRequestId = randomUUID();
    const uiCancel = new AbortController();
    const origSignal = request.signal;
    const uiPromise = callNextWithSignal(request, next, origSignal, uiCancel.signal);

    // A synchronous UI provider can change permissions inside next().
    if (scope.memberId && !exact(interactionScope(agent) ?? {}, scope)) return uiPromise;
    let resolveExternal;
    let externalActive = true;
    let externalSettled = false;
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
      ...scope,
      questions: sanitizedQuestions,
      createdAt: now(),
      answer(answers) {
        if (!externalActive) return false;
        const normalized = defaultValidateQuestionAnswers(sanitizedQuestions, answers);
        externalActive = false;
        externalSettled = true;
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
    notifyWaiters(scope.memberId ?? sessionId, {
      event: 'question_pending',
      ...scope,
      status: 'waiting_question',
      pendingQuestions: publicQuestionsFor(sessionId, scope),
    });

    const uiRace = new Promise((resolve) => {
      uiPromise.then(
        (result) => {
          if (externalSettled) return;
          resolve({ source: 'ui', result });
        },
        (error) => {
          if (externalSettled) return;
          if (error?.code === 'NO_PROVIDER') {
            uiNoProvider = error;
            if (!externalActive) resolve({ source: 'ui', error });
            return;
          }
          resolve({ source: 'ui', error });
        },
      );
    });
    let onOrigAbort;
    const abortRace = origSignal
      ? new Promise((resolve) => {
          const makeAbort = () => resolve({ source: 'abort', error: Object.assign(new Error('Question aborted'), { name: 'AbortError' }) });
          if (origSignal.aborted) makeAbort();
          else {
            onOrigAbort = makeAbort;
            origSignal.addEventListener('abort', onOrigAbort, { once: true });
          }
        })
      : null;

    const racers = [externalPromise, uiRace, ...(abortRace ? [abortRace] : [])];
    return Promise.race(racers).then((winner) => {
      externalActive = false;
      if (onOrigAbort) origSignal.removeEventListener('abort', onOrigAbort);
      removePending(pendingQuestions, 'questionRequest', questionRequestId);
      if (winner.source !== 'ui') uiCancel.abort();
      if (winner.error) throw winner.error;
      return winner.result;
    });
  }

  function answerQuestion({ sessionId, questionRequestId, answers } = {}, scope = { sessionId }) {
    assertScope(scope);
    if ((scope.memberId && held(sessionId, true)) || !store.isApprovalAllowed(sessionId)) {
      throw bridgeError('FORBIDDEN', 'External interaction answering is disabled for this session', 403);
    }
    if (typeof questionRequestId !== 'string' || !questionRequestId) {
      throw bridgeError('INVALID_REQUEST', 'questionRequestId is required', 400);
    }
    const entry = pendingQuestions.get(questionRequestId);
    if (!entry || !exact(entry, scope)) {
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
    return { answered: true, ...scope, questionRequestId };
  }

  // A claimed inbox message may be returned without a user/message ever being appended.
  const inboxClaims = new Map(), failedClaims = new Map();
  const claimKey = (id, messageId) => JSON.stringify([id, messageId]);
  function onInboxClaimed(agent, message, turn) {
    if (closed || !Number.isSafeInteger(turn) || turn < 0 || !validRequestId(message?.id) ||
        (message.role !== undefined && message.role !== 'user')) return;
    const scope = teamScope(agent);
    if (!scope) return;
    let current = inboxClaims.get(agent.id);
    if (current && current.turn > turn) return;
    if (!current || current.turn !== turn || !exact(scope, current.scope)) {
      current = { scope, turn, ids: new Set() };
      inboxClaims.set(agent.id, current);
    }
    current.ids.add(message.id);
    const send = verifiedTeamSend(scope, message);
    if (send?.dispatchSpec && !send.accepted) (current.markers ??= new Map()).set(message.id, message.content[1].text);
  }
  function clearClaims(id) {
    for (const claims of [inboxClaims, failedClaims]) {
      for (const [key, { scope }] of claims) {
        if (!id || id === scope.sessionId || id === scope.memberId) claims.delete(key);
      }
    }
  }

  function onSessionEvent(session, event) {
    const id = session?.id;
    const live = id && ctx.agents?.get?.(id);
    if (event?.type === 'session/title' && typeof event.data?.title === 'string' && id &&
        titleEligible(id) && (live ? live.session === session : isOrdinaryHeader(session.header, id))) {
      const title = titleViews(event.data.title.trim());
      if (title.display) {
        titles.set(id, title);
        invalidateRead(id);
      } else forgetTitle(id);
    }
    const scope = live?.session === session ? team.scope(live) : null;
    if (!scope && (!id || !store.isAuthorized(id) || isArchived(id))) return;
    const sessionId = scope?.sessionId ?? id;
    if (scope) {
      const claims = inboxClaims.get(id);
      if (event?.type === 'user/message' && event.surfaceOp === 'append' && validRequestId(event.data?.id)) {
        claims?.ids.delete(event.data.id);
        claims?.markers?.delete(event.data.id);
        failedClaims.delete(claimKey(id, event.data.id));
      }
      if (event?.type === 'turn/start' || event?.type === 'turn/end') inboxClaims.delete(id);
      if (event?.type === 'turn/end' && claims && claims.turn === event.data?.turn && exact(claims.scope, scope) &&
          Number.isSafeInteger(event.seq) && ['error', 'blocked', 'aborted'].includes(event.data?.reason?.kind)) {
        for (const messageId of claims.ids) {
          // A native send can fail before its receipt resolves. Leave its marker intact for returnClaims.
          const send = memberSends.get(claims.markers?.get(messageId));
          if (send?.dispatchSpec && !send.messageId && !send.abort.signal.aborted && send.at + REQUEST_ID_TTL_MS >= now() &&
              event.seq > send.dispatchSpec.beforeSeq && !dispatches.get(sessionId, messageId)) {
            send.messageId = messageId;
            dispatches.add({ ...send.dispatchSpec, messageId });
          }
          const key = claimKey(id, messageId);
          failedClaims.delete(key);
          failedClaims.set(key, { scope, turn: claims.turn, seq: event.seq });
          if (failedClaims.size > 64) failedClaims.delete(failedClaims.keys().next().value);
        }
      }
    }
    if (event?.type === 'turn/end') {
      const turnEnd = {
        seq: event.seq,
        turn: event.data?.turn ?? null,
        kind: event.data?.reason?.kind ?? 'completed',
        error: typeof event.data?.reason?.error?.message === 'string'
          ? truncateText(event.data.reason.error.message, 500)
          : undefined,
      };
      notifyWaiters(id, {
        event: 'turn_end',
        sessionId, ...fields(scope ?? {}),
        status: 'idle',
        turnEnd,
        latestSeq: event.seq,
      });
    }
  }

  // The Team service controls message IDs. A fresh one-shot marker, available only
  // to this dispatch, also identifies a committed message arriving before its receipt.
  const memberSends = new Map();
  const selections = new Set();
  function clearMemberSends(id, { preserveMemberSelections = false } = {}) {
    for (const { scope, abort } of selections) {
      if (!id || scope.sessionId === id || (!preserveMemberSelections && scope.memberId === id)) abort.abort();
    }
    for (const [marker, x] of memberSends) if (!id || x.scope.sessionId === id || x.scope.memberId === id) {
      memberSends.delete(marker); x.abort.abort();
    }
  }
  function cancelIncompatibleTeamSends(sessionId, next) {
    if (delegations.get(sessionId)?.peer.conversationId !== next?.conversationId) clearDelegation(sessionId);
    for (const row of dispatches.forSession(sessionId)) {
      if (!row.memberId && row.peer.conversationId !== next?.conversationId) row.disarmed = true;
    }
    // Native Team delivery may await a cold member; cancel unaccepted stale sends at commit.
    for (const x of memberSends.values()) {
      if (!x.accepted && x.scope.sessionId === sessionId && x.origin?.senderConversationId !== next?.conversationId) x.abort.abort();
    }
    for (const selection of selections) {
      if (selection.scope.sessionId === sessionId && selection.callerConversationId && next &&
          selection.callerConversationId !== next.conversationId) selection.abort.abort();
    }
  }
  function verifiedTeamSend(scope, data) {
    const src = data?.source, blocks = data?.content;
    if (!scope?.memberId || !checkTeamScope(scope) || !validRequestId(data?.id) || data.role !== 'user' ||
      src?.kind !== 'agent-message' || src.form !== 'relay' || src.senderSessionId !== scope.sessionId ||
      !Array.isArray(blocks) || blocks.length !== 3 ||
      blocks[0]?.type !== 'text' || blocks[1]?.type !== 'text' || blocks[2]?.type !== 'text') return null;
    const marker = blocks[1].text, x = memberSends.get(marker);
    if (!x || x.at + REQUEST_ID_TTL_MS < now() || x.consumed || !exact(x.scope, scope) ||
        (x.messageId && x.messageId !== data.id)) return null;
    const leadName = team.leadName(scope);
    if (!leadName || (blocks[0].text !== 'Agent ' + leadName + ' sent a message: ' &&
        blocks[0].text !== 'Team message from ' + leadName + ':')) return null;
    return x;
  }
  function peekTeamOrigin(scope, data) {
    return verifiedTeamSend(scope, data)?.origin ?? null;
  }
  function takeTeamOrigin(scope, data) {
    const x = verifiedTeamSend(scope, data);
    if (!x) return null;
    x.consumed = true; x.messageId = data.id;
    if (x.dispatchSpec) dispatches.add({ ...x.dispatchSpec, messageId: data.id });
    if (x.accepted) memberSends.delete(data.content[1].text);
    return x.origin;
  }
  function validateMemberSend({ text, requestId, replyTo, mode = 'steer' }) {
    if (typeof text !== 'string' || !text.trim() || text.length > MAX_MESSAGE_LENGTH || Buffer.byteLength(text) > MAX_MESSAGE_LENGTH) {
      throw bridgeError('INVALID_REQUEST', 'Invalid member message text');
    }
    if (mode !== 'steer' && mode !== 'followup') throw bridgeError('INVALID_REQUEST', 'Invalid send mode');
    // Raw Agent.followup bypasses private subagent closing/structured-result gates.
    if (mode === 'followup') throw bridgeError('DELIVERY_MODE_UNAVAILABLE', 'Native Team delivery supports steer only', 409);
    if (requestId !== undefined && !validRequestId(requestId)) throw bridgeError('INVALID_REQUEST', 'Invalid requestId');
    return { text, requestId, peer: replyAddress(replyTo), mode };
  }
  async function sendMember({ text, requestId, peer, mode }, { scope, teams, lead, agent }, signal) {
    const validateTarget = () => {
      assertScope(scope);
      if (ctx.agents.get(scope.sessionId) !== lead) throw bridgeError('FORBIDDEN', 'Team Lead changed', 403);
    };
    if (typeof teams.sendMessage !== 'function') throw bridgeError('TEAM_UNAVAILABLE', 'Native Team delivery unavailable', 503);
    await readTitleSafe(scope.sessionId, signal);
    await claimSendBinding(scope.sessionId, peer, signal, validateTarget);
    checkSendBinding(scope.sessionId, peer, signal, true);
    validateTarget();
    const key = JSON.stringify(['team', scope.sessionId, scope.teamId, scope.memberId, scope.target, peer?.conversationId ?? null, requestId]);
    const duplicate = checkIdempotency(key, requestId);
    const unknown = () => bridgeError('DELIVERY_UNKNOWN', 'Team send not confirmed; inspect member before retrying', 502);
    if (duplicate?.unknown) throw unknown();
    if (duplicate) return duplicateReceipt(scope.sessionId, duplicate);
    for (const [marker, x] of memberSends) {
      if (x.accepted && x.at + REQUEST_ID_TTL_MS < now()) memberSends.delete(marker);
      else if (requestId && x.key === key && !x.accepted) throw bridgeError('CONFLICT', 'Identical Team send is in progress', 409);
    }
    if (memberSends.size >= MAX_REQUEST_IDS) throw bridgeError('RATE_LIMITED', 'Too many outstanding member sends', 429);
    chargeRate(scope.sessionId);
    const beforeSeq = Number.isSafeInteger(agent?.session?.seq) ? agent.session.seq - 1 : agent?.session?.snapshotEvents?.().at(-1)?.seq ?? -1;
    const marker = '[External bridge dispatch: ' + randomUUID() + ']';
    const origin = peer ? { kind: MESSAGE_SOURCE_KIND, senderConversationId: peer.conversationId,
      ...(peer.title ? { senderTitle: peer.title } : {}), ...(peer.surface ? { senderSurface: peer.surface } : {}), ...(requestId ? { requestId } : {}) } : null;
    const title = titles.get(scope.sessionId)?.notice;
    const sessionTitle = safeText(title ? title + ' · ' + scope.target : scope.target, 128) || null;
    const sentAt = now(), meta = peer ? pushMeta({ ...scope, peer }) : { pushEnabled: false, relayOnline: 0 };
    const x = { scope, key, at: sentAt, origin, abort: new AbortController() };
    if (peer) x.dispatchSpec = { ...scope, sessionTitle, peer, surface: peer.surface ?? 'app', sentAt, beforeSeq, pushEnabled: meta.pushEnabled };
    memberSends.set(marker, x);
    try {
      const content = [...(peer ? [{ type: 'text', text: marker }] : []), { type: 'text', text: (peer ? peerEnvelope(peer.conversationId) : '[From external MCP]\n\n') + text }];
      const admissionSignal = signal ? AbortSignal.any([signal, x.abort.signal]) : x.abort.signal;
      const messageId = await teams.sendMessage(lead, scope.memberId, content, { signal: admissionSignal });
      if (!validRequestId(messageId) || (x.messageId && x.messageId !== messageId)) throw bridgeError('DELIVERY_UNKNOWN', 'Native receipt could not be correlated', 502);
      if (!checkTeamScope(scope, { allowColdRoster: true }) || x.abort.signal.aborted) throw bridgeError('DELIVERY_UNKNOWN', 'Team authorization changed after admission', 502);
      x.accepted = true; x.messageId = messageId;
      if (!peer || x.consumed) memberSends.delete(marker);
      const row = x.dispatchSpec && dispatches.add({ ...x.dispatchSpec, messageId });
      const result = { accepted: true, ...scope, mode, messageId, beforeSeq,
        ...receiptMeta(row, { sessionTitle, ...meta, sentAt, dispatchState: 'push_disabled' }) };
      rememberIdempotency(key, requestId, result);
      store.recordAudit({ action: 'mcp.team.send', sessionId: scope.sessionId, ok: true, detail: 'chars=' + text.length });
      return result;
    } catch {
      memberSends.delete(marker);
      // An exception after starting native admission is not proof it never committed.
      rememberIdempotency(key, requestId, { unknown: true });
      throw unknown();
    }
  }
  function releaseMembers(id, reason, opts) {
    clearClaims(id);
    releaseInteractions(id, true);
    for (const set of waiters.values()) for (const w of [...set]) if (w.scope.memberId && (!id || w.scope.sessionId === id || w.scope.memberId === id)) w.cancel(reason);
    clearMemberSends(id, opts);
  }
  function release(id, includeRootWaiters, reason) {
    clearClaims(id);
    releaseInteractions(id);
    for (const set of waiters.values()) for (const w of [...set]) {
      if ((w.scope.sessionId === id && (includeRootWaiters || w.scope.memberId)) || w.scope.memberId === id) w.cancel(reason);
    }
    clearMemberSends(id);
  }
  const onSessionRevoked = id => { forgetTitle(id); forgetDelegations(id); dispatches.clear(id); release(id, true, 'Session authorization was revoked'); };
  const onApprovalDisabled = id => releaseInteractions(id);
  function onTeamRosterChanged(id) {
    for (const lead of id ? [id] : store.authorizedSessionIds()) {
      for (const row of dispatches.forSession(lead)) {
        if (row.memberId && row.finishedAt === undefined && !checkTeamScope(row, { allowColdRoster: true })) {
          dispatches.update(row, 'cancelled');
        }
      }
    }
    const scopes = [...memberSends.values(), ...selections].map(x => x.scope);
    for (const set of waiters.values()) for (const w of set) scopes.push(w.scope);
    scopes.push(...pendingQuestions.values(), ...pendingApprovals.values());
    for (const s of scopes) if (s.memberId && (!id || s.sessionId === id) && !checkTeamScope(s)) release(s.memberId, true, 'Team identity changed');
  }
  const onAgentCreated = agent => {
    forgetTitle(agent.id);
    for (const x of memberSends.values()) {
      if (x.scope.memberId !== agent.id) continue;
      const live = teamScope(agent);
      if (!teamHeader(agent.session?.header, x.scope) || (live && !exact(live, x.scope))) {
        release(agent.id, true, 'Invalid restored member');
      }
    }
  };
  const onArchived = ids => { for (const id of ids) { forgetTitle(id); dispatches.clear(id); forgetDelegations(id); releaseMembers(id, 'Session was archived'); } };
  const onAgentDisposed = a => { if (a?.id) { dispatchDisposed(a); releaseMembers(a.id, 'Agent disposed', { preserveMemberSelections: true }); } };

  function onRevokeAll({ preserveTitles = false } = {}) {
    if (!preserveTitles) {
      titles.clear();
      for (const key of reads.keys()) if (key !== SESSION_LIST_KEY) invalidateRead(key);
    }
    dispatches.clear(); delegations.clear(); activeSubagents.clear();
    releaseMembers(undefined, 'All external authorizations were revoked');
    for (const id of [...waiters.keys()]) releaseWaitersForSession(id, 'All external authorizations were revoked');
    for (const entry of pendingApprovals.values()) entry.detachExternal();
    pendingApprovals.clear();
    for (const entry of pendingQuestions.values()) entry.detachExternal();
    pendingQuestions.clear();
  }

  function close() {
    closed = true;
    modelLifetime.abort();
    sessionList = undefined;
    invalidateRead(SESSION_LIST_KEY);
    onRevokeAll();
  }

  async function dispatchRpc(method, params = {}, signal) {
    if (typeof method !== 'string' || !method) {
      throw bridgeError('INVALID_REQUEST', 'method is required', 400);
    }
    if (params !== null && (typeof params !== 'object' || Array.isArray(params))) {
      throw bridgeError('INVALID_REQUEST', 'params must be an object', 400);
    }
    if (method === 'list_models' || method === 'session_model') {
      try {
        const active = signal ? AbortSignal.any([signal, modelLifetime.signal]) : modelLifetime.signal;
        if (method === 'session_model') return await sessionModel(modelRequest(params), active);
        modelKeys(params, ['provider']);
        if (params.provider !== undefined && !validModelId(params.provider)) throw invalidModel();
        checkModelRequest(active);
        return await modelCatalog(modelLlm(), params.provider, active);
      } catch (error) {
        throw bridgeErrors.has(error) ? error : modelUnavailable();
      }
    }
    const input = params ?? {};
    if (method === 'get_dispatch_status') return getDispatchStatus(input);
    if (method === 'team_status') {
      if (held(input.sessionId)) throw bridgeError('FORBIDDEN', 'Team authorization changing', 403);
      const result = await team.status(input.sessionId, signal);
      assertAuthorized(input.sessionId);
      if (held(input.sessionId)) throw bridgeError('FORBIDDEN', 'Team authorization changing', 403);
      for (const m of result.members) {
        const s = { sessionId: result.sessionId, teamId: result.teamId, target: m.target, memberId: m.memberId };
        m.pendingApprovals = publicApprovalsFor(s.sessionId, s); m.pendingQuestions = publicQuestionsFor(s.sessionId, s);
      }
      return result;
    }
    if (method === 'team_read_member' || method === 'team_send_member' || method === 'team_select_model' || input.target !== undefined) {
      if (!['team_read_member', 'team_send_member', 'team_select_model', 'cancel_turn', 'wait_turn', 'decide_approval', 'answer_question'].includes(method)) throw bridgeError('INVALID_REQUEST', 'Unsupported target');
      const admission = () => {
        assertAuthorized(input.sessionId);
        if (held(input.sessionId)) throw bridgeError('FORBIDDEN', 'Team authorization changing', 403);
        signal?.throwIfAborted();
      };
      admission();
      if (!validTarget(input.target)) throw bridgeError('INVALID_REQUEST', 'Invalid teammate target');
      const send = method === 'team_send_member' ? validateMemberSend(input) : null;
      if (send) checkSendBinding(input.sessionId, send.peer, signal);
      if (send && !ctx.agents.get(input.sessionId)) {
        const teams = ctx.get ? ctx.get('subagents') : ctx.subagents;
        if (typeof teams?.sendMessage !== 'function') throw bridgeError('TEAM_UNAVAILABLE', 'Native Team service unavailable', 503);
        await resolveAuthorizedAgent(input.sessionId, signal, send.peer);
      }
      const binding = await team.resolve(input.sessionId, input.target, signal, method === 'team_read_member' || method === 'wait_turn');
      const s = binding.scope;
      assertScope(s); signal?.throwIfAborted();
      switch (method) {
        case 'team_send_member': return sendMember(send, binding, signal);
        case 'team_select_model': {
          const { provider, model, reasoningEffort } = input;
          const valid = v => typeof v === 'string' && v.length > 0 && v.length <= 256 && !/[\s\x00-\x1f\x7f]/u.test(v);
          if (!valid(provider) || !valid(model) || (reasoningEffort !== undefined && !valid(reasoningEffort)) ||
              Object.keys(input).some(k => !['sessionId', 'target', 'provider', 'model', 'reasoningEffort'].includes(k))) {
            throw bridgeError('INVALID_REQUEST', 'Invalid model selection');
          }
          const selection = { provider, model, ...(reasoningEffort !== undefined && { reasoningEffort }) };
          await queueModel(() => selectMemberModel(binding, selection, signal, 'mcp.team.select_model'));
          return { ...s, ...selection, saved: true };
        }
        case 'cancel_turn': {
          if (input.clearQueue !== undefined && typeof input.clearQueue !== 'boolean') throw bridgeError('INVALID_REQUEST', 'clearQueue must be boolean');
          const a = binding.agent, clearQueue = input.clearQueue !== false;
          const audit = (ok, detail) => store.recordAudit({ action: 'mcp.team.cancel', sessionId: s.sessionId, ok, detail });
          if (a && !exact(teamScope(a) ?? {}, s)) throw bridgeError('FORBIDDEN', 'Stale Team member', 403);
          if (!a || a.status !== 'running') {
            audit(true, a ? 'already-idle' : 'not-live');
            return { ...s, cancelled: false, status: sessionStatusOf(s.sessionId, a, s) };
          }
          if (typeof a.cancel !== 'function') {
            audit(false, 'cancel-unavailable');
            throw bridgeError('UNAVAILABLE', 'Team member cancellation unavailable', 502);
          }
          try { a.cancel({ kind: 'user' }, { keepInbox: !clearQueue }); }
          catch {
            audit(false, 'cancel-not-confirmed');
            throw bridgeError('UNAVAILABLE', 'Team member cancellation not confirmed', 502);
          }
          audit(true, 'clearQueue=' + clearQueue);
          return { ...s, cancelled: true, clearQueue, status: sessionStatusOf(s.sessionId, a, s) };
        }
        case 'team_read_member': return readRecent({ ...input, signal }, s, binding.events);
        case 'wait_turn': return waitTurn({ ...input, signal }, s, binding.events);
        case 'decide_approval': return decideApproval(input, s);
        case 'answer_question': return answerQuestion(input, s);
      }
    }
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
    teamScope, teamHeader, checkTeamScope, resolveTeam: team.resolve, takeTeamOrigin, holdTeam, onTeamRosterChanged, onAgentCreated, onArchived, onAgentDisposed,
    cancelIncompatibleTeamSends, onInboxClaimed, peekTeamOrigin,
    onSubagentStart, onSubagentEnd, isDescendantOf, clearDelegation, claimDelegationTurn, delegationPeer,
    dispatchAdmitted, dispatchTurnEnd, dispatchSettled, dispatchPolicy, dispatchDiscarded, waitState,
    inspectSessionEligibility,
    isArchived, isPending, cachedTitle, readTitleSafe, readTitlesSafe,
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
        approvalId: e.approvalId, sessionId: e.sessionId, ...fields(e), toolName: safeText(e.toolName, 96), reason: safeText(e.reason, 240), createdAt: e.createdAt,
      })),
      questions: [...pendingQuestions.values()].map((e) => ({
        questionRequestId: e.questionRequestId, sessionId: e.sessionId, ...fields(e), count: e.questions.length, createdAt: e.createdAt,
      })),
    }),
  };
}
