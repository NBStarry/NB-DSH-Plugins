import http from 'node:http';
import { constants, closeSync, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';
import { callBridgeRpc } from './mcp-server.mjs';
import { classifyPushError, deliverAgentapi } from './push-transport.js';

const unavailable = () => new Error('Private bridge endpoint unavailable.');
function privateOwner(stat) {
  return typeof process.getuid === 'function' && stat.uid === process.getuid() && (stat.mode & 0o077) === 0;
}
function privateFile(path, maxBytes) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || !privateOwner(stat) || stat.size > maxBytes) throw unavailable();
    return readFileSync(fd, 'utf8');
  } finally { closeSync(fd); }
}

export function sidecarTarget(endpointPath) {
  try {
    if (typeof endpointPath !== 'string' || !isAbsolute(endpointPath)) throw unavailable();
    const privateDir = path => {
      const stat = lstatSync(dirname(path));
      if (!stat.isDirectory() || !privateOwner(stat)) throw unavailable();
    };
    privateDir(endpointPath);
    const { socketPath, tokenPath } = JSON.parse(privateFile(endpointPath, 8192));
    if (!isAbsolute(socketPath) || tokenPath !== join(dirname(endpointPath), 'bridge.token')) throw unavailable();
    privateDir(socketPath);
    const socket = lstatSync(socketPath);
    if (!socket.isSocket() || !privateOwner(socket)) throw unavailable();
    const token = privateFile(tokenPath, 256).trim();
    if (!/^[A-Za-z0-9_-]{32,256}$/.test(token)) throw unavailable();
    return { socketPath, token };
  } catch { throw unavailable(); }
}

// A watch grants exactly one start. Its socket must stay open until ack or cancellation.
function watchLease(target, leaseId, lifecycle) {
  const live = new AbortController();
  const signal = AbortSignal.any([live.signal, lifecycle]);
  let req;
  const firstFrame = new Promise((resolve, reject) => {
    const lost = () => { live.abort(); reject(new Error('Bridge watch ended.')); };
    req = http.request({ socketPath: target.socketPath, path: '/rpc', method: 'POST', agent: false,
      signal, headers: { authorization: `Bearer ${target.token}`, 'content-type': 'application/json' },
      timeout: 30_000,
    }, res => {
      res.on('error', lost); res.once('close', lost); res.once('end', lost);
      if (res.statusCode !== 200 || res.headers['content-type'] !== 'application/x-ndjson') return lost();
      let pending = '', complete = false;
      res.setEncoding('utf8');
      res.on('data', chunk => {
        if (complete) return lost();
        pending += chunk;
        if (pending.length > 1024 * 1024) return lost();
        if (!pending.includes('\n')) return;
        try {
          const frame = JSON.parse(pending);
          if (!pending.endsWith('\n') || frame?.leaseId !== leaseId || !frame.job) return lost();
          complete = true; pending = ''; resolve(frame.job);
        } catch { lost(); }
      });
    });
    req.on('error', lost); req.once('close', lost); req.once('timeout', lost);
    req.end(JSON.stringify({ method: 'push_watch', params: { leaseId } }));
  });
  return { firstFrame, signal, close: () => { live.abort(); req.destroy(); } };
}

export async function processOne(target, signal) {
  const rpc = (method, params) => callBridgeRpc(method, params, { target, signal, timeoutMs: 30_000 });
  const { leaseId } = await rpc('push_pull', {});
  if (leaseId === null) return false;
  if (typeof leaseId !== 'string' || !leaseId || leaseId.length > 256) throw unavailable();
  const watch = watchLease(target, leaseId, signal);
  try {
    const job = await watch.firstFrame;
    if (watch.signal.aborted) return false;
    let code = 'OK';
    try { await deliverAgentapi(job, watch.signal); }
    catch (error) { code = classifyPushError(error); }
    if (watch.signal.aborted) return false;
    const receipt = await rpc('push_ack', { leaseId, code });
    return receipt?.accepted === true;
  } finally { watch.close(); }
}

async function main() {
  const endpoint = process.env.DSH_BRIDGE_ENDPOINT;
  if (!endpoint || !isAbsolute(endpoint)) throw unavailable();
  const lifecycle = new AbortController();
  const stop = () => lifecycle.abort();
  process.once('SIGINT', stop); process.once('SIGTERM', stop); process.once('SIGHUP', stop); process.once('exit', stop);
  while (!lifecycle.signal.aborted) {
    try { if (await processOne(sidecarTarget(endpoint), lifecycle.signal)) continue; }
    catch { /* Reopen the endpoint after restart/rotation; never replay a leased job. */ }
    await pause(1000, undefined, { signal: lifecycle.signal }).catch(() => {});
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main().catch(() => { process.stderr.write('Private DSH bridge endpoint required.\n'); process.exitCode = 1; });
}
