import { randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ensurePrivateDir, writeAtomicPrivate } from './store.js';
import { classifyPushError, PUSH_ERRORS } from './push-transport.js';

const MAX_SESSIONS = 1024, MAX_PENDING = 512;
const ERRORS = { ...PUSH_ERRORS, LEASE_UNUSED: 'Lease expired before the worker opened its watch.', CURSOR_UNAVAILABLE: 'Push cursor unavailable', CURSOR_FULL: 'Push cursor capacity reached', QUEUE_FULL: 'Push queue is full' };
const error = code => Object.assign(new Error(code), { code });
const validId = id => typeof id === 'string' && id.length > 0 && id.length <= 256 && !/[\x00-\x1f\x7f]/u.test(id);
const privateToOwner = (stat, allowed) => stat.uid === process.getuid?.() && ((stat.mode & 0o7777) & ~allowed) === 0;
const validSeq = n => Number.isSafeInteger(n) && n >= 0;
const validType = t => t === 'turnEnd' || t === 'approvalRequest' || t === 'questionRequest';

// Only positive evidence of a missing file starts an empty cursor. A corrupt or
// unexpectedly large cursor must never make an old notification deliverable.
function loadCursors(path, turns, pending) {
  let fd;
  try {
    const dir = lstatSync(dirname(path));
    if (!dir.isDirectory() || !privateToOwner(dir, 0o700)) throw error('CURSOR_UNAVAILABLE');
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || !privateToOwner(stat, 0o600) || stat.size > 4 * 1024 * 1024) throw error('CURSOR_UNAVAILABLE');
    const data = JSON.parse(readFileSync(fd, 'utf8'));
    if (data?.version !== 1 || !Array.isArray(data.turns) || !Array.isArray(data.pending) ||
      data.turns.length > MAX_SESSIONS || data.pending.length > MAX_PENDING) throw error('CURSOR_UNAVAILABLE');
    for (const entry of data.turns) {
      if (!Array.isArray(entry) || entry.length !== 2) throw error('CURSOR_UNAVAILABLE');
      const [id, seq] = entry;
      if (!validId(id) || !validSeq(seq) || turns.has(id)) throw error('CURSOR_UNAVAILABLE');
      turns.set(id, seq);
    }
    for (const entry of data.pending) {
      if (!Array.isArray(entry) || entry.length !== 3) throw error('CURSOR_UNAVAILABLE');
      const [sessionId, type, id] = entry, key = JSON.stringify(entry);
      if (!validId(sessionId) || !validType(type) || type === 'turnEnd' || !validId(id) || pending.has(key)) throw error('CURSOR_UNAVAILABLE');
      pending.set(key, entry);
    }
  } catch (e) { if (e.code !== 'ENOENT') throw e; }
  finally { if (fd !== undefined) closeSync(fd); }
}

