import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createPushQueue } from '../push-queue.js';

const DIRECT = 'direct', PULL = 'sidecar', OK = 'OK';
const binding = { agentapiPath: '/synthetic-only/agentapi', conversationId: 'conversation-fixture-only' };
const turn = (seq, sessionId = 'session-a') => ({ sessionId, type: 'turnEnd', seq });
const pending = (type, id) => ({ type, id, sessionId: 'session-a' });
const content = event => ({ title: 'title-fixture-only', body: `body-fixture-only:${event.seq ?? event.id}` });
const payload = event => ({ ...binding, ...content(event) });
const signal = () => new AbortController().signal;

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'eb-push-test-'));
  const directory = join(root, 'queue'); // The queue, not mkdtemp, must make this directory private.
  const openQueues = new Set();
  t.after(async () => {
    try { for (const q of openQueues) await q.close(); }
    finally { rmSync(root, { recursive: true, force: true }); }
  });
  function open(overrides = {}) {
    const q = createPushQueue({ directory, route: () => ({ ...binding, mode: PULL }),
      prepare: content, deliver: async () => OK, globalIntervalMs: 0, sessionIntervalMs: 0,
      backoffMs: 30, leaseMs: 2000, pullMs: 2000, ...overrides });
    openQueues.add(q);
    return q;
  }
  async function close(q) { await q.close(); openQueues.delete(q); }
  return { open, close, directory };
}

// Hold one referenced timer: a queue is allowed to unref all its own timers.
async function bounded(promise, label, ms = 2000) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`timed out: ${label}`)), ms);
    })]);
  } finally { clearTimeout(timer); }
}
async function until(check, label) {
  const end = Date.now() + 2000;
  while (!check()) {
    assert.ok(Date.now() < end, `timed out: ${label}`);
    await delay(5);
  }
}
// Negative probes need only a short observation window; lease claims must also allow cursor fsync.
const probeEmpty = q => bounded(q.pull(AbortSignal.timeout(120)), 'empty probe');
async function lease(q) {
  const reply = await bounded(q.pull(signal()), 'lease', 4000);
  assert.deepEqual(Object.keys(reply), ['leaseId']);
  assert.equal(typeof reply.leaseId, 'string');
  assert.ok(reply.leaseId.length > 0);
  return reply.leaseId;
}
async function take(q, event) {
  const leaseId = await lease(q);
  const { job, signal: ongoing } = await bounded(q.watch(leaseId, signal()), 'watch');
  assert.deepEqual(job, payload(event));
  assert.equal(ongoing.aborted, false);
  assert.deepEqual(q.ack({ leaseId, code: OK }), { accepted: true });
}

test('empty pull reaches the queue timeout without cancellation', async t => {
  const q = fixture(t).open({ pullMs: 120, maxPulls: 1 });
  const waiting = bounded(q.pull(signal()), 'empty queue timeout');
  await assert.rejects(q.pull(signal()), { code: 'RATE_LIMITED' });
  assert.deepEqual(await waiting, { leaseId: null });
});

test('positive lease stays pending beyond the short empty-probe window', async t => {
  const q = fixture(t).open();
  const [, accepted] = await Promise.all([take(q, turn(1)), delay(200).then(() => q.enqueue(turn(1)))]);
  assert.equal(accepted, true);
});

test('baseline and consumed turn/pending IDs survive close; cursor and status contain metadata only', async t => {
  const { open, close, directory } = fixture(t);
  const q = open();
  q.baseline('session-a', 6);
  q.baseline('session-a', 2);
  assert.equal(q.enqueue(turn(5)), false);
  assert.equal(q.enqueue(turn(6)), false);
  const events = [turn(7), pending('approvalRequest', 'approval-id'), pending('questionRequest', 'question-id')];
  for (const event of events) {
    assert.equal(q.enqueue(event), true);
    assert.equal(q.enqueue({ ...event }), false);
    await take(q, event);
  }
  const state = q.status();
  assert.equal(state.queueLength, 0);
  assert.ok(state.lastSuccessAt > 0);
  for (const event of events) {
    const record = state.recent.find(r => r.sessionId === event.sessionId && r.type === event.type);
    assert.ok(record);
    assert.deepEqual(Object.keys(record).sort(), ['at', 'sessionId', 'status', 'type']);
  }
  await close(q);
  const file = join(directory, 'push-cursors.json');
  assert.equal(statSync(directory).mode & 0o777, 0o700);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(directory), ['push-cursors.json']);
  const text = readFileSync(file, 'utf8');
  JSON.parse(text);
  for (const marker of [...Object.values(binding), payload(events[0]).title, 'body-fixture-only']) {
    assert.ok(!text.includes(marker) && !JSON.stringify(state).includes(marker), `exposed ${marker}`);
  }
  const next = open();
  for (const event of [turn(6), ...events]) assert.equal(next.enqueue(event), false);
  assert.deepEqual(await probeEmpty(next), { leaseId: null });
  assert.equal(next.enqueue(turn(8)), true);
  await take(next, turn(8));
});

