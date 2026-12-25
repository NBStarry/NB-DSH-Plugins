import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { posix, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';
import { callBridgeRpc } from './mcp-server.mjs';
import { classifyPushError, deliverAgentapi, isRelaySurface } from './push-transport.js';
import { isWindowsPipePath } from './socket-server.js';
import { READ_FLAGS } from './store.js';
import { conversationTitles, createMemoryTitleJournal, createTitleSync, openTitleJournal, safeProjectName, validProjectId } from './title-sync.mjs';

const windows = process.platform === 'win32';
const { dirname, join } = windows ? win32 : posix;
const drivePath = path => /^[A-Za-z]:[\\/]/.test(path);
const isAbsolute = windows ? drivePath : posix.isAbsolute;
const unavailable = () => new Error('Private bridge endpoint unavailable.');
function privateOwner(stat) {
  if (windows) return true;
  return typeof process.getuid === 'function' && stat.uid === process.getuid() && (stat.mode & 0o077) === 0;
}
function privateFile(path, maxBytes) {
  if (windows && !lstatSync(path).isFile()) throw unavailable();
  const fd = openSync(path, READ_FLAGS);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || !privateOwner(stat) || stat.size > maxBytes) throw unavailable();
    return readFileSync(fd, 'utf8');
  } finally { closeSync(fd); }
}

export function createProjectNameReader(env) {
  const appDir = env.ANTIGRAVITY_APP_DATA_DIR;
  const configDir = env.ANTIGRAVITY_CONFIG_DIR ?? (typeof appDir === 'string' && isAbsolute(appDir) ? join(dirname(appDir), 'config') : undefined);
  const uid = windows ? undefined : process.getuid?.(), maxBytes = 64 * 1024, cache = new Map();
  if (typeof configDir !== 'string' || !isAbsolute(configDir) || configDir.includes('\0')) return async () => undefined;
  const projects = join(configDir, 'projects');
  const ownerWritable = stat => windows || ((uid === undefined || stat.uid === uid) && (stat.mode & 0o022) === 0);
  return async (id, signal) => {
    if (!validProjectId(id) || signal?.aborted) return;
    let file;
    try {
      for (const dir of [configDir, projects]) {
        const stat = await lstat(dir);
        if (signal?.aborted || !stat.isDirectory() || !ownerWritable(stat)) return;
      }
      const path = join(projects, `${id}.json`);
      if (windows && !(await lstat(path)).isFile()) return;
      file = await open(path, READ_FLAGS);
      const stat = await file.stat();
      if (signal?.aborted || !stat.isFile() || !ownerWritable(stat) || stat.size > maxBytes) return;
      const stamp = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
      const cached = cache.get(id);
      let name = cached?.name;
      if (cached?.stamp !== stamp) {
        const bytes = Buffer.alloc(stat.size + 1);
        let size = 0;
        while (size < bytes.length) {
          if (signal?.aborted) return;
          const { bytesRead } = await file.read(bytes, size, bytes.length - size, size);
          if (!bytesRead) break;
          size += bytesRead;
        }
        if (size !== stat.size) return;
        const after = await file.stat();
        if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs) return;
        name = safeProjectName(JSON.parse(bytes.toString('utf8', 0, size))?.name);
      }
      if (signal?.aborted) return;
      cache.delete(id);
      cache.set(id, { stamp, name });
      if (cache.size > 128) cache.delete(cache.keys().next().value);
      return name;
    } catch { return undefined; }
    finally { await file?.close().catch(() => {}); }
  };
}

export function sidecarTarget(endpointPath) {
  try {
    if (typeof endpointPath !== 'string' || !isAbsolute(endpointPath)) throw unavailable();
    const privateDir = path => {
      const stat = lstatSync(dirname(path));
      if (!stat.isDirectory() || !privateOwner(stat)) throw unavailable();
    };
    privateDir(endpointPath);
    const { socketPath, tokenPath, pid, startedAt } = JSON.parse(privateFile(endpointPath, 8192));
    const expected = join(dirname(endpointPath), 'bridge.token');
    if (windows) {
      if (!isWindowsPipePath(socketPath) || win32.normalize(tokenPath).toLowerCase() !== expected.toLowerCase()) throw unavailable();
    } else {
      if (!isAbsolute(socketPath) || tokenPath !== expected) throw unavailable();
      privateDir(socketPath);
      const socket = lstatSync(socketPath);
      if (!socket.isSocket() || !privateOwner(socket)) throw unavailable();
    }
    const token = privateFile(expected, 256).trim();
    if (!/^[A-Za-z0-9_-]{32,256}$/.test(token)) throw unavailable();
    if (windows) return { socketPath, token, stamp: `${pid ?? ''}:${startedAt ?? ''}` };
    return { socketPath, token };
  } catch { throw unavailable(); }
}

