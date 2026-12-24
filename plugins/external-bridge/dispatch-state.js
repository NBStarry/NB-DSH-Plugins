const stopped = ['failed', 'cancelled', 'push_disabled'];
const inTurn = ['running', 'waiting_approval', 'waiting_question', 'delivering', ...stopped];
const next = new Map([
  ['queued', ['running', 'delivering', ...stopped]],
  ['running', inTurn],
  ['waiting_approval', inTurn],
  ['waiting_question', inTurn],
  ['delivering', ['delivered', ...stopped]],
]);
const keyOf = (sessionId, messageId) => JSON.stringify([sessionId, messageId]);

export function createDispatchState({ now = Date.now, limit = 128, ttlMs = 60 * 60_000, terminalTtlMs = 15 * 60_000, terminalLimit = 512 } = {}) {
  if (!Number.isSafeInteger(limit) || limit < 1 || !Number.isFinite(ttlMs) || ttlMs <= 0 ||
      !Number.isSafeInteger(terminalLimit) || terminalLimit < 1 || !Number.isFinite(terminalTtlMs) || terminalTtlMs <= 0) {
    throw new RangeError('Invalid dispatch state limits');
  }
  const entries = new Map();

  function trimTerminals() {
    const terminal = [...entries].filter(([, e]) => e.row.finishedAt !== undefined);
    terminal.sort(([, a], [, b]) => a.row.finishedAt - b.row.finishedAt);
    for (let i = 0; i < terminal.length - terminalLimit; i++) entries.delete(terminal[i][0]);
  }

  function liveEntry(key, at) {
    const entry = entries.get(key);
    if (entry && entry.expiresAt > at) return entry;
    entries.delete(key);
  }

  function collect(match, at = now()) {
    const rows = [];
    for (const [key, entry] of entries) {
      if (entry.expiresAt <= at) entries.delete(key);
      else if (match?.(entry.row)) rows.push(entry.row);
    }
    return rows;
  }

  return {
    add({ sessionId, memberId, target, teamId, messageId, surface = 'app', sessionTitle, sentAt, pushEnabled = false, peer, beforeSeq }) {
      const at = now(), key = keyOf(sessionId, messageId);
      const existing = liveEntry(key, at);
      if (existing) return existing.row;
      const active = collect(row => next.has(row.dispatchState), at).length;
      const dispatchState = !pushEnabled ? 'push_disabled' : active >= limit ? 'failed' : 'queued';
      const row = { sessionId, messageId, sessionTitle, surface, sentAt: sentAt ?? at, pushEnabled, peer, dispatchState };
      if (memberId) Object.assign(row, { memberId, target, teamId });
      if (beforeSeq !== undefined) row.beforeSeq = beforeSeq;
      if (dispatchState === 'failed') row.errorCode = 'TRACKING_CAPACITY';
      if (dispatchState !== 'queued') row.finishedAt = at;
      entries.set(key, { row, expiresAt: at + (row.finishedAt === undefined ? ttlMs : terminalTtlMs) });
      if (row.finishedAt !== undefined) trimTerminals();
      return row;
    },
    get(sessionId, messageId) { return liveEntry(keyOf(sessionId, messageId), now())?.row; },
    forSession(sessionId, { includeMember = false } = {}) {
      return collect(row => row.sessionId === sessionId || (includeMember && row.memberId === sessionId));
    },
    forAgent(id) { return collect(row => (row.memberId ?? row.sessionId) === id); },
    forSurface(surface) { return collect(row => row.surface === surface); },
    update(row, state, errorCode) {
      if (!row) return false;
      const at = now(), entry = liveEntry(keyOf(row.sessionId, row.messageId), at);
      if (entry?.row !== row || state === row.dispatchState || !next.get(row.dispatchState)?.includes(state)) return false;
      row.dispatchState = state;
      if (typeof errorCode === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/u.test(errorCode)) row.errorCode = errorCode;
      else delete row.errorCode;
      if (!next.has(state)) { row.finishedAt = at; entry.expiresAt = at + terminalTtlMs; trimTerminals(); }
      return true;
    },
    clear(sessionId) {
      if (sessionId === undefined) entries.clear();
      else for (const [key, { row }] of entries) if (row.sessionId === sessionId || row.memberId === sessionId) entries.delete(key);
    },
  };
}
