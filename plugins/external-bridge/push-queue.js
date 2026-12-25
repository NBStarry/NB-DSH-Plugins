import { randomUUID } from 'node:crypto';
import { closeSync, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ensurePrivateDir, READ_FLAGS, writeAtomicPrivate } from './store.js';
import { classifyPushError, PUSH_ERRORS, validConversationId, RELAY_SURFACES, isRelaySurface } from './push-transport.js';

const MAX_SESSIONS = 1024, MAX_PENDING = 512;
const ERRORS = { ...PUSH_ERRORS, LEASE_UNUSED: 'Lease expired before the worker opened its watch.', CURSOR_UNAVAILABLE: 'Push cursor unavailable', CURSOR_FULL: 'Push cursor capacity reached', QUEUE_FULL: 'Push queue is full' };
const error = code => Object.assign(new Error(code), { code });
const validId = id => typeof id === 'string' && id.length > 0 && id.length <= 256 && !/[\x00-\x1f\x7f]/u.test(id);
const privateToOwner = (stat, allowed) => process.platform === 'win32' ||
  (stat.uid === process.getuid?.() && ((stat.mode & 0o7777) & ~allowed) === 0);
const validSeq = n => Number.isSafeInteger(n) && n >= 0;
const validType = t => t === 'turnEnd' || t === 'approvalRequest' || t === 'questionRequest';

// Only positive evidence of a missing file starts an empty cursor. A corrupt or
// unexpectedly large cursor must never make an old notification deliverable.
function loadCursors(path, floors, turns, pending) {
  let fd;
  try {
    const dir = lstatSync(dirname(path));
    if (!dir.isDirectory() || !privateToOwner(dir, 0o700)) throw error('CURSOR_UNAVAILABLE');
    if (process.platform === 'win32' && !lstatSync(path).isFile()) throw error('CURSOR_UNAVAILABLE');
    fd = openSync(path, READ_FLAGS);
    const stat = fstatSync(fd);
    if (!stat.isFile() || !privateToOwner(stat, 0o600) || stat.size > 4 * 1024 * 1024) throw error('CURSOR_UNAVAILABLE');
    const data = JSON.parse(readFileSync(fd, 'utf8'));
    const v1 = data?.version === 1;
    const floorRows = v1 ? data.turns : data?.floors, turnRows = v1 ? [] : data?.turns;
    if ((!v1 && data?.version !== 2) || !Array.isArray(floorRows) || floorRows.length > MAX_SESSIONS ||
      !Array.isArray(turnRows) || turnRows.length > MAX_SESSIONS || !Array.isArray(data.pending) || data.pending.length > MAX_PENDING) throw error('CURSOR_UNAVAILABLE');
    for (const row of floorRows) {
      if (!Array.isArray(row) || row.length !== 2 || !validId(row[0]) || !validSeq(row[1]) || floors.has(row[0])) throw error('CURSOR_UNAVAILABLE');
      floors.set(row[0], row[1]);
    }
    for (const row of turnRows) {
      if (!Array.isArray(row) || row.length !== 3 || !validId(row[0]) || !validConversationId(row[1]) || !validSeq(row[2])) throw error('CURSOR_UNAVAILABLE');
      const key = JSON.stringify(row.slice(0, 2));
      if (turns.has(key)) throw error('CURSOR_UNAVAILABLE');
      turns.set(key, row);
    }
    for (const row of data.pending) {
      if (!Array.isArray(row) || row.length !== (v1 ? 3 : 4)) throw error('CURSOR_UNAVAILABLE');
      // Legacy reservations have no recipient. A wildcard consumes them for every target.
      const entry = v1 ? [...row, null] : row, [sessionId, type, id, recipient] = entry, key = JSON.stringify(entry);
      if (!validId(sessionId) || !validType(type) || type === 'turnEnd' || !validId(id) ||
        (recipient !== null && !validConversationId(recipient)) || pending.has(key)) throw error('CURSOR_UNAVAILABLE');
      pending.set(key, entry);
    }
  } catch (e) { if (e.code !== 'ENOENT') throw e; }
  finally { if (fd !== undefined) closeSync(fd); }
}