test('close flushes the latest baseline and queued IDs without waiting for a worker', async t => {
  const { open, close } = fixture(t);
  const q = open();
  const request = pending('approvalRequest', 'pending-at-close');
  q.baseline('other-session', 42);
  assert.equal(q.enqueue(request), true);
  await close(q);
  const next = open();
  assert.equal(next.enqueue(turn(42, 'other-session')), false);
  assert.equal(next.enqueue(request), false);
  assert.deepEqual(await probeEmpty(next), { leaseId: null });
});

for (const change of ['revoke', 'agentapiPath', 'conversationId', 'mode', 'cancel']) {
  test(`${change} invalidates queued and watched work without affecting another session`, async t => {
    let routeA = { ...binding, mode: PULL };
    const q = fixture(t).open({ route: e => e.sessionId === 'session-a' ? routeA : { ...binding, mode: PULL } });
    const a = turn(1), another = turn(1, 'session-b');
    assert.equal(q.enqueue(a), true);
    const id = await lease(q);
    const watched = await q.watch(id, signal());
    assert.equal(watched.signal.aborted, false);
    assert.equal(q.enqueue(pending('questionRequest', 'stale')), true);
    assert.equal(q.enqueue(another), true);
    if (change === 'cancel') q.cancel(e => e.sessionId === 'session-a');
    else {
      routeA = change === 'revoke' ? null : { ...routeA, [change]: change === 'mode' ? DIRECT : 'new-binding' };
      q.reconcile();
    }
    await until(() => watched.signal.aborted, 'abort stale watch');
    assert.deepEqual(q.ack({ leaseId: id, code: OK }), { accepted: false });
    await take(q, another);
    assert.deepEqual(await probeEmpty(q), { leaseId: null });
    assert.equal(q.status().queueLength, 0);
  });
}

function deferred() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
}

test('two simultaneous watches expose at most one job from the lease', async t => {
  const q = fixture(t).open();
  const event = turn(9);
  assert.equal(q.enqueue(event), true);
  const id = await lease(q);
  const results = await bounded(Promise.allSettled([q.watch(id, signal()), q.watch(id, signal())]), 'both watches');
  const winners = results.filter(r => r.status === 'fulfilled');
  assert.equal(winners.length, 1);
  assert.deepEqual(winners[0].value.job, payload(event));
  q.cancel(() => true);
  await until(() => winners[0].value.signal.aborted, 'abort winning watch');
});

test('revocation while watch prepares content never returns the stale job', async t => {
  const started = deferred(), release = deferred();
  let route = { ...binding, mode: PULL };
  const q = fixture(t).open({ route: () => route, prepare: async e => {
    started.resolve(); await release.promise; return content(e);
  } });
  assert.equal(q.enqueue(turn(2)), true);
  const id = await lease(q);
  const result = Promise.allSettled([q.watch(id, signal())]);
  try {
    await bounded(started.promise, 'start prepare');
    route = null;
    q.reconcile();
  } finally { release.resolve(); }
  assert.equal((await bounded(result, 'settle watch'))[0].status, 'rejected');
  assert.deepEqual(q.ack({ leaseId: id, code: OK }), { accepted: false });
});

test('direct delivery receives an abort signal when its binding changes mid-send', async t => {
  const started = deferred(), release = deferred(), sent = [];
  let route = { ...binding, mode: DIRECT };
  const q = fixture(t).open({ route: () => route, deliver: async (job, ongoing) => {
    sent.push(job); started.resolve(ongoing); await release.promise; return OK;
  } });
  const event = turn(11);
  assert.equal(q.enqueue(event), true);
  try {
    const ongoing = await bounded(started.promise, 'begin direct delivery');
    assert.deepEqual(sent, [payload(event)]);
    route = { ...route, conversationId: 'replacement-conversation' };
    q.reconcile();
    await until(() => ongoing.aborted, 'abort direct delivery');
  } finally { release.resolve(); }
  assert.equal(q.enqueue(event), false);
});

