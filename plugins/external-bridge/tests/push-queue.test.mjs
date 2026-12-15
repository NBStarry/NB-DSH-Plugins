import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createPushQueue } from '../push-queue.js';
import { createReversePush } from '../reverse-push.js';

const DIRECT = 'direct', PULL = 'sidecar', OK = 'OK';
const binding = { agentapiPath: '/synthetic-only/agentapi', conversationId: 'conversation-fixture-only' };
const turn = (seq, sessionId = 'session-a') => ({ sessionId, type: 'turnEnd', seq });
const pending = (type, id) => ({ type, id, sessionId: 'session-a' });
const content = event => ({ title: 'title-fixture-only', body: `body-fixture-only:${event.seq ?? event.id}` });
const payload = (event, conversationId = binding.conversationId) => ({ ...binding, conversationId, ...content(event) });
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
const probeEmpty = (q, surface) => bounded(q.pull(AbortSignal.timeout(120), surface, randomUUID()), 'empty probe');
async function lease(q, surface, workerId) {
  const reply = await bounded(q.pull(signal(), surface, workerId), 'lease', 4000);
  assert.deepEqual(Object.keys(reply), ['leaseId']);
  assert.equal(typeof reply.leaseId, 'string');
  assert.ok(reply.leaseId.length > 0);
  return reply.leaseId;
}
async function take(q, event, { surface, conversationId, workerId, code = OK } = {}) {
  const leaseId = await lease(q, surface, workerId);
  const { job, signal: ongoing } = await bounded(q.watch(leaseId, signal(), workerId), 'watch');
  assert.deepEqual(job, payload(event, conversationId));
  assert.equal(ongoing.aborted, false);
  assert.deepEqual(q.ack({ leaseId, code, workerId }), { accepted: true });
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
  assert.equal(JSON.parse(text).version, 2);
  assert.ok(!JSON.stringify(state).includes(binding.conversationId));
  for (const marker of [binding.agentapiPath, payload(events[0]).title, 'body-fixture-only']) {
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
  route = { ...binding, mode: DIRECT };
  assert.equal(q.enqueue(event), false); // Original target remains consumed after cancellation.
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
  assert.deepEqual(q.status().pausedChannels, ['direct']);
  assert.equal(q.enqueue(turn(2)), false);
  assert.equal(calls, 1);
  q.reconcile({ resetBackoff: true });
  assert.deepEqual(q.status().pausedChannels, []);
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

const routed = (event, target) => ({ ...event, target, conversationId: 'untrusted-event-fixture' });
const routeTarget = ({ target }) => ({ ...binding, mode: PULL, conversationId: `target-${target}` });

test('task-13: route targets reserve the same turn and pending UUID independently across restarts', async t => {
  const { open, close } = fixture(t);
  const events = [turn(8), pending('approvalRequest', randomUUID()), pending('questionRequest', randomUUID())];
  const start = () => open({ route: routeTarget });
  let q = start();
  q.baseline('session-a', 6);
  for (const target of ['A', 'B']) {
    assert.equal(q.enqueue(routed(turn(6), target)), false);
    for (const e of events) {
      assert.equal(q.enqueue(routed(e, target)), true);
      assert.equal(q.enqueue({ ...routed(e, target), conversationId: 'another-hint' }), false);
      await take(q, e, { conversationId: `target-${target}` });
    }
    await close(q);
    q = start();
  }
  for (const target of ['A', 'B']) {
    for (const e of [turn(7), ...events]) assert.equal(q.enqueue(routed(e, target)), false);
    assert.equal(q.enqueue(routed(turn(9), target)), true);
  }
  for (const target of ['A', 'B']) await take(q, turn(9), { conversationId: `target-${target}` });
});

test('task-13: v1 turns migrate to session floors and v1 pending triples block every target after migration', async t => {
  const { open, close, directory } = fixture(t);
  const id = randomUUID(), req = pending('questionRequest', id);
  const file = join(directory, 'push-cursors.json');
  mkdirSync(directory, { mode: 0o700 });
  writeFileSync(file, JSON.stringify({ version: 1, turns: [['session-a', 10]], pending: [['session-a', req.type, id]] }), { mode: 0o600, flag: 'wx' });
  for (const target of ['A', 'B']) {
    const q = open({ route: routeTarget });
    assert.equal(q.enqueue(routed(turn(10), target)), false);
    assert.equal(q.enqueue(routed(req, target)), false);
    for (const e of [turn(11), pending('approvalRequest', id), { ...req, sessionId: 'session-b' }]) {
      assert.equal(q.enqueue(routed(e, target)), true);
      await take(q, e, { conversationId: `target-${target}` });
    }
    await close(q);
    const text = readFileSync(file, 'utf8');
    assert.equal(JSON.parse(text).version, 2);
    assert.doesNotMatch(text, /"(?:body|title|path|agentapiPath)"\s*:/i);
    for (const marker of [binding.agentapiPath, 'body-fixture-only', 'title-fixture-only', 'untrusted-event-fixture']) {
      assert.ok(!text.includes(marker), `cursor exposed ${marker}`);
    }
  }
});

for (const surface of ['app', 'cli', 'ide']) test(`task-13: explicit ${surface} never falls back to the wrong pull`, async t => {
  const q = fixture(t).open({ route: () => ({ ...binding, mode: PULL, surface }) });
  assert.equal(q.enqueue(turn(1)), true);
  assert.deepEqual(await probeEmpty(q, surface === 'app' ? 'cli' : undefined), { leaseId: null });
  await take(q, turn(1), { surface, workerId: randomUUID() });
});

test('task-13: unspecified route prefers a waiting app over an earlier cli, then uses cli alone', async t => {
  const q = fixture(t).open(), ac = new AbortController();
  const cli = randomUUID(), app = randomUUID();
  const parked = q.pull(ac.signal, 'cli', cli);
  try {
    const chosen = lease(q, undefined, app);
    assert.equal(q.enqueue(turn(1)), true);
    const leaseId = await chosen;
    assert.deepEqual((await q.watch(leaseId, signal(), app)).job, payload(turn(1)));
    assert.deepEqual(q.ack({ leaseId, workerId: app, code: OK }), { accepted: true });
    assert.equal(q.enqueue(turn(2)), true);
    const next = (await bounded(parked, 'remaining cli')).leaseId;
    assert.deepEqual((await q.watch(next, signal(), cli)).job, payload(turn(2)));
    assert.deepEqual(q.ack({ leaseId: next, workerId: cli, code: OK }), { accepted: true });
  } finally { ac.abort(); }
});

test('task-13: relay counts deduplicate worker IDs per surface through pull, lease and watch; only the owner can use a lease', async t => {
  const q = fixture(t).open({ route: () => ({ ...binding, mode: PULL, surface: 'app' }) });
  const owner = randomUUID(), other = randomUUID(), ac = new AbortController();
  const counts = (app, cli) => {
    const relays = q.status().relays;
    for (const [surface, expected] of Object.entries({ app, cli, ide: 0 })) {
      assert.deepEqual(relays.filter(r => r.surface === surface), [{ surface, count: expected }]);
    }
  };
  const extra = new AbortController();
  const requests = [q.pull(ac.signal, 'app', owner), q.pull(ac.signal, 'app', owner), q.pull(ac.signal, 'cli', other)];
  try {
    const secondApp = q.pull(extra.signal, 'app', other);
    counts(2, 1);
    extra.abort();
    assert.deepEqual(await bounded(secondApp, 'second app disconnected'), { leaseId: null });
    counts(1, 1);
    assert.equal(q.enqueue(turn(1)), true);
    const { leaseId } = await bounded(Promise.race(requests), 'deduplicated app lease');
    assert.ok(leaseId);
    counts(1, 1);
    ac.abort(); await Promise.all(requests);
    counts(1, 0);
    for (const stranger of [other, undefined]) await assert.rejects(q.watch(leaseId, signal(), stranger), { code: 'INVALID_LEASE' });
    const watched = await q.watch(leaseId, signal(), owner);
    assert.deepEqual(watched.job, payload(turn(1)));
    counts(1, 0);
    for (const stranger of [other, undefined]) assert.deepEqual(q.ack({ leaseId, code: OK, workerId: stranger }), { accepted: false });
    assert.equal(watched.signal.aborted, false);
    assert.deepEqual(q.ack({ leaseId, code: OK, workerId: owner }), { accepted: true });
    counts(0, 0);
  } finally { extra.abort(); ac.abort(); }
});

for (const surface of ['app', 'cli', 'ide']) for (const code of ['MISSING_ENV', 'CONNECT_UNAVAILABLE']) {
  test(`task-13: ${surface} ${code} leaves queued work on the other surface deliverable`, async t => {
    const transient = code === 'CONNECT_UNAVAILABLE', other = surface === 'app' ? 'cli' : 'app';
    let clock = Date.now();
    const q = fixture(t).open({ now: () => clock, backoffMs: 500,
      route: e => ({ ...routeTarget(e), surface: e.target }) });
    const a = routed(turn(1), surface), b = routed(turn(1), other);
    const options = { surface, workerId: randomUUID(), conversationId: `target-${surface}` };
    assert.equal(q.enqueue(a), true);
    assert.equal(q.enqueue(b), true);
    await take(q, a, { ...options, code });
    assert.deepEqual(q.status().pausedChannels, transient ? [] : [surface]);
    assert.deepEqual(await probeEmpty(q, surface), { leaseId: null });
    await take(q, b, { surface: other, workerId: randomUUID(), conversationId: `target-${other}` });
    if (transient) { clock += 500; await take(q, a, options); }
    else {
      assert.equal(q.enqueue(routed(turn(2), surface)), false);
      q.reconcile({ resetBackoff: true });
      assert.deepEqual(q.status().pausedChannels, []);
      assert.equal(q.enqueue(routed(turn(2), surface)), false, 'paused target must consume its own cursor');
      const fresh = routed(turn(3), surface);
      assert.equal(q.enqueue(fresh), true);
      await take(q, fresh, options);
    }
  });
}

for (const change of ['revoke', 'switch']) test(`task-13: ${change} cancels only the affected target's active and queued work`, async t => {
  let app = { ...binding, conversationId: 'target-app', mode: PULL, surface: 'app' };
  const q = fixture(t).open({ route: e => e.target === 'app' ? app : { ...routeTarget(e), surface: 'cli' } });
  for (const target of ['app', 'cli']) assert.equal(q.enqueue(routed(turn(2), target)), true);
  const owner = randomUUID(), leaseId = await lease(q, 'app', owner);
  const watched = await q.watch(leaseId, signal(), owner);
  assert.deepEqual(watched.job, payload(turn(2), 'target-app'));
  assert.equal(q.enqueue(routed(turn(3), 'app')), true);
  app = change === 'switch' ? { ...app, surface: 'cli' } : null;
  q.reconcile();
  await until(() => watched.signal.aborted, 'cancel changed relay');
  assert.deepEqual(q.ack({ leaseId, code: OK, workerId: owner }), { accepted: false });
  await take(q, turn(2), { surface: 'cli', conversationId: 'target-cli', workerId: randomUUID() });
  assert.equal(q.status().queueLength, 0);
});

const laneRoute = e => e.target === DIRECT ? { ...routeTarget(e), mode: DIRECT } : { ...routeTarget(e), surface: e.target };
const laneEvent = (seq, lane) => routed(turn(seq, `session-${lane}-${seq}`), lane);

for (const surface of ['app', 'cli', 'ide']) test(`task-18: ${surface} admits only one active lease across workers`, async t => {
  const q = fixture(t).open({ route: laneRoute });
  const first = laneEvent(1, surface), next = laneEvent(2, surface), owner = randomUUID();
  assert.equal(q.enqueue(first), true);
  assert.equal(q.enqueue(next), true);
  const id = await lease(q, surface, owner);
  assert.deepEqual(await probeEmpty(q, surface), { leaseId: null });
  assert.deepEqual((await q.watch(id, signal(), owner)).job, payload(first, `target-${surface}`));
  assert.deepEqual(await probeEmpty(q, surface), { leaseId: null });
  assert.deepEqual(q.ack({ leaseId: id, workerId: owner, code: OK }), { accepted: true });
  await take(q, next, { surface, conversationId: `target-${surface}` });
});

test('task-18: held App watch and direct send allow CLI and IDE to finish; direct sends stay serial', async t => {
  const started = deferred(), release = deferred(), sent = [];
  const q = fixture(t).open({ route: laneRoute, leaseMs: 10000, deliver: async job => {
    sent.push(job); started.resolve(); await release.promise; return OK;
  } });
  const app = laneEvent(1, 'app');
  assert.equal(q.enqueue(app), true);
  const id = await lease(q, 'app');
  const watched = await q.watch(id, signal());
  assert.deepEqual(watched.job, payload(app, 'target-app'));
  for (const [seq, lane] of [[1, DIRECT], [2, DIRECT], [1, 'cli'], [1, 'ide']]) {
    assert.equal(q.enqueue(laneEvent(seq, lane)), true);
  }
  try {
    await bounded(started.promise, 'first direct send while App is watching');
    const relays = await Promise.all(['cli', 'ide'].map(async surface => {
      const leaseId = await lease(q, surface);
      const relay = await q.watch(leaseId, signal());
      assert.deepEqual(relay.job, payload(turn(1), `target-${surface}`));
      return { leaseId, relay };
    }));
    for (const { leaseId, relay } of relays) {
      assert.equal(relay.signal.aborted, false);
      assert.deepEqual(q.ack({ leaseId, code: OK }), { accepted: true });
    }
    assert.deepEqual(sent, [payload(turn(1), 'target-direct')]);
    assert.equal(watched.signal.aborted, false);
    assert.deepEqual(q.ack({ leaseId: id, code: OK }), { accepted: true });
  } finally { release.resolve(); }
  await until(() => q.status().queueLength === 0, 'drain direct lane');
  assert.deepEqual(sent, [payload(turn(1), 'target-direct'), payload(turn(2), 'target-direct')]);
});

test('task-18: cancelling one active watch preserves the other watch and its worker ownership', async t => {
  const q = fixture(t).open({ route: laneRoute, leaseMs: 10000 });
  const app = randomUUID(), cli = randomUUID();
  for (const lane of ['app', 'cli']) assert.equal(q.enqueue(laneEvent(1, lane)), true);
  const appId = await lease(q, 'app', app), appWatch = await q.watch(appId, signal(), app);
  const cliId = await lease(q, 'cli', cli);
  for (const stranger of [app, undefined]) await assert.rejects(q.watch(cliId, signal(), stranger), { code: 'INVALID_LEASE' });
  const cliWatch = await q.watch(cliId, signal(), cli);
  assert.deepEqual(cliWatch.job, payload(turn(1), 'target-cli'));
  q.cancel(e => e.target === 'app');
  assert.equal(appWatch.signal.aborted, true);
  assert.deepEqual(q.ack({ leaseId: appId, workerId: app, code: OK }), { accepted: false });
  for (const stranger of [app, undefined]) assert.deepEqual(q.ack({ leaseId: cliId, workerId: stranger, code: OK }), { accepted: false });
  assert.equal(cliWatch.signal.aborted, false);
  assert.deepEqual(q.ack({ leaseId: cliId, workerId: cli, code: OK }), { accepted: true });
});

for (const cap of [4, 64]) test(`task-18: workerless App backlog leaves room for other lanes within total cap ${cap}`, async t => {
  const direct = deferred(), q = fixture(t).open({ route: laneRoute, maxQueue: cap === 64 ? 100 : cap,
    deliver: job => { direct.resolve(job); return OK; } });
  for (let seq = 1; seq <= cap + 2; seq++) {
    q.enqueue(laneEvent(seq, 'app'));
    assert.ok(q.status().queueLength <= cap);
  }
  assert.ok(q.status().queueLength > 0, 'App backlog was not admitted');
  for (const lane of ['cli', 'ide', DIRECT]) {
    assert.equal(q.enqueue(laneEvent(1, lane)), true, `admit ${lane} despite App backlog`);
    assert.ok(q.status().queueLength <= cap);
  }
  assert.deepEqual(await bounded(direct.promise, 'deliver direct amid congestion'), payload(turn(1), 'target-direct'));
  for (const surface of ['cli', 'ide']) await take(q, laneEvent(1, surface), { surface, conversationId: `target-${surface}` });
});

test('task-18: congestion never evicts the only in-flight job to admit another surface', async t => {
  const q = fixture(t).open({ route: laneRoute, maxQueue: 1 });
  assert.equal(q.enqueue(laneEvent(1, 'app')), true);
  const id = await lease(q, 'app'), watched = await q.watch(id, signal());
  assert.equal(q.enqueue(laneEvent(1, 'ide')), false);
  assert.equal(q.status().queueLength, 1);
  assert.equal(watched.signal.aborted, false);
  assert.deepEqual(q.ack({ leaseId: id, code: OK }), { accepted: true });
});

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

test('restart reclaims verified orphan/archived member cursors but preserves cold and unverifiable owners', async t => {
  const f = fixture(t), initial = f.open(), root = 'keep-lead', revoked = 'revoked-lead', active = 'active-lead';
  const ids = [root, 'cold-member', 'revoked-member', 'archived-member', 'failed-member', 'legacy-missing', 'unavailable', 'wrong-header'];
  for (const id of ids) { initial.baseline(id, 5); initial.enqueue(turn(8, id)); }
  await f.close(initial);
  const grants = new Set([root, active]);
  const child = (id, parentSession) => ({ id, origin: 'subagent', parentSession, delegationDepth: 1 });
  const persisted = new Map([
    ['cold-member', child('cold-member', root)], ['revoked-member', child('revoked-member', revoked)],
    ['archived-member', child('archived-member', root)], ['failed-member', child('failed-member', active)],
    ['wrong-header', child('not-the-requested-id', revoked)],
  ]);
  const lead = { id: active, session: { id: active, header: { id: active }, seq: 0 } };
  const teams = { tryMembership: a => a === lead ? { root: a, role: 'lead' } : undefined,
    listMembers: () => [{ id: active, role: 'lead' }, { id: 'failed-member', role: 'teammate', status: 'failed' }] };
  const arch = ['archived-member'], agents = new Map([[active, lead]]);
  const ctx = { agents, workspaceRegistry: { archivedSessionIds: arch }, get(key) {
    if (key === 'agentTeams') return teams;
    if (key === 'sessionPersistence') return { async stat(id) {
      if (id === 'unavailable') throw new Error('metadata unavailable');
      return persisted.has(id) ? { header: persisted.get(id) } : undefined;
    } };
  } };
  const store = { directory: f.directory, isAuthorized: id => grants.has(id), authorizedSessionIds: () => [...grants] };
  const push = createReversePush(ctx, store, { isArchived: id => arch.includes(id), checkTeamScope: () => false });
  try { await push.start(); push.detached(lead); await push.start(); }
  finally { await push.stop(); }
  const q = f.open();
  assert.deepEqual(new Set(q.cursorIds()), new Set([root, 'cold-member', 'unavailable', 'wrong-header']));
  assert.equal(q.enqueue(turn(8, root)), false, 'root turn remains deduplicated');
  assert.equal(q.enqueue(turn(8, 'cold-member')), false, 'cold member turn remains deduplicated');
  assert.equal(q.enqueue(turn(8, 'revoked-member')), true, 'revoked slot permits a new reservation');
});

test('revoking a Lead reclaims its cold member’s first-turn cursor without persistence lookup', async t => {
  const f = fixture(t), id = 'first-child', parent = 'owner-lead';
  const session = { id, header: { id, origin: 'subagent', parentSession: parent }, seq: 0 };
  const agent = { id, session }, agents = new Map([[id, agent]]);
  const scope = { sessionId: parent, memberId: id, target: 'worker', teamId: parent };
  const config = { enabled: true, mode: PULL, events: { turnEnd: true }, agentapiPath: binding.agentapiPath };
  let authorized = true;
  const core = { isArchived: () => false, teamScope: a => a === agent ? scope : null, checkTeamScope: () => authorized,
    takeTeamOrigin: () => ({ kind: 'plugin:@local/dsh-external-bridge', senderConversationId: binding.conversationId }), readTitleSafe: () => 'Fixture' };
  const store = { directory: f.directory, isEnabled: () => true, isAuthorized: x => authorized && x === parent,
    authorizedSessionIds: () => authorized ? [parent] : [], getAuthorization: () => authorized ? { push: { mode: 'inherit' } } : null, getPushConfig: () => config };
  const push = createReversePush({ agents, workspaceRegistry: { archivedSessionIds: [] } }, store, core);
  try {
    await push.start();
    const emit = (type, data, metadata = {}) => push.onEvent(session, { seq: session.seq++, type, data, ...metadata });
    emit('turn/start', { turn: 1 }); emit('user/message', {}, { surfaceOp: 'append' }); emit('turn/end', { turn: 1 });
    const { leaseId } = await bounded(push.rpc('push_pull', {}, signal()), 'first-turn lease');
    await push.rpc('push_watch', { leaseId }, signal());
    assert.deepEqual(push.rpc('push_ack', { leaseId, code: OK }, signal()), { accepted: true });
    const cursor = () => JSON.parse(readFileSync(join(f.directory, 'push-cursors.json'), 'utf8'));
    assert.deepEqual(cursor().floors, []); assert.deepEqual(cursor().turns, [[id, binding.conversationId, 2]]);
    agents.delete(id); push.detached(agent);
    authorized = false;
    await push.forget(parent);
    assert.deepEqual(cursor().turns, []);
  } finally { await push.stop(); }
});

test('revoke during startup sweep retires already classified stored members', async t => {
  const f = fixture(t), initial = f.open(), parent = 'race-lead', member = 'race-child';
  for (const id of [member, ...Array.from({ length: 4 }, (_, i) => 'blocked-' + i)]) initial.baseline(id, 5);
  await f.close(initial);
  const blocked = deferred(), release = deferred(); let probes = 0;
  let authorized = true;
  const ctx = { agents: new Map(), workspaceRegistry: { archivedSessionIds: [] }, get: key => key === 'sessionPersistence' ? {
    async stat(id) {
      if (id === member) return { header: { id, origin: 'subagent', parentSession: parent } };
      if (++probes === 4) blocked.resolve();
      await release.promise;
      return { header: { id: 'unrelated' } };
    },
  } : undefined };
  const store = { directory: f.directory, isAuthorized: id => authorized && id === parent, authorizedSessionIds: () => authorized ? [parent] : [] };
  const push = createReversePush(ctx, store, { isArchived: () => false, checkTeamScope: () => false });
  try {
    const startup = push.start(); await bounded(blocked.promise, 'startup metadata sweep');
    authorized = false;
    const revoke = push.forget(parent); release.resolve();
    await Promise.all([startup, revoke]);
  } finally { release.resolve(); await push.stop(); }
  assert.equal(f.open().hasCursor(member), false);
});
