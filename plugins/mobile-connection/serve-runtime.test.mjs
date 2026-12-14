import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { spawnSync } from 'node:child_process';
import { classifyStatus, createOrphanReclaimer, createServeRuntime, createTailscaleAdapter } from './serve-runtime.mjs';

const authority = 'device.example.test:18443';
const socketPath = '/tmp/synthetic-private/s';
const target = `unix:${socketPath}`;
function matching() { return { Foreground: { synthetic: { TCP: { 18443: { HTTPS: true } }, Web: { [authority]: { Handlers: { '/': { Proxy: target } } } } } } }; }
function background(port = '18781') { return { TCP: { [port]: { HTTPS: true } }, Web: { [`other.example.test:${port}`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:9000' } } } } }; }
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
class Child extends EventEmitter {
  kills = [];
  kill(signal) { this.kills.push(signal); queueMicrotask(() => this.emit('exit', null, signal)); return true; }
}
function setup({ statuses = [{}, {}, matching()], createProxy, child = new Child(), timeoutMs = 100, startupMs = 300, pollMs = 10 } = {}) {
  let calls = 0, stopped = 0, launched;
  const proxy = { socketPath, stop: async () => { stopped++; }, failed: new Promise(() => {}) };
  const adapter = {
    status: async () => statuses[Math.min(calls++, statuses.length - 1)],
    launch: args => { launched = args; return child; },
  };
  const runtime = createServeRuntime({ authority, createProxy: createProxy ?? (async () => proxy), adapter, timeoutMs, startupMs, pollMs });
  return { runtime, child, proxy, get stopped() { return stopped; }, get launched() { return launched; } };
}

test('diagnostics separate status deadlines, failures, conflicts and readiness timeout', async () => {
  for (const [statuses, expected] of [
    [[{ unexpected: true }], { stage: 'preflight', code: 'status-conflict' }],
    [[{}, { unexpected: true }], { stage: 'prelaunch', code: 'status-conflict' }],
    [[{}, {}, { unexpected: true }], { stage: 'readiness', code: 'status-conflict' }],
    [[{}, {}, {}], { stage: 'readiness', code: 'timeout' }],
  ]) {
    const x = setup({ statuses, startupMs: 15, pollMs: 2 }); await assert.rejects(x.runtime.start());
    assert.deepEqual(x.runtime.diagnostic, expected);
  }
  for (const [status, code] of [[() => Promise.reject(Error('SECRET')), 'status-failed'], [() => new Promise(() => {}), 'status-timeout']]) {
    const x = createServeRuntime({ authority, timeoutMs: 10, adapter: { status, launch() {} }, createProxy() {} });
    await assert.rejects(x.start(), /^Error: Serve unavailable$/);
    assert.deepEqual(x.diagnostic, { stage: 'preflight', code });
  }
  for (const [inner, outer] of [[5, 30], [30, 5]]) {
    const adapter = createTailscaleAdapter({ statusTimeoutMs: inner, spawn: () => { const child = new Child(); child.stdout = new PassThrough(); return child; } });
    const x = createServeRuntime({ authority, adapter, timeoutMs: outer, createProxy() {} });
    await assert.rejects(x.start()); assert.deepEqual(x.diagnostic, { stage: 'preflight', code: 'status-timeout' });
  }
});

test('proxy, child and monitor failures retain only their first fixed code', async () => {
  const p = setup({ createProxy: () => Promise.reject(Error('token=SECRET /private/path')) });
  await assert.rejects(p.runtime.start()); assert.deepEqual(p.runtime.diagnostic, { stage: 'proxy', code: 'create-failed' });
  assert.equal(p.runtime.cleanupUnconfirmed, true);
  const child = new Child();
  const x = setup({ child }); await x.runtime.start(); child.emit('error', Error('SECRET')); child.emit('exit', 1);
  await x.runtime.failed; await x.runtime.stop(); assert.deepEqual(x.runtime.diagnostic, { stage: 'launch', code: 'child-error' });
  const y = setup({ statuses: [{}, {}, matching(), {}], pollMs: 2 }); await y.runtime.start();
  await y.runtime.failed; await y.runtime.stop(); assert.deepEqual(y.runtime.diagnostic, { stage: 'monitor', code: 'mapping-mismatch' });
  let resolve;
  const z = createServeRuntime({ authority, adapter: { status: () => new Promise(r => { resolve = r; }), launch() {} }, createProxy() {} });
  const start = z.start(); await Promise.resolve(); await z.stop(); resolve({ unexpected: true }); await assert.rejects(start);
  assert.equal(z.diagnostic, null); assert.equal(z.cleanupUnconfirmed, false);
});

test('status classifier rejects unrelated, funnel and unsupported shapes', () => {
  assert.equal(classifyStatus({}, authority, socketPath), 'empty');
  assert.equal(classifyStatus({ AllowFunnel: {} }, authority, socketPath), 'empty');
  assert.equal(classifyStatus(matching(), authority, socketPath), 'matching');
  const changed = matching(); changed.Foreground.synthetic.Web[authority].Handlers['/'].Proxy = 'unix:/tmp/other';
  assert.equal(classifyStatus(changed, authority, socketPath), 'conflict');
  assert.equal(classifyStatus({ ...matching(), AllowFunnel: { [authority]: true } }, authority, socketPath), 'conflict');
  assert.equal(classifyStatus({ ...matching(), Other: true }, authority, socketPath), 'conflict');
  const extra = matching(); extra.Foreground.other = {};
  assert.equal(classifyStatus(extra, authority, socketPath), 'conflict');
});

test('only known disjoint background HTTPS root proxies can coexist', () => {
  const existing = background(), snapshot = structuredClone(existing);
  assert.equal(classifyStatus(existing, authority, socketPath), 'empty');
  assert.equal(classifyStatus({ ...existing, ...matching() }, authority, socketPath), 'matching');
  const extra = background('19000');
  const multiple = { TCP: { ...existing.TCP, ...extra.TCP }, Web: { ...existing.Web, ...extra.Web } };
  assert.equal(classifyStatus({ ...multiple, ...matching() }, authority, socketPath), 'matching');
  assert.equal(classifyStatus({ TCP: {}, Web: {}, Foreground: {} }, authority, socketPath), 'empty');
  assert.deepEqual(existing, snapshot, 'classification must not mutate external configuration');
  const defaultPort = background('443');
  assert.equal(classifyStatus(defaultPort, authority, socketPath), 'empty');
});

test('target port conflicts and ambiguous background shapes are rejected', () => {
  const cases = [background('18443'), { TCP: {} }, { Web: {} }, { TCP: [], Web: {} },
    { ...background(), Other: {} }, { ...background(), AllowFunnel: { 'other.example.test:18781': true } },
    { ...background(), AllowFunnel: { [authority]: false } }, { ...background(), Foreground: { other: background('19000') } },
    { ...background(), ...matching(), Foreground: { ...matching().Foreground, other: background('19000') } }];
  for (const mutate of [
    s => { s.TCP['18781'] = { HTTP: true }; },
    s => { s.TCP['18781'] = { TCPForward: '127.0.0.1:9000' }; },
    s => { s.TCP['18781'].Unknown = true; },
    s => { s.TCP['018443'] = { HTTPS: true }; },
    s => { s.TCP['18443'] = { HTTP: true }; },
    s => { s.TCP['18443'] = { TCPForward: '127.0.0.1:9000' }; },
    s => { s.Web['foreign.example.test:18443'] = s.Web['other.example.test:18781']; },
    s => { s.Web['foreign.example.test:18781'] = s.Web['other.example.test:18781']; },
    s => { delete s.TCP['18781']; },
    s => { s.Web = {}; },
    s => { s.Web['other.example.test:18781'].Extra = true; },
    s => { s.Web['other.example.test:18781'].Handlers['/extra'] = { Proxy: 'synthetic' }; },
    s => { s.Web['other.example.test:18781'].Handlers['/'] = { Path: '/synthetic' }; },
    s => { s.Web['other.example.test:18781'].Handlers['/'].Proxy = ''; },
    s => { s.Web['other.example.test:018781'] = s.Web['other.example.test:18781']; delete s.Web['other.example.test:18781']; },
  ]) { const value = background(); mutate(value); cases.push(value); }
  for (const value of cases) assert.equal(classifyStatus(value, authority, socketPath), 'conflict');
  assert.equal(classifyStatus(matching(), authority, undefined), 'conflict');
});

test('authority aliases and malformed ports cannot hide a target collision', () => {
  for (const key of ['alias.example.test:18443', '[::1]:18443', '127.0.0.1:18443', 'OTHER.example.test:18443',
    'other.example.test:018443', 'other.example.test:18443/path', 'other.example.test:18443?x=1',
    'other.example.test:18443#x', 'user@other.example.test:18781', 'OTHER.example.test:18781',
    'other.example.test:65536', 'other.example.test:0', 'other.example.test:', 'other.example.test',
    '[::1]:18781', '127.0.0.1:18781', 'bad..example:18781', '-bad.example:18781', 'bad-.example:18781', `${'a'.repeat(64)}.example:18781`,
    'other.example.test:18781\\\\extra', 'other.example.test:18781\n']) {
    const value = background(); value.Web = { [key]: value.Web['other.example.test:18781'] };
    assert.equal(classifyStatus(value, authority, socketPath), 'conflict', key);
  }
  for (const mutate of [
    s => { s.Foreground.synthetic.TCP['18443'].HTTPS = false; },
    s => { s.Foreground.synthetic.Web[authority].Handlers['/'].Proxy = target + '-other'; },
    s => { s.Foreground.synthetic.Web['alias.example.test:18443'] = s.Foreground.synthetic.Web[authority]; delete s.Foreground.synthetic.Web[authority]; },
    s => { s.Foreground.synthetic.Web[authority].Handlers['/extra'] = { Proxy: target }; },
    s => { s.Foreground.synthetic.AllowFunnel = {}; },
  ]) { const value = { ...background(), ...matching() }; mutate(value); assert.equal(classifyStatus(value, authority, socketPath), 'conflict'); }
});

test('owned child exit cannot adopt the remaining background configuration', async () => {
  const existing = background(); const x = setup({ statuses: [existing, existing, { ...existing, ...matching() }] });
  await x.runtime.start(); x.child.emit('exit', 1, null);
  assert.equal(await x.runtime.failed, 'serve-failed'); await x.runtime.stop();
  assert.equal(x.stopped, 1); assert.deepEqual(x.child.kills, []); assert.deepEqual(existing, background());
});

test('background additions and removals leave owned foreground running and untouched', async () => {
  const before = background(), after = background('19000');
  const both = { TCP: { ...before.TCP, ...after.TCP }, Web: { ...before.Web, ...after.Web } };
  const statuses = [before, before, { ...before, ...matching() }, { ...both, ...matching() }, { ...after, ...matching() }, matching()];
  const snapshot = structuredClone(statuses);
  const x = setup({ statuses, pollMs: 5 });
  try {
    await x.runtime.start(); await pause(35);
    assert.equal(x.runtime.phase, 'ready'); assert.equal(x.stopped, 0);
  } finally { await x.runtime.stop(); }
  assert.deepEqual(statuses, snapshot); assert.deepEqual(x.child.kills, ['SIGTERM']); assert.equal(x.stopped, 1);
});

test('never adopts preexisting foreground and rejects target races before or after launch', async () => {
  const existing = background();
  const preexisting = setup({ statuses: [{ ...existing, ...matching() }] });
  await assert.rejects(preexisting.runtime.start(), /Serve unavailable/);
  assert.equal(preexisting.launched, undefined); assert.deepEqual(preexisting.child.kills, []);
  for (const observed of [background('18443'), { ...existing, ...matching() }]) {
    const prelaunch = setup({ statuses: [existing, observed] });
    await assert.rejects(prelaunch.runtime.start(), /Serve unavailable/);
    assert.equal(prelaunch.launched, undefined); assert.equal(prelaunch.stopped, 1); assert.deepEqual(prelaunch.child.kills, []);
  }
  for (const conflict of [background('18443'), { ...existing, ...matching(), Foreground: { ...matching().Foreground, intruder: background('19000') } }]) {
    const x = setup({ statuses: [existing, existing, { ...existing, ...matching() }, conflict], pollMs: 5 });
    await x.runtime.start();
    assert.equal(await Promise.race([x.runtime.failed, pause(300).then(() => 'timeout')]), 'serve-failed');
    await x.runtime.stop(); assert.deepEqual(x.child.kills, ['SIGTERM']); assert.equal(x.stopped, 1);
  }
});

test('starts only after matching status and stops only own child', async () => {
  const x = setup(); await x.runtime.start();
  assert.equal(x.runtime.phase, 'ready');
  assert.deepEqual(x.launched, { port: '18443', socketPath });
  await Promise.all([x.runtime.stop(), x.runtime.stop()]);
  assert.equal(x.stopped, 1); assert.deepEqual(x.child.kills, ['SIGTERM']);
  assert.equal(x.runtime.phase, 'stopped');
  await assert.rejects(x.runtime.start(), /Serve unavailable/);
});

test('pre-existing configuration refuses to create proxy or launch', async () => {
  let created = false;
  const x = setup({ statuses: [matching()], createProxy: async () => { created = true; } });
  await assert.rejects(x.runtime.start(), /^Error: Serve unavailable$/);
  assert.equal(created, false); assert.equal(x.launched, undefined); assert.deepEqual(x.child.kills, []);
});

test('conflicting post-launch status and child exit fail closed', async () => {
  const x = setup({ statuses: [{}, {}, { TCP: {} }] });
  await assert.rejects(x.runtime.start(), /Serve unavailable/);
  assert.equal(x.stopped, 1); assert.deepEqual(x.child.kills, ['SIGTERM']);
  const y = setup(); await y.runtime.start();
  const failure = y.runtime.failed; y.child.emit('exit', 1, null);
  assert.equal(await failure, 'serve-failed'); await y.runtime.stop();
  assert.equal(y.stopped, 1); assert.deepEqual(y.child.kills, []);
});

test('status changes or failure after readiness shut down proxy', async () => {
  const x = setup({ statuses: [{}, {}, matching(), { unexpected: true }], pollMs: 5 });
  await x.runtime.start();
  assert.equal(await Promise.race([x.runtime.failed, pause(500).then(() => 'timeout')]), 'serve-failed');
  await x.runtime.stop(); assert.equal(x.stopped, 1);
});

test('late proxy after timeout is closed and never launched', async () => {
  let release, closed = 0;
  const pending = new Promise(resolve => { release = resolve; });
  const x = setup({ createProxy: () => pending, timeoutMs: 15 });
  await assert.rejects(x.runtime.start(), /Serve unavailable/);
  await assert.rejects(x.runtime.stop(), /Serve unavailable/); // cleanup still unconfirmed
  release({ socketPath, stop: async () => { closed++; } });
  await pause(5); assert.equal(closed, 1); assert.equal(x.launched, undefined);
});

test('bounded shutdown escalates only owned child', async () => {
  class Stubborn extends Child {
    kill(signal) { this.kills.push(signal); if (signal === 'SIGKILL') queueMicrotask(() => this.emit('exit', null, signal)); return true; }
  }
  const child = new Stubborn(); const x = setup({ child, timeoutMs: 15 });
  await x.runtime.start(); await x.runtime.stop();
  assert.deepEqual(child.kills, ['SIGTERM', 'SIGKILL']); assert.equal(x.stopped, 1);
});

test('invalid proxy return is closed before startup fails', async () => {
  let closed = 0;
  const x = setup({ createProxy: async () => ({ socketPath: 'relative', stop: async () => { closed++; } }) });
  await assert.rejects(x.runtime.start(), /Serve unavailable/);
  assert.equal(closed, 1); assert.equal(x.launched, undefined);
});

test('child error does not mean exit and escalation still occurs', async () => {
  class ErrorChild extends Child {
    kill(signal) {
      this.kills.push(signal);
      if (signal === 'SIGTERM') queueMicrotask(() => this.emit('error', Error('synthetic')));
      else queueMicrotask(() => this.emit('exit', null, signal));
      return true;
    }
  }
  const child = new ErrorChild(); const x = setup({ child, timeoutMs: 15 });
  await x.runtime.start(); child.emit('error', Error('synthetic'));
  assert.equal(await x.runtime.failed, 'serve-failed'); await x.runtime.stop();
  assert.deepEqual(child.kills, ['SIGTERM', 'SIGKILL']); assert.equal(x.stopped, 1);
});

test('already exited child never becomes ready', async () => {
  const child = new Child(); child.exitCode = 1;
  const x = setup({ child });
  await assert.rejects(x.runtime.start(), /Serve unavailable/);
  assert.equal(x.stopped, 1); assert.deepEqual(child.kills, []);
});

test('proxy failure and status timeout trigger fail closed', async () => {
  let notify, closed = 0, calls = 0;
  const child = new Child();
  const runtime = createServeRuntime({ authority, timeoutMs: 20, pollMs: 5,
    createProxy: async () => ({ socketPath, stop: async () => { closed++; }, failed: new Promise(resolve => { notify = resolve; }) }),
    adapter: { launch: () => child, status: async () => (++calls <= 2 ? {} : matching()) },
  });
  await runtime.start(); notify();
  assert.equal(await runtime.failed, 'serve-failed'); await runtime.stop();
  assert.equal(closed, 1); assert.deepEqual(child.kills, ['SIGTERM']);
  const y = createServeRuntime({ authority, timeoutMs: 15, createProxy: async () => { throw Error('not reached'); },
    adapter: { status: () => new Promise(() => {}), launch: () => { throw Error('not reached'); } },
  });
  await assert.rejects(y.start(), /^Error: Serve unavailable$/);
  assert.equal(y.phase, 'stopped');
});

test('CLI adapter uses exact argv, drains bounded JSON, no shell', async () => {
  const calls = [];
  function fakeSpawn(exe, args, opts) {
    const child = new Child(); calls.push({ exe, args, opts, child });
    if (args[1] === 'status') {
      child.stdout = new PassThrough();
      queueMicrotask(() => { child.stdout.end('{}'); child.stdout.on('end', () => child.emit('close', 0)); });
    }
    return child;
  }
  const adapter = createTailscaleAdapter({ executable: '/synthetic/tailscale', spawn: fakeSpawn });
  assert.deepEqual(await adapter.status(), {});
  adapter.launch({ port: '18443', socketPath });
  assert.deepEqual(calls.map(x => x.args), [['serve', 'status', '--json'], ['serve', '--https=18443', target]]);
  assert.ok(calls.every(x => x.opts.shell === false));
  assert.deepEqual(calls[1].opts.stdio, ['ignore', 'ignore', 'ignore']);
});

test('CLI adapter bounds status output and terminates only status child', async () => {
  let child;
  const adapter = createTailscaleAdapter({ maxStatusBytes: 5, spawn: () => {
    child = new Child(); child.stdout = new PassThrough();
    queueMicrotask(() => child.stdout.write('123456'));
    return child;
  } });
  await assert.rejects(adapter.status(), /Serve unavailable/);
  assert.deepEqual(child.kills, ['SIGKILL']);
});

test('monitor tolerates transient status timeouts/failures, resets streak on match, and fails after threshold', async () => {
  let calls = 0;
  const seq = [
    async () => ({}),
    async () => ({}),
    async () => matching(),
    () => new Promise(() => {}), // monitor #1: timeout (1/3)
    async () => { throw Error('SECRET transient'); }, // monitor #2: failed (2/3)
    async () => matching(), // monitor #3: match -> resets streak to 0
    () => new Promise(() => {}), // monitor #4: timeout (1/3)
    () => new Promise(() => {}), // monitor #5: timeout (2/3)
    async () => matching(), // monitor #6: match -> resets streak to 0
  ];
  const child = new Child();
  let stopped = 0;
  const runtime = createServeRuntime({
    authority,
    timeoutMs: 15,
    statusTimeoutMs: 15,
    pollMs: 2,
    monitorPollMs: 5,
    monitorMaxFailures: 3,
    createProxy: async () => ({ socketPath, stop: async () => { stopped++; }, failed: new Promise(() => {}) }),
    adapter: { status: () => seq[Math.min(calls++, seq.length - 1)](), launch: () => child },
  });
  try {
    await runtime.start();
    const deadline = Date.now() + 1000;
    while (calls < seq.length && Date.now() < deadline) await pause(10);
    assert.ok(calls >= seq.length, 'all transient monitor polls should have executed');
    assert.equal(runtime.phase, 'ready');
    assert.equal(runtime.diagnostic, null);
    assert.equal(stopped, 0);
    assert.deepEqual(child.kills, []);
  } finally { await runtime.stop(); }

  // Three consecutive timeouts must fail closed with monitor/status-timeout.
  let tCalls = 0;
  const tChild = new Child();
  let tStopped = 0;
  const tRuntime = createServeRuntime({
    authority,
    timeoutMs: 15,
    statusTimeoutMs: 12,
    pollMs: 2,
    monitorPollMs: 5,
    monitorMaxFailures: 3,
    createProxy: async () => ({ socketPath, stop: async () => { tStopped++; }, failed: new Promise(() => {}) }),
    adapter: {
      status: () => {
        tCalls++;
        if (tCalls <= 2) return Promise.resolve({});
        if (tCalls === 3) return Promise.resolve(matching());
        return new Promise(() => {});
      },
      launch: () => tChild,
    },
  });
  await tRuntime.start();
  assert.equal(await Promise.race([tRuntime.failed, pause(1000).then(() => 'timeout')]), 'serve-failed');
  await tRuntime.stop();
  assert.deepEqual(tRuntime.diagnostic, { stage: 'monitor', code: 'status-timeout' });
  assert.equal(tCalls, 6); // preflight, prelaunch, readiness, + 3 consecutive monitor timeouts
  assert.equal(tStopped, 1);
  assert.deepEqual(tChild.kills, ['SIGTERM']);
});

test('mapping-mismatch fails closed immediately even after tolerated transient monitor timeout', async () => {
  let calls = 0;
  const child = new Child();
  const runtime = createServeRuntime({
    authority,
    timeoutMs: 15,
    statusTimeoutMs: 12,
    pollMs: 2,
    monitorPollMs: 5,
    monitorMaxFailures: 3,
    createProxy: async () => ({ socketPath, stop: async () => {}, failed: new Promise(() => {}) }),
    adapter: {
      status: () => {
        calls++;
        if (calls <= 2) return Promise.resolve({});
        if (calls === 3) return Promise.resolve(matching());
        if (calls === 4) return new Promise(() => {}); // 1 tolerated timeout (must not poison diagnostic)
        return Promise.resolve({}); // immediate mapping-mismatch on next check
      },
      launch: () => child,
    },
  });
  await runtime.start();
  assert.equal(await Promise.race([runtime.failed, pause(1000).then(() => 'timeout')]), 'serve-failed');
  await runtime.stop();
  assert.deepEqual(runtime.diagnostic, { stage: 'monitor', code: 'mapping-mismatch' });
  assert.equal(calls, 5);
});

test('monitorPollMs decouples steady-state interval from startup pollMs and validates options', async () => {
  let calls = 0;
  const runtime = createServeRuntime({
    authority,
    timeoutMs: 15,
    statusTimeoutMs: 60,
    pollMs: 2,
    monitorPollMs: 120,
    createProxy: async () => ({ socketPath, stop: async () => {}, failed: new Promise(() => {}) }),
    adapter: {
      status: async () => {
        calls++;
        if (calls === 1) await pause(25); // slower than timeoutMs(15) but within statusTimeoutMs(60)
        return calls <= 2 ? {} : matching();
      },
      launch: () => new Child(),
    },
  });
  try {
    await runtime.start();
    assert.equal(calls, 3);
    await pause(40);
    assert.equal(calls, 3, 'steady-state monitor should wait for monitorPollMs rather than pollMs');
    const deadline = Date.now() + 1000;
    while (calls < 4 && Date.now() < deadline) await pause(10);
    assert.ok(calls >= 4, 'monitor should fire once monitorPollMs elapses');
  } finally { await runtime.stop(); }

  for (const bad of [
    { monitorPollMs: 0 },
    { monitorPollMs: 60001 },
    { statusTimeoutMs: 0 },
    { monitorMaxFailures: 0 },
    { monitorMaxFailures: 21 },
    { reclaimOrphan: 'not-a-fn' },
  ]) {
    assert.throws(() => createServeRuntime({ authority, createProxy: async () => ({}), adapter: { status: async () => ({}), launch: () => new Child() }, ...bad }), /Serve unavailable/);
  }
});

test('process exit guard terminates owned child on abrupt exit and detaches cleanly without leaks', async () => {
  const before = new Set(process.listeners('exit'));
  const child = new Child();
  const x = setup({ child, pollMs: 50 });
  await x.runtime.start();
  const added = process.listeners('exit').filter(fn => !before.has(fn));
  assert.equal(added.length, 1);
  // Invoke the added handler directly without emitting global process exit.
  added[0]();
  assert.deepEqual(child.kills, ['SIGTERM']);
  await x.runtime.failed;
  await x.runtime.stop();
  assert.deepEqual(process.listeners('exit').filter(fn => !before.has(fn)), []);

  // Also verify normal stop() detaches the exit guard.
  const y = setup({ pollMs: 50 });
  await y.runtime.start();
  assert.equal(process.listeners('exit').filter(fn => !before.has(fn)).length, 1);
  await y.runtime.stop();
  assert.deepEqual(process.listeners('exit').filter(fn => !before.has(fn)), []);
});

test('preflight orphan reclaim recovers stale foreground unix entry and stays fail-closed on conflicts', async () => {
  const orphanSocket = '/private/tmp/mp-0123456789abcdef0123456789abcdef/s';
  const orphanStatus = { Foreground: { old: { TCP: { 18443: { HTTPS: true } }, Web: { [authority]: { Handlers: { '/': { Proxy: `unix:${orphanSocket}` } } } } } } };
  const reclaimedArgs = [];
  let calls = 0;
  const child = new Child();
  const proxy = { socketPath, stop: async () => {}, failed: new Promise(() => {}) };
  const runtime = createServeRuntime({
    authority,
    timeoutMs: 100,
    startupMs: 300,
    pollMs: 5,
    createProxy: async () => proxy,
    adapter: {
      status: async () => {
        calls++;
        if (calls <= 2) return orphanStatus; // #1 preflight sees orphan, #2 brief settle before tailscaled clears
        if (calls <= 4) return {}; // #3 preflight empty, #4 prelaunch empty
        return matching(); // #5 readiness matching
      },
      launch: () => child,
    },
    reclaimOrphan: async args => { reclaimedArgs.push(args); return true; },
  });
  await runtime.start();
  assert.equal(reclaimedArgs.length, 1);
  assert.equal(reclaimedArgs[0].port, '18443');
  assert.equal(reclaimedArgs[0].socketPath, orphanSocket);
  assert.ok(reclaimedArgs[0].signal instanceof AbortSignal);
  assert.equal(runtime.phase, 'ready');
  await runtime.stop();

  // Unrelated HTTP foreground entry or AllowFunnel must NEVER invoke reclaimOrphan.
  let invoked = 0;
  for (const conflict of [
    { Foreground: { u: { TCP: { 18443: { HTTPS: true } }, Web: { [authority]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:8080' } } } } } } },
    { ...orphanStatus, AllowFunnel: { [authority]: true } },
    background('18443'),
  ]) {
    const r = createServeRuntime({
      authority,
      timeoutMs: 50,
      createProxy: async () => { throw Error('must not create proxy'); },
      adapter: { status: async () => conflict, launch: () => { throw Error('must not launch'); } },
      reclaimOrphan: async () => { invoked++; return true; },
    });
    await assert.rejects(r.start(), /Serve unavailable/);
    assert.deepEqual(r.diagnostic, { stage: 'preflight', code: 'status-conflict' });
  }
  assert.equal(invoked, 0);

  // Prelaunch conflict must NEVER invoke reclaimOrphan.
  let prelaunchCalls = 0, prelaunchReclaim = 0;
  const r2 = createServeRuntime({
    authority,
    timeoutMs: 50,
    createProxy: async () => proxy,
    adapter: { status: async () => (++prelaunchCalls === 1 ? {} : orphanStatus), launch: () => child },
    reclaimOrphan: async () => { prelaunchReclaim++; return true; },
  });
  await assert.rejects(r2.start(), /Serve unavailable/);
  assert.deepEqual(r2.diagnostic, { stage: 'prelaunch', code: 'status-conflict' });
  assert.equal(prelaunchReclaim, 0);

  // Failed or false reclaimOrphan must fail closed with preflight/status-conflict.
  for (const fn of [async () => false, async () => { throw Error('SECRET'); }]) {
    const r3 = createServeRuntime({
      authority,
      timeoutMs: 50,
      createProxy: async () => { throw Error('must not create proxy'); },
      adapter: { status: async () => orphanStatus, launch: () => { throw Error('must not launch'); } },
      reclaimOrphan: fn,
    });
    await assert.rejects(r3.start(), /Serve unavailable/);
    assert.deepEqual(r3.diagnostic, { stage: 'preflight', code: 'status-conflict' });
  }
});

test('createOrphanReclaimer verifies all 6 ownership and liveness checks before sending SIGTERM', async t => {
  const parent = await mkdtemp('/tmp/mcr-');
  const realParent = await realpath(parent);
  t.after(async () => { await rm(parent, { recursive: true, force: true }); });
  const uid = process.getuid();
  const exe = '/opt/homebrew/bin/tailscale';
  const hexA = '0123456789abcdef0123456789abcdef';
  const hexB = 'fedcba9876543210fedcba9876543210';
  const hexC = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const fakePs = output => (cmd, args, opts) => {
    assert.equal(cmd, '/bin/ps');
    assert.deepEqual(args, ['-U', String(uid), '-ww', '-o', 'pid=,ppid=,uid=,args=']);
    assert.equal(opts.shell, false);
    const child = new Child();
    child.stdout = new PassThrough();
    queueMicrotask(() => { child.stdout.end(output); child.stdout.on('end', () => child.emit('close', 0)); });
    return child;
  };

  // 1. Dead socket file (ECONNREFUSED) + PPID=1 + UID=self + exact argv -> sends SIGTERM only to verified PID.
  const deadDir = join(realParent, `mp-${hexA}`);
  await mkdir(deadDir, { mode: 0o700 });
  const deadSocket = join(deadDir, 's');
  // Create a real stale Unix socket (ECONNREFUSED) by binding in a short-lived child that exits via SIGKILL.
  spawnSync(process.execPath, ['-e', `require('node:net').createServer().listen(${JSON.stringify(deadSocket)}, () => process.kill(process.pid, 'SIGKILL'))`], { timeout: 5000 });
  const signals = [];
  let alive = true;
  const reclaimerDead = createOrphanReclaimer({
    socketParent: parent,
    tailscaleExecutable: exe,
    timeoutMs: 200,
    spawn: fakePs(`  4242     1   ${uid} ${exe} serve --https=18443 unix:${deadSocket}\n`),
    killProcess: (pid, sig) => {
      signals.push([pid, sig]);
      if (sig === 'SIGTERM') { alive = false; return true; }
      if (!alive) { const e = new Error('gone'); e.code = 'ESRCH'; throw e; }
      return true;
    },
  });
  assert.equal(await reclaimerDead({ port: '18443', socketPath: deadSocket }), true);
  assert.deepEqual(signals, [[4242, 'SIGTERM'], [4242, 0]]);

  // 2. Removed socket directory (ENOENT) + verified orphan process -> also succeeds safely.
  const missingSocket = join(realParent, `mp-${hexB}`, 's');
  const signals2 = [];
  let alive2 = true;
  const reclaimerMissing = createOrphanReclaimer({
    socketParent: parent,
    tailscaleExecutable: exe,
    timeoutMs: 200,
    spawn: fakePs(`  5151     1   ${uid} ${exe} serve --https=18443 unix:${missingSocket}\n`),
    killProcess: (pid, sig) => {
      signals2.push([pid, sig]);
      if (sig === 'SIGTERM') { alive2 = false; return true; }
      if (!alive2) { const e = new Error('gone'); e.code = 'ESRCH'; throw e; }
      return true;
    },
  });
  assert.equal(await reclaimerMissing({ port: '18443', socketPath: missingSocket }), true);
  assert.deepEqual(signals2, [[5151, 'SIGTERM'], [5151, 0]]);

  // 3. Live socket -> MUST REFUSE (never kill a live instance!).
  const liveDir = join(realParent, `mp-${hexC}`);
  await mkdir(liveDir, { mode: 0o700 });
  const liveSocket = join(liveDir, 's');
  const liveServer = net.createServer(sock => sock.end());
  await new Promise(resolve => liveServer.listen(liveSocket, resolve));
  t.after(() => new Promise(resolve => liveServer.close(resolve)));
  const killedLive = [];
  const reclaimerLive = createOrphanReclaimer({
    socketParent: parent,
    tailscaleExecutable: exe,
    timeoutMs: 200,
    spawn: fakePs(`  6161     1   ${uid} ${exe} serve --https=18443 unix:${liveSocket}\n`),
    killProcess: (pid, sig) => { killedLive.push([pid, sig]); return true; },
  });
  assert.equal(await reclaimerLive({ port: '18443', socketPath: liveSocket }), false);
  assert.deepEqual(killedLive, []);

  // 4. Security refusals: non-orphan PPID, wrong UID, wrong argv, duplicate matches, self PID, bad dir mode, symlink, foreign path.
  const refusedKills = [];
  const runNegative = async (psOut, targetSocket = missingSocket) => {
    const r = createOrphanReclaimer({
      socketParent: parent,
      tailscaleExecutable: exe,
      timeoutMs: 200,
      spawn: fakePs(psOut),
      killProcess: (pid, sig) => { refusedKills.push([pid, sig]); return true; },
    });
    return r({ port: '18443', socketPath: targetSocket });
  };
  assert.equal(await runNegative(`  7001   999   ${uid} ${exe} serve --https=18443 unix:${missingSocket}\n`), false); // PPID !== 1
  assert.equal(await runNegative(`  7002     1   ${uid + 1} ${exe} serve --https=18443 unix:${missingSocket}\n`), false); // wrong UID
  assert.equal(await runNegative(`  7003     1   ${uid} ${exe} serve --https=18443 unix:${missingSocket} --extra\n`), false); // extra arg
  assert.equal(await runNegative(`  7004     1   ${uid} /other/tailscale serve --https=18443 unix:${missingSocket}\n`), false); // wrong exe
  assert.equal(await runNegative(`  7005     1   ${uid} ${exe} serve --https=18443 unix:${missingSocket}\n  7006     1   ${uid} ${exe} serve --https=18443 unix:${missingSocket}\n`), false); // ambiguous >1 match
  assert.equal(await runNegative(`  ${process.pid}     1   ${uid} ${exe} serve --https=18443 unix:${missingSocket}\n`), false); // currentPid
  assert.equal(await runNegative(`     1     1   ${uid} ${exe} serve --https=18443 unix:${missingSocket}\n`), false); // pid 1
  assert.equal(await runNegative(`  7007     1   ${uid} ${exe} serve --https=18443 unix:${join(realParent, 'other', 's')}\n`, join(realParent, 'other', 's')), false); // non-mp dir name

  // Bad mode (0o755) directory and symlink directory must be refused.
  const badModeDir = join(realParent, 'mp-11111111111111111111111111111111');
  await mkdir(badModeDir, { mode: 0o755 });
  await chmod(badModeDir, 0o755);
  const badModeSocket = join(badModeDir, 's');
  assert.equal(await runNegative(`  7008     1   ${uid} ${exe} serve --https=18443 unix:${badModeSocket}\n`, badModeSocket), false);

  const symDir = join(realParent, 'mp-22222222222222222222222222222222');
  await symlink(deadDir, symDir);
  const symSocket = join(symDir, 's');
  assert.equal(await runNegative(`  7009     1   ${uid} ${exe} serve --https=18443 unix:${symSocket}\n`, symSocket), false);

  // Regular file in place of socket must be refused.
  const fileDir = join(realParent, 'mp-33333333333333333333333333333333');
  await mkdir(fileDir, { mode: 0o700 });
  const fakeFileSocket = join(fileDir, 's');
  await writeFile(fakeFileSocket, 'not-a-socket');
  assert.equal(await runNegative(`  7010     1   ${uid} ${exe} serve --https=18443 unix:${fakeFileSocket}\n`, fakeFileSocket), false);

  assert.deepEqual(refusedKills, []);
});

test('stop or timeout during in-flight reclaimOrphan kills ps child and never invokes killProcess', async t => {
  const parent = await mkdtemp('/tmp/mcr-');
  const realParent = await realpath(parent);
  t.after(async () => { await rm(parent, { recursive: true, force: true }); });
  const uid = process.getuid();
  const exe = '/opt/homebrew/bin/tailscale';
  const orphanSocket = join(realParent, 'mp-44444444444444444444444444444444', 's');
  const orphanStatus = { Foreground: { old: { TCP: { 18443: { HTTPS: true } }, Web: { [authority]: { Handlers: { '/': { Proxy: `unix:${orphanSocket}` } } } } } } };

  // 1. Explicit stop() during hung ps aborts reclaim, SIGKILLs ps, and blocks late killProcess.
  let psChild, psStarted;
  const psSpawned = new Promise(resolve => { psStarted = resolve; });
  const kills = [];
  const reclaimer = createOrphanReclaimer({
    socketParent: parent,
    tailscaleExecutable: exe,
    timeoutMs: 2000,
    spawn: () => {
      psChild = new Child();
      psChild.stdout = new PassThrough();
      psStarted();
      return psChild;
    },
    killProcess: (pid, sig) => { kills.push([pid, sig]); return true; },
  });
  const runtime = createServeRuntime({
    authority,
    timeoutMs: 2000,
    createProxy: async () => { throw Error('must not create proxy'); },
    adapter: { status: async () => orphanStatus, launch: () => { throw Error('must not launch'); } },
    reclaimOrphan: reclaimer,
  });
  const startPromise = runtime.start();
  await psSpawned;
  await runtime.stop();
  assert.deepEqual(psChild.kills, ['SIGKILL']);
  // Even if late ps output arrives after abort, killProcess must NEVER run.
  psChild.stdout.end(`  9191     1   ${uid} ${exe} serve --https=18443 unix:${orphanSocket}\n`);
  psChild.emit('close', 0);
  await assert.rejects(startPromise, /Serve unavailable/);
  await pause(20);
  assert.deepEqual(kills, []);
  assert.equal(runtime.diagnostic, null);

  // 2. Bounded timeout during hung ps also aborts reclaim, SIGKILLs ps, and fails closed without killProcess.
  let psChild2;
  const kills2 = [];
  const reclaimer2 = createOrphanReclaimer({
    socketParent: parent,
    tailscaleExecutable: exe,
    timeoutMs: 2000,
    spawn: () => {
      psChild2 = new Child();
      psChild2.stdout = new PassThrough();
      return psChild2;
    },
    killProcess: (pid, sig) => { kills2.push([pid, sig]); return true; },
  });
  const runtime2 = createServeRuntime({
    authority,
    timeoutMs: 30,
    statusTimeoutMs: 500,
    createProxy: async () => { throw Error('must not create proxy'); },
    adapter: { status: async () => orphanStatus, launch: () => { throw Error('must not launch'); } },
    reclaimOrphan: reclaimer2,
  });
  await assert.rejects(runtime2.start(), /Serve unavailable/);
  assert.deepEqual(runtime2.diagnostic, { stage: 'preflight', code: 'status-conflict' });
  assert.deepEqual(psChild2.kills, ['SIGKILL']);
  psChild2.stdout.end(`  9292     1   ${uid} ${exe} serve --https=18443 unix:${orphanSocket}\n`);
  psChild2.emit('close', 0);
  await pause(20);
  assert.deepEqual(kills2, []);
});