export function createPushQueue({ directory, route, prepare, deliver, isPending, onOutcome, now = Date.now,
  maxQueue = 64, maxAttempts = 3, maxPulls = 4, globalIntervalMs = 1000, sessionIntervalMs = 3000,
  backoffMs = 1000, leaseMs = 30_000, pullMs = 25_000, maxPending = MAX_PENDING }) {
  const path = join(directory, 'push-cursors.json');
  const floors = new Map(), turns = new Map(), pending = new Map(), jobs = new Set(), pulls = new Set(), nextSession = new Map();
  const active = new Map(), nextDelivery = new Map();
  let nextDeliveryGlobal = 0;
  const pausedChannels = new Set(), backoffs = new Map(), recent = [];
  let closed = false, broken = false, nextGlobal = 0;
  let lastErrorCode = null, lastSuccessAt = null, timer, scheduled = false;
  let revision = 0, saved = 0, writing = null;
  try { loadCursors(path, floors, turns, pending); } catch { broken = true; lastErrorCode = 'CURSOR_UNAVAILABLE'; }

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
        await writeAtomicPrivate(path, JSON.stringify({ version: 2, floors: [...floors], turns: [...turns.values()], pending: [...pending.values()] }));
        saved = version;
        schedule();
      }
    }).catch(() => {
      broken = true; lastErrorCode = 'CURSOR_UNAVAILABLE';
      cancel(() => true);
    }).finally(() => { writing = null; if (!broken && saved < revision) changed(); });
  }
  function baseline(id, seq) {
    if (closed || broken || !validId(id) || !validSeq(seq) || seq <= (floors.get(id) ?? -1)) return false;
    if (!floors.has(id) && floors.size >= MAX_SESSIONS) { lastErrorCode = 'CURSOR_FULL'; return false; }
    floors.set(id, seq); changed(); return true;
  }
  function destination(event) {
    try {
      const r = route(event);
      if ((r?.mode === 'direct' || r?.mode === 'sidecar') && typeof r.agentapiPath === 'string' && validConversationId(r.conversationId) &&
        (r.surface === undefined || isRelaySurface(r.surface)))
        return { mode: r.mode, agentapiPath: r.agentapiPath, conversationId: r.conversationId, surface: r.surface };
    } catch { /* failure to establish authorization is a denial */ }
    return null;
  }
  function valid(item) {
    if (closed || broken || !jobs.has(item)) return false;
    const r = destination(item.event);
    return r && r.mode === item.route.mode && r.surface === item.route.surface &&
      r.agentapiPath === item.route.agentapiPath && r.conversationId === item.route.conversationId;
  }
  function remove(item, status, code) {
    if (!jobs.delete(item)) return;
    if (active.get(item.channel) === item) active.delete(item.channel);
    clearTimeout(item.expiry);
    item.unwatch?.();
    item.controller?.abort();
    record(item.event, status);
    try { onOutcome?.(item.event, status, code); } catch { /* outcome observers cannot disrupt the queue */ }
    schedule();
  }
  function check(item) {
    if (valid(item)) return true;
    remove(item, 'cancelled'); return false;
  }
  function channels(r) {
    return r.mode === 'direct' ? ['direct'] : r.surface ? [r.surface] : RELAY_SURFACES;
  }
  function pausedRoute(r) { return channels(r).every(c => pausedChannels.has(c)); }
  // At capacity, give an unrepresented route one slot in place of the newest
  // waiting job on an overrepresented route. Never preempt a live lease/send.
  function makeRoom(r) {
    if (jobs.size < Math.min(64, maxQueue)) return true;
    const lane = r => r.mode === 'direct' ? 'direct' : (r.surface ?? 'auto');
    const counts = new Map();
    for (const j of jobs) counts.set(lane(j.route), (counts.get(lane(j.route)) ?? 0) + 1);
    if (counts.has(lane(r))) return false;
    const donor = [...jobs].reverse().find(j => counts.get(lane(j.route)) > 1 && active.get(j.channel) !== j);
    if (!donor) return false;
    remove(donor, 'dropped'); return true;
  }
  function enqueue(event) {
    if (closed || broken || !validId(event?.sessionId) || !validType(event.type) ||
      (event.type === 'turnEnd' ? !validSeq(event.seq) : !validId(event.id))) return false;
    const r = destination(event);
    if (!r) return false;
    if (event.type === 'turnEnd') {
      // A teammate owns the log offset; its Lead owns authorization and rate limits.
      const logId = event.memberId ?? event.sessionId;
      // If a new session's baseline could not fit, never treat it as an empty floor.
      if (!validId(logId) || (!floors.has(logId) && floors.size >= MAX_SESSIONS)) { lastErrorCode = 'CURSOR_FULL'; return false; }
      const pair = [logId, r.conversationId], key = JSON.stringify(pair);
      if (event.seq <= Math.max(floors.get(logId) ?? -1, turns.get(key)?.[2] ?? -1)) return false;
      if (!turns.has(key) && turns.size >= MAX_SESSIONS) { lastErrorCode = 'CURSOR_FULL'; return false; }
      turns.set(key, [...pair, event.seq]); changed();
    } else {
      const prefix = [event.sessionId, event.type, event.id], entry = [...prefix, r.conversationId], key = JSON.stringify(entry);
      if (pending.has(key) || pending.has(JSON.stringify([...prefix, null]))) return false;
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
    if (pausedRoute(r)) { record(event, 'dropped'); return false; }
    if (!makeRoom(r)) { lastErrorCode = 'QUEUE_FULL'; record(event, 'dropped'); return false; }
    jobs.add({ event: { ...event }, route: r, revision, attempts: 0 });
    schedule(); return true;
  }
  function cancel(predicate, onHeld) {
    for (const item of jobs) if (predicate(item.event)) {
      onHeld?.(item.event);
      remove(item, 'cancelled', onHeld ? 'POLICY_EDIT_PENDING' : undefined);
    }
  }
  function cursorIds() {
    return [...new Set([...floors.keys(), ...Array.from(turns.values(), ([id]) => id)])];
  }
  function hasCursor(id) {
    if (floors.has(id)) return true;
    for (const [logId] of turns.values()) if (logId === id) return true;
    return false;
  }
  function forgetMany(ids) {
    if (closed || broken) return;
    const removeIds = new Set(ids);
    if (!removeIds.size) return;
    cancel(e => removeIds.has(e.sessionId) || removeIds.has(e.memberId));
    let dirty = false;
    for (const id of removeIds) if (floors.delete(id)) dirty = true;
    for (const [key, [id]] of turns) if (removeIds.has(id)) { turns.delete(key); dirty = true; }
    if (dirty) changed();
  }
  function forget(id) { if (validId(id)) forgetMany([id]); }
  async function flushCursors() { while (writing) await writing; }
  function reconcile({ resetBackoff = false } = {}) {
    if (resetBackoff) { pausedChannels.clear(); backoffs.clear(); }
    for (const item of jobs) check(item);
    schedule();
  }
  function finish(item, code) {
    if (!check(item)) return;
    if (code === 'OK') { lastSuccessAt = now(); lastErrorCode = null; remove(item, 'sent'); return; }
    lastErrorCode = code;
    if (['SPAWN_BUSY', 'CONNECT_UNAVAILABLE', 'LEASE_UNUSED'].includes(code) && item.attempts < Math.min(3, maxAttempts)) {
      backoffs.set(item.channel, now() + backoffMs * 2 ** (item.attempts - 1));
      clearTimeout(item.expiry); item.unwatch?.(); item.controller.abort();
      item.leaseId = null; item.phase = null; active.delete(item.channel);
      record(item.event, 'retry'); schedule(); return;
    }
    if (['CLI_NOT_FOUND', 'CLI_DENIED', 'MISSING_ENV'].includes(code)) pausedChannels.add(item.channel);
    remove(item, 'failed', code);
    for (const other of jobs) if (pausedRoute(other.route)) remove(other, 'cancelled');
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
  // Preparations on different lanes can finish together despite spaced leases.
  // Reserve the actual delivery slot before releasing any body, rechecking on wake.
  async function deliverySlot(item) {
    while (check(item)) {
      const time = now(), id = item.event.sessionId;
      const wait = Math.max(nextDeliveryGlobal, nextDelivery.get(id) ?? 0) - time;
      if (wait > 0) { await delay(wait, undefined, { signal: item.controller.signal }); continue; }
      for (const [key, until] of nextDelivery) if (until <= time) nextDelivery.delete(key);
      nextDeliveryGlobal = time + globalIntervalMs; nextDelivery.set(id, time + sessionIntervalMs);
      return;
    }
    throw error('ABORTED');
  }
  async function direct(item) {
    try {
      const job = await payload(item);
      await deliverySlot(item);
      if (!check(item)) return;
      charge(item);
      await deliver(job, item.controller.signal);
      finish(item, 'OK');
    } catch (e) { finish(item, classifyPushError(e)); }
  }
  function pump() {
    clearTimeout(timer);
    if (closed || broken) return;
    const time = now();
    for (const [id, until] of nextSession) if (until <= time) nextSession.delete(id);
    let next = Infinity;
    for (const item of jobs) {
      if (item.revision > saved || !check(item) || active.get(item.channel) === item) continue;
      let worker, channel;
      // Try a ready App pull first for unpinned work. A paused/backing-off App
      // must not mask another eligible worker or a later direct job.
      for (const c of channels(item.route)) {
        if (pausedChannels.has(c) || active.has(c)) continue;
        const candidate = c === 'direct' ? null : [...pulls].find(w => w.surface === c);
        if (c !== 'direct' && !candidate) continue;
        const due = Math.max(nextGlobal, nextSession.get(item.event.sessionId) ?? 0, backoffs.get(c) ?? 0);
        if (due > time) { next = Math.min(next, due); continue; }
        channel = c; worker = candidate; break;
      }
      if (!channel) continue;
      item.channel = channel; item.worker = worker;
      charge(item);
      item.attempts++; active.set(channel, item); item.controller = new AbortController();
      if (worker) {
        item.leaseId = randomUUID(); item.phase = 'leased';
        item.expiry = setTimeout(() => finish(item, item.phase === 'leased' ? 'LEASE_UNUSED' : 'DELIVERY_UNKNOWN'), leaseMs);
        worker.done(item.leaseId);
      } else void direct(item);
    }
    if (Number.isFinite(next)) timer = setTimeout(schedule, Math.max(1, next - time));
  }
  async function pull(signal, surface = 'app', workerId) {
    if (!isRelaySurface(surface) || (workerId !== undefined && !validId(workerId))) throw error('INVALID_REQUEST');
    if (closed || signal?.aborted) return { leaseId: null };
    if (pulls.size >= maxPulls) {
      const waiting = [...pulls];
      const donor = !waiting.some(w => w.surface === surface) && waiting.find(w => waiting.some(v => w !== v && w.surface === v.surface));
      if (!donor) throw error('RATE_LIMITED');
      donor.done(null);
    }
    return new Promise(resolve => {
      const worker = { surface, workerId, done };
      const abort = () => done(null);
      function done(leaseId) {
        clearTimeout(timeout); signal?.removeEventListener('abort', abort); pulls.delete(worker); resolve({ leaseId });
      }
      const timeout = setTimeout(abort, pullMs);
      pulls.add(worker); signal?.addEventListener('abort', abort, { once: true }); schedule();
    });
  }
  async function watch(leaseId, signal, workerId) {
    const item = [...active.values()].find(i => i.leaseId === leaseId);
    if (!item || item.phase !== 'leased' || item.worker.workerId !== workerId || item.leaseId !== leaseId || !check(item)) throw error('INVALID_LEASE');
    item.phase = 'preparing';
    const disconnect = () => finish(item, 'DELIVERY_UNKNOWN');
    item.unwatch = () => signal?.removeEventListener('abort', disconnect);
    signal?.addEventListener('abort', disconnect, { once: true });
    if (signal?.aborted) disconnect();
    try {
      const job = await payload(item);
      await deliverySlot(item);
      if (!check(item)) throw error('ABORTED');
      charge(item);
      item.phase = 'watching';
      return { job, signal: item.controller.signal };
    } catch (e) { finish(item, classifyPushError(e)); throw error('INVALID_LEASE'); }
  }
  function ack({ leaseId, code, workerId } = {}) {
    const item = [...active.values()].find(i => i.leaseId === leaseId);
    if (!item || item.phase !== 'watching' || item.worker.workerId !== workerId || item.leaseId !== leaseId || !check(item)) return { accepted: false };
    finish(item, code === 'OK' ? 'OK' : classifyPushError(typeof code === 'string' ? code : 'DELIVERY_UNKNOWN'));
    return { accepted: true };
  }
  async function close() {
    closed = true; clearTimeout(timer); cancel(() => true);
    for (const w of pulls) w.done(null);
    while (writing) await writing;
  }
  function status() {
    const workers = [...pulls, ...[...active.values()].flatMap(i => i.worker ? [i.worker] : [])];
    const relays = RELAY_SURFACES.map(surface => ({ surface,
      count: new Set(workers.filter(w => w.surface === surface).map(w => w.workerId ?? w)).size }));
    const backoffUntil = Math.max(0, ...backoffs.values());
    return { queueLength: jobs.size, relays, pausedChannels: [...pausedChannels], paused: broken || pausedChannels.size > 0,
      backoffUntil: backoffUntil > now() ? backoffUntil : null,
      lastSuccessAt, lastErrorCode, lastError: ERRORS[lastErrorCode] ?? null, recent: recent.map(r => ({ ...r })) };
  }
  return { enqueue, baseline, cursorIds, hasCursor, hasFloor: id => floors.has(id), forget, forgetMany, flushCursors, reconcile, cancel, close, status, pull, watch, ack };
}