test('expiry closes a watched lease; late watch and ack cannot revive it', async t => {
  const q = fixture(t).open({ leaseMs: 80 });
  const event = turn(1);
  assert.equal(q.enqueue(event), true);
  const id = await lease(q);
  const watched = await q.watch(id, signal());
  await until(() => watched.signal.aborted, 'expire lease');
  await assert.rejects(() => q.watch(id, signal()), { code: 'INVALID_LEASE' });
  assert.deepEqual(q.ack({ leaseId: id, code: OK }), { accepted: false });
  assert.deepEqual(await probeEmpty(q), { leaseId: null });
  assert.equal(q.enqueue(event), false);
});

for (const [gate, session] of [['globalIntervalMs', 'session-b'], ['sessionIntervalMs', 'session-a']]) {
  test(`${gate} gates the next lease until the injected clock reaches its deadline`, async t => {
    let clock = Date.now();
    const q = fixture(t).open({ now: () => clock, [gate]: 200 });
    const next = turn(2, session);
    assert.equal(q.enqueue(turn(1)), true);
    await take(q, turn(1));
    assert.equal(q.enqueue(next), true);
    clock += 199;
    assert.deepEqual(await probeEmpty(q), { leaseId: null });
    clock += 1;
    await take(q, next);
  });
}

for (const code of ['DELIVERY_UNKNOWN', 'CLI_FAILED']) {
  test(`${code} is terminal; only new work is sent afterwards, even across restart`, async t => {
    let clock = Date.now();
    const { open, close } = fixture(t);
    const q = open({ now: () => clock, backoffMs: 200, maxAttempts: 3 });
    const first = turn(1), second = turn(2, 'session-b');
    assert.equal(q.enqueue(first), true);
    const id = await lease(q);
    assert.deepEqual((await q.watch(id, signal())).job, payload(first));
    assert.deepEqual(q.ack({ leaseId: id, code }), { accepted: true });
    assert.deepEqual(q.ack({ leaseId: id, code: OK }), { accepted: false });
    assert.ok(q.status().lastError);
    assert.equal(q.enqueue(first), false);
    assert.equal(q.enqueue(second), true);
    clock += 2000;
    await take(q, second);
    assert.deepEqual(await probeEmpty(q), { leaseId: null });
    await close(q);
    const restarted = open();
    assert.equal(restarted.enqueue(first), false);
  });
}

for (const code of ['SPAWN_BUSY', 'CONNECT_UNAVAILABLE']) test(`${code} backs off exponentially and stops at maxAttempts`, async t => {
  let clock = Date.now();
  const q = fixture(t).open({ now: () => clock, backoffMs: 100, maxAttempts: 3 });
  const event = turn(1), seen = new Set();
  assert.equal(q.enqueue(event), true);
  for (const backoff of [100, 200, null]) {
    const id = await lease(q);
    assert.ok(!seen.has(id)); seen.add(id);
    assert.deepEqual((await q.watch(id, signal())).job, payload(event));
    assert.deepEqual(q.ack({ leaseId: id, code }), { accepted: true });
    if (backoff !== null) {
      assert.equal(q.status().backoffUntil, clock + backoff);
      clock += backoff - 1;
      assert.deepEqual(await probeEmpty(q), { leaseId: null });
      clock++;
    }
  }
  clock += 1000;
  assert.deepEqual(await probeEmpty(q), { leaseId: null });
  assert.equal(q.enqueue(event), false);
});

test('queue overflow does not bypass a closed route or leave replayable work after close', async t => {
  const { open, close } = fixture(t);
  let allowed = true;
  const prepared = [];
  const q = open({ maxQueue: 2, route: () => allowed ? { ...binding, mode: PULL } : null,
    prepare: e => { prepared.push(e.seq); return content(e); } });
  // All offers are synchronous, so no waiting consumer can drain the burst.
  const burst = [1, 2, 3, 4, 5].map(seq => turn(seq));
  for (const event of burst) {
    assert.equal(q.enqueue(event), event.seq <= 2);
    assert.ok(q.status().queueLength <= 2);
  }
  assert.equal(q.status().queueLength, 2);
  allowed = false;
  q.reconcile();
  assert.deepEqual(await probeEmpty(q), { leaseId: null });
  assert.deepEqual(prepared, []);
  assert.equal(q.status().queueLength, 0);
  await close(q);
  const next = open();
  for (const event of burst) assert.equal(next.enqueue(event), false);
  assert.equal(next.enqueue(turn(6)), true);
  await take(next, turn(6));
});

test('full pending cursor retains every live UUID but can reclaim a completed request', async t => {
  const inflight = new Set(['a', 'b', 'c']);
  const q = fixture(t).open({ maxPending: 2, isPending: ({ id }) => inflight.has(id) });
  const req = id => pending('questionRequest', id);
  for (const id of ['a', 'b']) { assert.equal(q.enqueue(req(id)), true); await take(q, req(id)); }
  assert.equal(q.enqueue(req('c')), false);
  assert.equal(q.status().lastErrorCode, 'CURSOR_FULL');
  inflight.delete('a');
  assert.equal(q.enqueue(req('c')), true);
  assert.equal(q.enqueue(req('b')), false);
  await take(q, req('c'));
});

