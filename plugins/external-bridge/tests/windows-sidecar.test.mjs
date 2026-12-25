import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import { afterEach, test } from 'node:test';
import timers, { setImmediate } from 'node:timers/promises';

// Load just this test worker's sidecar with Windows path and permission semantics.
const platform = Object.getOwnPropertyDescriptor(process, 'platform');
Object.defineProperty(process, 'platform', { value: 'win32' });
const { createProjectNameReader, relayOptions, runRelay, sidecarTarget, startConversationSync } =
  await import('../push-sidecar.mjs').finally(() => Object.defineProperty(process, 'platform', platform));
afterEach(t => { t.mock.restoreAll(); syncBuiltinESMExports(); });

const dir = 'C:\\fixture', endpoint = dir + '\\endpoint.json', tokenPath = dir + '\\bridge.token';
const socketPath = '\\\\.\\pipe\\synthetic-bridge', token = 'synthetic-bridge-token-0123456789';
const stat = (type, size = 0) => ({ mode: 0o777, size, isDirectory: () => type === 'dir', isFile: () => type === 'file', isSymbolicLink: () => type === 'link' });

function fixture(t) {
  const f = { metadata: { socketPath, tokenPath: 'c:/FIXTURE/./BRIDGE.TOKEN', pid: 10, startedAt: 42 }, token };
  const content = path => path === endpoint ? JSON.stringify(f.metadata) : path === tokenPath ? f.token : assert.fail(path);
  t.mock.method(fs, 'lstatSync', path => {
    if (path === f.link) return stat('link');
    return path === dir ? stat('dir') : stat('file', content(path).length);
  });
  t.mock.method(fs, 'openSync', path => path);
  t.mock.method(fs, 'fstatSync', path => stat(f.notFile === path ? 'dir' : 'file', content(path).length));
  t.mock.method(fs, 'readFileSync', content);
  t.mock.method(fs, 'closeSync', () => {});
  syncBuiltinESMExports();
  return f;
}

test('Windows targets use only the known token sibling and a local pipe, never stat the pipe', t => {
  const f = fixture(t);
  assert.deepEqual(sidecarTarget(endpoint), { socketPath, token, stamp: '10:42' });
  assert.deepEqual(fs.lstatSync.mock.calls.map(c => c.arguments[0]), [dir, endpoint, tokenPath]);
  for (const bad of ['C:\\file', '1234', '\\\\remote\\pipe\\bridge']) {
    f.metadata.socketPath = bad;
    assert.throws(() => sidecarTarget(endpoint), /unavailable/);
  }
  f.metadata.socketPath = socketPath;
  f.metadata.tokenPath = 'C:/elsewhere/bridge.token';
  assert.throws(() => sidecarTarget(endpoint), /unavailable/);
});

test('Windows targets reject links, nonregular descriptors, oversized files and invalid tokens', t => {
  const f = fixture(t);
  for (f.link of [dir, endpoint, tokenPath]) assert.throws(() => sidecarTarget(endpoint), /unavailable/);
  f.link = undefined;
  for (f.notFile of [endpoint, tokenPath]) assert.throws(() => sidecarTarget(endpoint), /unavailable/);
  f.notFile = undefined;
  for (f.token of ['bad!', 'x'.repeat(256) + '\n']) assert.throws(() => sidecarTarget(endpoint), /unavailable/);
  f.token = token;
  f.metadata.extra = 'x'.repeat(8192);
  assert.throws(() => sidecarTarget(endpoint), /unavailable/);
});

test('Windows project names require real directories and a regular file no larger than 64 KiB', async t => {
  const config = dir + '\\config', projects = config + '\\projects', path = projects + '\\abc.json';
  const data = Buffer.from('{"name":"Synthetic Project"}');
  let link, fd = stat('file', data.length);
  t.mock.method(fs.promises, 'lstat', p => stat(p === link ? 'link' : p === path ? 'file' : 'dir'));
  t.mock.method(fs.promises, 'open', async () => ({ stat: () => fd, close: async () => {},
    read: (buffer, offset) => ({ bytesRead: data.copy(buffer, offset, offset) }) }));
  syncBuiltinESMExports();
  const read = createProjectNameReader({ ANTIGRAVITY_APP_DATA_DIR: dir + '\\app' });
  assert.equal(await read('abc'), 'Synthetic Project');
  for (link of [config, projects, path]) assert.equal(await read('abc'), undefined);
  link = undefined;
  for (fd of [stat('dir'), stat('file', 65537)]) assert.equal(await read('abc'), undefined);
});