export function createPushQueue({ directory, route, prepare, deliver, isPending, now = Date.now,
  maxQueue = 64, maxAttempts = 3, maxPulls = 4, globalIntervalMs = 1000, sessionIntervalMs = 3000,
  backoffMs = 1000, leaseMs = 30_000, pullMs = 25_000, maxPending = MAX_PENDING }) {
  const path = join(directory, 'push-cursors.json');
  const turns = new Map(), pending = new Map(), jobs = new Set(), pulls = new Set(), nextSession = new Map();
  const recent = [];
  let closed = false, broken = false, paused = false, nextGlobal = 0, backoffUntil = 0;
  let lastErrorCode = null, lastSuccessAt = null, active = null, timer, scheduled = false;
  let revision = 0, saved = 0, writing = null;
  try { loadCursors(path, turns, pending); } catch { broken = true; lastErrorCode = 'CURSOR_UNAVAILABLE'; }

  function record(event, status) {
    recent.unshift({ at: now(), sessionId: event.sessionId, type: event.type, status });
    if (recent.length > 32) recent.pop();
  }
  function schedule() {
    if (!scheduled && !closed) {
      scheduled = true;
      queueMicrotask(() => { scheduled = false; pump(); });
    }
  }
  function changed() {
    revision++;
    if (!writing) writing = Promise.resolve().then(async () => {
      // Coalesce bursts; a job cannot leave until its own reservation is on disk.
      await ensurePrivateDir(directory);
      while (saved < revision) {
        const version = revision;
        await writeAtomicPrivate(path, JSON.stringify({ version: 1, turns: [...turns], pending: [...pending.values()] }));
        saved = version;
        schedule();
      }
    }).catch(() => {
      broken = true; lastErrorCode = 'CURSOR_UNAVAILABLE';
      cancel(() => true);
    }).finally(() => { writing = null; if (!broken && saved < revision) changed(); });
  }
  function baseline(id, seq) {
    if (closed || broken || !validId(id) || !validSeq(seq) || seq <= (turns.get(id) ?? -1)) return false;
    if (!turns.has(id) && turns.size >= MAX_SESSIONS) { lastErrorCode = 'CURSOR_FULL'; return false; }
    turns.set(id, seq); changed(); return true;
  }
  function destination(event) {
    try {
      const r = route(event);
      if ((r?.mode === 'direct' || r?.mode === 'sidecar') && typeof r.agentapiPath === 'string' && typeof r.conversationId === 'string')
        return { mode: r.mode, agentapiPath: r.agentapiPath, conversationId: r.conversationId };
    } catch { /* failure to establish authorization is a denial */ }
    return null;
  }
  function valid(item) {
    if (closed || broken || !jobs.has(item)) return false;
    const r = destination(item.event);
    return r && r.mode === item.route.mode &&
      r.agentapiPath === item.route.agentapiPath && r.conversationId === item.route.conversationId;
  }
  function remove(item, status) {
    if (!jobs.delete(item)) return;
    if (active === item) active = null;
    clearTimeout(item.expiry);
    item.unwatch?.();
    item.controller?.abort();
    record(item.event, status); schedule();
  }
  function check(item) {
    if (valid(item)) return true;
    remove(item, 'cancelled'); return false;
  }
  function enqueue(event) {
    if (closed || broken || !validId(event?.sessionId) || !validType(event.type) ||
      (event.type === 'turnEnd' ? !validSeq(event.seq) : !validId(event.id))) return false;
    const r = destination(event);
    if (!r || paused) return false;
    if (event.type === 'turnEnd') {
      if (!baseline(event.sessionId, event.seq)) return false;
    } else {
      const entry = [event.sessionId, event.type, event.id], key = JSON.stringify(entry);
      if (pending.has(key)) return false;
      const cap = Math.min(maxPending, MAX_PENDING);
      if (pending.size >= cap && isPending) {
        // Core UUIDs are never reused. Only the authoritative pending map (not
        // authorization, which can be toggled) can retire a reserved ID.
        for (const [old, [sessionId, type, id]] of pending) {
          if (isPending({ sessionId, type, id }) === false) pending.delete(old);
        }
      }
      if (pending.size >= cap) { lastErrorCode = 'CURSOR_FULL'; return false; }
      pending.set(key, entry); changed();
    }
    // Even dropped events consume their cursor; they must not leak through on replay.
    if (jobs.size >= Math.min(64, maxQueue)) { lastErrorCode = 'QUEUE_FULL'; record(event, 'dropped'); return false; }
    jobs.add({ event: { ...event }, route: r, revision, attempts: 0 });
    schedule(); return true;
  }
  function cancel(predicate) {
    for (const item of jobs) if (predicate(item.event)) remove(item, 'cancelled');
  }
  function forget(sessionId) {
    if (closed || broken || !validId(sessionId)) return;
    cancel(e => e.sessionId === sessionId);
    if (turns.delete(sessionId)) changed();
  }
  function reconcile({ resetBackoff = false } = {}) {
    if (resetBackoff) { paused = false; backoffUntil = 0; }
    for (const item of jobs) check(item);
    schedule();
  }
  function finish(item, code) {
    if (!check(item)) return;
    if (code === 'OK') { lastSuccessAt = now(); lastErrorCode = null; remove(item, 'sent'); return; }
    lastErrorCode = code;
    if (['SPAWN_BUSY', 'CONNECT_UNAVAILABLE', 'LEASE_UNUSED'].includes(code) && item.attempts < Math.min(3, maxAttempts)) {
      backoffUntil = now() + backoffMs * 2 ** (item.attempts - 1);
      clearTimeout(item.expiry); item.unwatch?.(); item.controller.abort();
      item.leaseId = null; item.phase = null; active = null;
      record(item.event, 'retry'); schedule(); return;
    }
    if (['CLI_NOT_FOUND', 'CLI_DENIED', 'MISSING_ENV'].includes(code)) paused = true;
    remove(item, 'failed');
    if (paused) cancel(() => true);
  }
  async function payload(item) {
    if (!check(item)) throw error('ABORTED');
    const { title, body } = await prepare(item.event, item.controller.signal);
    if (!check(item)) throw error('ABORTED');
    return { agentapiPath: item.route.agentapiPath, conversationId: item.route.conversationId, title, body };
  }
  function charge(item) {
    const time = now();
    nextGlobal = time + globalIntervalMs;
    nextSession.set(item.event.sessionId, time + sessionIntervalMs);
  }
  async function direct(item) {
    try {
      const job = await payload(item);
      if (!check(item)) return;
      charge(item);
      await deliver(job, item.controller.signal);
      finish(item, 'OK');
    } catch (e) { finish(item, classifyPushError(e)); }
  }
  function pump() {
    clearTimeout(timer);
    if (closed || broken || active || paused) return;
    const time = now();
    for (const [id, until] of nextSession) if (until <= time) nextSession.delete(id);
    let next = Infinity;
    for (const item of jobs) {
      if (item.revision > saved || !check(item)) continue;
      const worker = item.route.mode === 'sidecar' ? pulls.values().next().value : null;
      if (item.route.mode === 'sidecar' && !worker) continue;
      const due = Math.max(nextGlobal, nextSession.get(item.event.sessionId) ?? 0, backoffUntil);
      if (due > time) { next = Math.min(next, due); continue; }
      charge(item);
      item.attempts++; active = item; item.controller = new AbortController();
      if (worker) {
        item.leaseId = randomUUID(); item.phase = 'leased';
        item.expiry = setTimeout(() => finish(item, item.phase === 'leased' ? 'LEASE_UNUSED' : 'DELIVERY_UNKNOWN'), leaseMs);
        worker(item.leaseId);
      } else void direct(item);
      return;
    }
    if (Number.isFinite(next)) timer = setTimeout(schedule, Math.max(1, next - time));
  }
  async function pull(signal) {
    if (closed || signal?.aborted) return { leaseId: null };
    if (pulls.size >= maxPulls) throw error('RATE_LIMITED');
    return new Promise(resolve => {
      const abort = () => done(null);
      function done(leaseId) {
        clearTimeout(timeout); signal?.removeEventListener('abort', abort); pulls.delete(done); resolve({ leaseId });
      }
      const timeout = setTimeout(abort, pullMs);
      pulls.add(done); signal?.addEventListener('abort', abort, { once: true }); schedule();
    });
  }
  async function watch(leaseId, signal) {
    const item = active;
    if (!item || item.phase !== 'leased' || item.leaseId !== leaseId || !check(item)) throw error('INVALID_LEASE');
    item.phase = 'preparing';
    const disconnect = () => finish(item, 'DELIVERY_UNKNOWN');
    item.unwatch = () => signal?.removeEventListener('abort', disconnect);
    signal?.addEventListener('abort', disconnect, { once: true });
    if (signal?.aborted) disconnect();
    try {
      const job = await payload(item);
      if (!check(item)) throw error('ABORTED');
      charge(item);
      item.phase = 'watching';
      return { job, signal: item.controller.signal };
    } catch (e) { finish(item, classifyPushError(e)); throw error('INVALID_LEASE'); }
  }
  function ack({ leaseId, code } = {}) {
    const item = active;
    if (!item || item.phase !== 'watching' || item.leaseId !== leaseId || !check(item)) return { accepted: false };
    finish(item, code === 'OK' ? 'OK' : classifyPushError(typeof code === 'string' ? code : 'DELIVERY_UNKNOWN'));
    return { accepted: true };
  }
  async function close() {
    closed = true; clearTimeout(timer); cancel(() => true);
    for (const end of pulls) end(null);
    while (writing) await writing;
  }
  function status() {
    return { queueLength: jobs.size, paused: paused || broken, backoffUntil: backoffUntil > now() ? backoffUntil : null,
      lastSuccessAt, lastErrorCode, lastError: ERRORS[lastErrorCode] ?? null, recent: recent.map(r => ({ ...r })) };
  }
  return { enqueue, baseline, forget, reconcile, cancel, close, status, pull, watch, ack };
}