test('missing CLI pauses future sends until an explicit configuration change', async t => {
  let calls = 0;
  const q = fixture(t).open({ route: () => ({ ...binding, mode: DIRECT }), deliver: () => {
    if (++calls === 1) throw Object.assign(new Error('not safe to echo'), { code: 'CLI_NOT_FOUND' });
  } });
  q.enqueue(turn(1));
  await until(() => q.status().lastErrorCode === 'CLI_NOT_FOUND', 'config failure');
  q.reconcile();
  assert.equal(q.status().paused, true);
  assert.equal(q.enqueue(turn(2)), false);
  assert.equal(calls, 1);
  q.reconcile({ resetBackoff: true });
  assert.equal(q.status().paused, false);
  assert.equal(q.enqueue(turn(3)), true);
  await until(() => calls === 2, 'resume after config change');
  assert.ok(!JSON.stringify(q.status()).includes('not safe to echo'));
});

test('watch disconnect makes the outcome unknown and drops the lease without redelivery', async t => {
  const q = fixture(t).open(), ac = new AbortController();
  q.enqueue(turn(1));
  const leaseId = await lease(q), w = await q.watch(leaseId, ac.signal);
  ac.abort();
  assert.ok(w.signal.aborted);
  assert.equal(q.status().lastErrorCode, 'DELIVERY_UNKNOWN');
  assert.deepEqual(q.ack({ leaseId, code: OK }), { accepted: false });
  assert.deepEqual(await probeEmpty(q), { leaseId: null });
  assert.equal(q.enqueue(turn(1)), false);
});

test('before-watch lease timeout retries under one budget; watched expiry never does', async t => {
  const q = fixture(t).open({ leaseMs: 45, backoffMs: 5 });
  const ids = new Set();
  q.enqueue(turn(1));
  for (let attempt = 1; attempt <= 3; attempt++) {
    const id = await lease(q);
    assert.ok(!ids.has(id)); ids.add(id);
    await until(() => q.status().recent.length >= attempt, 'unopened lease expires');
    assert.equal(q.status().lastErrorCode, 'LEASE_UNUSED');
    assert.equal(q.status().recent[0].status, attempt === 3 ? 'failed' : 'retry');
    await assert.rejects(q.watch(id, signal()), { code: 'INVALID_LEASE' });
  }
  assert.equal(q.status().queueLength, 0);
  assert.deepEqual(await probeEmpty(q), { leaseId: null });
});

test('read-only owner cursor remains readable without replay', async t => {
  const { open, close, directory } = fixture(t), initial = open();
  initial.baseline('session-a', 42); await close(initial);
  chmodSync(join(directory, 'push-cursors.json'), 0o400);
  const q = open();
  assert.equal(q.status().lastErrorCode, null);
  assert.equal(q.enqueue(turn(42)), false);
  assert.equal(q.enqueue(turn(43)), true);
  await close(q);
});

for (const [where, mode] of [['dir', 0o710], ['file', 0o640], ['file', 0o700]]) {
  test('unsafe ' + where + ' mode ' + mode.toString(8) + ' freezes cursor rather than overwriting', async t => {
    const { open, close, directory } = fixture(t), initial = open();
    initial.baseline('session-a', 42); await close(initial);
    const path = join(directory, 'push-cursors.json'), original = readFileSync(path);
    chmodSync(where === 'dir' ? directory : path, mode);
    const q = open();
    assert.equal(q.status().lastErrorCode, 'CURSOR_UNAVAILABLE');
    assert.equal(q.status().paused, true);
    assert.equal(q.enqueue(turn(43)), false);
    await close(q);
    assert.deepEqual(readFileSync(path), original);
  });
}

test('maxPulls bounds pending readers and close settles them without exposing a job', async t => {
  const { open, close } = fixture(t);
  const q = open({ maxPulls: 1, pullMs: 10000 });
  const waiting = Promise.allSettled([q.pull(signal())]);
  const excess = Promise.allSettled([q.pull(signal())]);
  const [over] = await bounded(excess, 'excess reader');
  assert.equal(over.status, 'rejected');
  assert.equal(over.reason.code, 'RATE_LIMITED');
  await bounded(close(q), 'close queue');
  const [closed] = await bounded(waiting, 'release parked reader');
  if (closed.status === 'fulfilled') assert.deepEqual(closed.value, { leaseId: null });
});
