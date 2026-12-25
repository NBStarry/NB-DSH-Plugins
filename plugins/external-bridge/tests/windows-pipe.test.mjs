import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { callBridgeRpc } from '../mcp-server.mjs';
import { isWindowsPipePath, resolveSocketPath, startSocketServer } from '../socket-server.js';

const prefix = '\\\\.\\pipe\\';

test('Windows pipe names are scoped to the resolved, case-folded home; Unix paths are unchanged', () => {
  const home = 'Example/../Profile-A';
  const digest = createHash('sha256').update(resolve(home).toLowerCase()).digest('hex').slice(0, 16);
  const path = resolveSocketPath(home, 'win32');
  assert.equal(path, `${prefix}dsh-ext-bridge-${digest}`);
  assert.equal(path, resolveSocketPath('profile-a', 'win32'));
  assert.notEqual(path, resolveSocketPath('profile-b', 'win32'));
  assert.equal(resolveSocketPath('example', 'linux'), join('example', 'run', 'ext-bridge.sock'));
});

test('only local Windows pipe namespaces with a single name are valid', () => {
  assert.ok(isWindowsPipePath(prefix + 'bridge'));
  assert.ok(isWindowsPipePath('\\\\?\\PiPe\\bridge'));
  for (const path of [null, 123, '123', '/tmp/bridge', '\\\\remote\\pipe\\bridge', '\\\\.\\other\\bridge',
    ...['', '.', '..', 'a/b', 'a\\b', 'a\0b', 'a\n', 'a\x7f'].map(name => prefix + name)]) {
    assert.equal(isWindowsPipePath(path), false, JSON.stringify(path));
  }
});

test('Windows rejects non-pipes, probes collisions and serves MCP without filesystem operations', async t => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'win32' });
  t.after(() => {
    Object.defineProperty(process, 'platform', platform);
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  const fsCalls = ['mkdir', 'lstat', 'chmod', 'unlink'].map(name => t.mock.method(fs, name, async () => assert.fail(name)));
  syncBuiltinESMExports();
  let live = true;
  const probe = t.mock.method(net, 'createConnection', () => {
    const socket = new net.Socket();
    queueMicrotask(() => socket.emit(live ? 'connect' : 'error'));
    return socket;
  });
  const listen = t.mock.method(http.Server.prototype, 'listen', function () { this.emit('listening'); });
  const request = t.mock.method(http, 'request', () => { throw new Error('captured RPC'); });
  const rpc = socketPath => callBridgeRpc('probe', {}, { target: { socketPath, token: 'test' } });

  for (const socketPath of ['1234', '\\\\remote\\pipe\\bridge', 'C:\\bridge.sock']) {
    await assert.rejects(startSocketServer({ socketPath }), /local Windows named pipe/);
    await assert.rejects(rpc(socketPath), /local Windows named pipe/);
  }
  assert.equal(probe.mock.callCount(), 0);
  assert.equal(request.mock.callCount(), 0);
  const socketPath = prefix + 'bridge';
  await assert.rejects(startSocketServer({ socketPath }), /already active/);
  assert.equal(listen.mock.callCount(), 0);
  live = false;
  const server = await startSocketServer({ socketPath });
  await server.stop();
  assert.deepEqual(probe.mock.calls.map(c => c.arguments), [[socketPath], [socketPath]]);
  assert.deepEqual(listen.mock.calls[0].arguments, [socketPath]);
  await assert.rejects(rpc(socketPath), /captured RPC/);
  assert.equal(request.mock.calls[0].arguments[0].socketPath, socketPath);
  for (const fn of fsCalls) assert.equal(fn.mock.callCount(), 0);
});