// A watch grants exactly one start. Its socket must stay open until ack or cancellation.
function watchLease(target, leaseId, workerId, lifecycle) {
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
    req.end(JSON.stringify({ method: 'push_watch', params: { leaseId, workerId } }));
  });
  return { firstFrame, signal, close: () => { live.abort(); req.destroy(); } };
}

const workerId = randomUUID();

export function relayOptions(argv = [], env = {}, platform = process.platform) {
  let surface;
  if (argv.length === 2 && argv[0] === '--surface') surface = argv[1];
  else if (argv.length === 1 && argv[0].startsWith('--surface=')) surface = argv[0].slice(10);
  else if (argv.length) throw new Error('Invalid --surface option.');
  const dataDir = env.ANTIGRAVITY_APP_DATA_DIR;
  const win = platform === 'win32';
  const name = dataDir && (win ? win32.basename(dataDir).toLowerCase() : posix.basename(dataDir));
  surface ??= env.DSH_BRIDGE_SURFACE ?? (name === 'antigravity-cli' ? 'cli' : name === 'antigravity-ide' ? 'ide' : 'app');
  if (!isRelaySurface(surface)) throw new Error('Invalid --surface option.');
  let agentapiPath = env.DSH_BRIDGE_AGENTAPI_PATH ?? undefined;
  if (agentapiPath === undefined && dataDir) {
    if (win && drivePath(dataDir)) {
      const exe = win32.join(dataDir, 'bin', 'agentapi.exe');
      agentapiPath = existsSync(exe) ? exe : win32.join(dataDir, 'bin', 'agentapi.bat');
    } else if (!win && posix.isAbsolute(dataDir)) agentapiPath = posix.join(dataDir, 'bin', 'agentapi');
  }
  return { surface, agentapiPath };
}

export async function processOne(target, signal, { surface = 'app', agentapiPath } = {}) {
  const rpc = (method, params) => callBridgeRpc(method, params, { target, signal, timeoutMs: 30_000 });
  const { leaseId } = await rpc('push_pull', { surface, workerId });
  if (leaseId === null) return null; // Idle, distinct from an interrupted watch or rejected ACK.
  if (typeof leaseId !== 'string' || !leaseId || leaseId.length > 256) throw unavailable();
  const watch = watchLease(target, leaseId, workerId, signal);
  try {
    const job = await watch.firstFrame;
    if (watch.signal.aborted) return false;
    let code = 'OK';
    try { await deliverAgentapi({ ...job, agentapiPath: agentapiPath ?? job.agentapiPath }, watch.signal); }
    catch (error) { code = classifyPushError(error); }
    if (watch.signal.aborted) return false;
    const receipt = await rpc('push_ack', { leaseId, code, workerId });
    return receipt?.accepted === true;
  } finally { watch.close(); }
}