test('Windows relay prefers explicit paths, then exe, then bat, and infers the app surface', t => {
  const app = dir + '\\ANTIGRAVITY-CLI', exe = app + '\\bin\\agentapi.exe';
  const env = { ANTIGRAVITY_APP_DATA_DIR: app, get ANTIGRAVITY_AGENTAPI_EXE() { assert.fail(); } };
  t.mock.method(fs, 'existsSync', p => p === exe);
  syncBuiltinESMExports();
  assert.deepEqual(relayOptions([], env, 'win32'), { surface: 'cli', agentapiPath: exe });
  env.ANTIGRAVITY_APP_DATA_DIR = dir + '\\antigravity-ide';
  assert.deepEqual(relayOptions([], env, 'win32'), { surface: 'ide', agentapiPath: dir + '\\antigravity-ide\\bin\\agentapi.bat' });
  env.DSH_BRIDGE_AGENTAPI_PATH = dir + '\\override.cmd';
  assert.equal(relayOptions([], env, 'win32').agentapiPath, env.DSH_BRIDGE_AGENTAPI_PATH);
  assert.equal(relayOptions([], { ANTIGRAVITY_APP_DATA_DIR: 'relative' }, 'win32').agentapiPath, undefined);
  assert.equal(fs.existsSync.mock.callCount(), 2);
});

test('idle pulls re-register immediately; fast nulls and even slow errors back off without refreshing titles', async t => {
  fixture(t);
  const controller = new AbortController(), refreshTitles = t.mock.fn();
  const elapsed = [25_000, 1000, 999, 0, 25_000, 1000], methods = [], pauses = [];
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  t.mock.method(timers, 'setTimeout', async ms => {
    pauses.push([methods.length, ms]);
    if (pauses.length > elapsed.length) controller.abort();
  });
  syncBuiltinESMExports();
  t.mock.method(http, 'request', (_, callback) => Object.assign(new EventEmitter(), { end(body) {
    methods.push(JSON.parse(body).method);
    now += elapsed[methods.length - 1];
    if (methods.length === 5) return this.emit('error', new Error('connection reset'));
    if (methods.length === elapsed.length) controller.abort();
    const res = new EventEmitter();
    callback(res);
    res.emit('data', Buffer.from(JSON.stringify({ ok: true, result: { leaseId: null } })));
    res.emit('end');
  } }));
  await runRelay(endpoint, controller.signal, { surface: 'app' }, refreshTitles);
  assert.deepEqual(methods, Array(elapsed.length).fill('push_pull'));
  assert.deepEqual(pauses, [[3, 1000], [4, 1000], [5, 1000]]);
  assert.equal(refreshTitles.mock.callCount(), 0);
});

test('Windows discovery deduplicates by host instance and resends after restart on the same pipe', async t => {
  const f = fixture(t), syncs = [], controller = new AbortController();
  let tick;
  t.mock.method(globalThis, 'setInterval', fn => { tick = fn; return { unref() {} }; });
  t.mock.method(http, 'request', (options, callback) => Object.assign(new EventEmitter(), { end(body) {
    if (options.socketPath) syncs.push([options.socketPath, JSON.parse(body).method]);
    const response = options.socketPath ? { ok: true } : { conversations: [{ id: 'synthetic' }] };
    const res = Object.assign(new EventEmitter(), { statusCode: 200 });
    callback(res);
    res.emit('data', Buffer.from(JSON.stringify(response))); res.emit('end');
  } }));
  const env = { ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:12345', ANTIGRAVITY_CSRF_TOKEN: 'synthetic' };
  startConversationSync({ endpoint, surface: 'app', env, signal: controller.signal });
  await setImmediate();
  tick(); await setImmediate();
  assert.equal(syncs.length, 1);
  f.metadata.startedAt++;
  tick(); await setImmediate();
  controller.abort();
  assert.deepEqual(syncs, Array(2).fill([socketPath, 'agy_conversations_sync']));
  assert.ok(fs.lstatSync.mock.calls.every(c => c.arguments[0] !== socketPath));
});