function startTitles(endpoint, surface, env, signal) {
  if (surface === 'cli' || env.DSH_BRIDGE_TITLE_SYNC === '0' || !env.ANTIGRAVITY_LS_ADDRESS || !env.ANTIGRAVITY_CSRF_TOKEN) return () => {};
  let client;
  try { client = conversationTitles(env.ANTIGRAVITY_LS_ADDRESS, env.ANTIGRAVITY_CSRF_TOKEN); } catch { return () => {}; }
  if (!client) return () => {};
  const sync = (async () => {
    const dataDir = env.ANTIGRAVITY_EXECUTABLE_DATA_DIR;
    const journal = dataDir && isAbsolute(dataDir)
      ? await openTitleJournal(dataDir, surface).catch(() => createMemoryTitleJournal()) : createMemoryTitleJournal();
    return createTitleSync({ journal, ...client,
      snapshot: signal => callBridgeRpc('push_wait_state', { surface }, {
        target: sidecarTarget(endpoint), signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]), timeoutMs: 3000,
      }) });
  })().catch(() => null);
  let running = false, fresh = false;
  async function tick(afterAck = false) {
    if (signal.aborted) return;
    // An in-flight snapshot may predate the ACK; coalesce ACKs into one fresh read.
    if (running) { if (afterAck) fresh = true; return; }
    running = true;
    try {
      const titles = await sync;
      do {
        fresh = false;
        if (!signal.aborted) await titles?.tick(signal);
      } while (fresh && !signal.aborted);
    } catch { /* Titles do not affect message leases. */ }
    finally { running = false; }
  }
  const timer = setInterval(() => void tick(), 2000);
  timer.unref();
  signal.addEventListener('abort', () => clearInterval(timer), { once: true });
  void tick();
  return () => void tick(true);
}

function hostStamp(target) {
  if (windows) return [target.stamp];
  const { dev, ino, birthtimeMs } = lstatSync(target.socketPath);
  return [dev, ino, birthtimeMs];
}

export function startConversationSync({ endpoint, surface, env, signal, intervalMs = 15_000 }) {
  if (!isRelaySurface(surface) || signal.aborted) return;
  let client;
  try { client = conversationTitles(env.ANTIGRAVITY_LS_ADDRESS, env.ANTIGRAVITY_CSRF_TOKEN, { resolveProjectName: createProjectNameReader(env) }); } catch { return; }
  let running = false, lastKey;
  async function tick() {
    if (signal.aborted || running) return;
    running = true;
    try {
      const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(3000)]);
      const conversations = await client.listConversations(surface, requestSignal);
      if (!conversations.length) return; // An empty page cannot clear another surface's candidates.
      requestSignal.throwIfAborted();
      const target = sidecarTarget(endpoint);
      const ordered = [...conversations].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
      // A restarted Host has an empty in-memory cache, even if its socket path stayed the same.
      const key = JSON.stringify([target.socketPath, ...hostStamp(target), ordered]);
      if (key === lastKey) return;
      await callBridgeRpc('agy_conversations_sync', { conversations }, { target, signal: requestSignal, timeoutMs: 3000 });
      lastKey = key;
    } catch { /* No logs or writes on discovery failure; push and title sync continue independently. */ }
    finally { running = false; }
  }
  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref();
  signal.addEventListener('abort', () => clearInterval(timer), { once: true });
  void tick();
}

async function main() {
  const options = relayOptions(process.argv.slice(2), process.env);
  const endpoint = process.env.DSH_BRIDGE_ENDPOINT;
  if (!endpoint || !isAbsolute(endpoint)) throw unavailable();
  const lifecycle = new AbortController();
  const stop = () => lifecycle.abort();
  process.once('SIGINT', stop); process.once('SIGTERM', stop); process.once('SIGHUP', stop); process.once('exit', stop);
  const refreshTitles = startTitles(endpoint, options.surface, process.env, lifecycle.signal);
  startConversationSync({ endpoint, surface: options.surface, env: process.env, signal: lifecycle.signal });
  await runRelay(endpoint, lifecycle.signal, options, refreshTitles);
}

export async function runRelay(endpoint, signal, options, refreshTitles) {
  const backoffMs = 1000;
  while (!signal.aborted) {
    try {
      const target = sidecarTarget(endpoint);
      const started = performance.now();
      const accepted = await processOne(target, signal, options);
      if (accepted) { refreshTitles(); continue; }
      // An idle long poll has already waited. Re-register the relay immediately.
      if (accepted === null && performance.now() - started >= backoffMs) continue;
    } catch { /* Reopen the endpoint after restart/rotation; never replay a leased job. */ }
    await pause(backoffMs, undefined, { signal }).catch(() => {});
  }
}

const entryPath = path => windows ? realpathSync(path).toLowerCase() : realpathSync(path);
if (process.argv[1] && entryPath(process.argv[1]) === entryPath(fileURLToPath(import.meta.url))) {
  main().catch(() => { process.stderr.write('Invalid sidecar configuration: check DSH_BRIDGE_ENDPOINT and surface.\n'); process.exitCode = 1; });
}
