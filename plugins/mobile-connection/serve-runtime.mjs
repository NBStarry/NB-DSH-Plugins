// Foreground Serve adapter and controller. Status matching is not ownership.
// Only known, disjoint-port configurations may coexist; never invoke off/reset.
import { spawn as nodeSpawn } from 'node:child_process';
import { lstat, realpath } from 'node:fs/promises';
import net from 'node:net';
import { basename, dirname, isAbsolute, join } from 'node:path';

const faults = new WeakMap();
const unavailable = code => { const error = new Error('Serve unavailable'); if (code) faults.set(error, code); return error; };
const diagnosticCodes = Object.freeze({
  preflight: ['status-timeout', 'status-failed', 'status-conflict'],
  prelaunch: ['status-timeout', 'status-failed', 'status-conflict'],
  readiness: ['status-timeout', 'status-failed', 'status-conflict', 'timeout'],
  monitor: ['status-timeout', 'status-failed', 'mapping-mismatch'],
  proxy: ['create-failed', 'create-timeout', 'runtime-failed'],
  launch: ['failed', 'child-error', 'child-exit'],
  configuration: ['missing', 'invalid'], upstream: ['invalid'], trust: ['rejected'],
  probe: ['registration-failed'], adapter: ['creation-failed'], controller: ['creation-failed', 'failed'],
  'status-route': ['registration-failed'], 'reveal-route': ['registration-failed'],
});
// Reconstruct only literal allowlisted fields; never forward errors or extra data.
export function sanitizeDiagnostic(value) {
  try {
    const stage = value?.stage, code = value?.code;
    return typeof stage === 'string' && typeof code === 'string' && Object.hasOwn(diagnosticCodes, stage) && diagnosticCodes[stage].includes(code) ? Object.freeze({ stage, code }) : null;
  } catch { return null; }
}
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const keysAre = (value, keys) => object(value) && Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k));
const noFunnel = value => value === undefined || value === false || (object(value) && Object.keys(value).length === 0);

function parseAuthority(authority) {
  let url;
  try { url = new URL(`https://${authority}`); } catch { throw unavailable(); }
  if (!authority || url.host !== authority || !url.port || /[\s/@?#\\]/.test(authority)) throw unavailable();
  return url.port;
}

function rootProxy(web) {
  return keysAre(web, ['Handlers']) && keysAre(web.Handlers, ['/']) &&
    keysAre(web.Handlers['/'], ['Proxy']) && typeof web.Handlers['/'].Proxy === 'string' && web.Handlers['/'].Proxy.length > 0;
}

// Only the observed HTTPS + root Proxy background shape is allowed. Every
// listener must have exactly one Web authority, on a different numeric port.
function disjointBackground(status, port) {
  if (!Object.hasOwn(status, 'TCP') && !Object.hasOwn(status, 'Web')) return true;
  if (!object(status.TCP) || !object(status.Web)) return false;
  const ports = Object.keys(status.TCP), seen = new Set();
  for (const other of ports) {
    if (!/^[1-9][0-9]{0,4}$/.test(other) || +other > 65535 || other === port ||
        !keysAre(status.TCP[other], ['HTTPS']) || status.TCP[other].HTTPS !== true) return false;
  }
  for (const [authority, web] of Object.entries(status.Web)) {
    const match = /:([1-9][0-9]{0,4})$/.exec(authority);
    if (!match || +match[1] > 65535 || match[1] === port || !Object.hasOwn(status.TCP, match[1]) || seen.has(match[1])) return false;
    try {
      const url = new URL(`https://${authority}`);
      if (url.hostname.length > 253 || !url.hostname.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) || /^[0-9.]+$/.test(url.hostname) ||
          `${url.hostname}:${match[1]}` !== authority || url.username || url.password || url.pathname !== '/' || url.search || url.hash) return false;
    } catch { return false; }
    if (!rootProxy(web)) return false;
    seen.add(match[1]);
  }
  return seen.size === ports.length;
}

function singleForegroundProxy(status, authority) {
  const port = parseAuthority(authority);
  if (!object(status) || !noFunnel(status.AllowFunnel) ||
      Object.keys(status).some(key => !['TCP', 'Web', 'Foreground', 'AllowFunnel'].includes(key)) ||
      !disjointBackground(status, port)) return { kind: 'conflict' };
  if (!Object.hasOwn(status, 'Foreground')) return { kind: 'empty' };
  if (!object(status.Foreground)) return { kind: 'conflict' };
  const ids = Object.keys(status.Foreground);
  if (ids.length === 0) return { kind: 'empty' };
  if (ids.length !== 1 || !ids[0]) return { kind: 'conflict' };
  const entry = status.Foreground[ids[0]];
  if (!keysAre(entry, ['TCP', 'Web']) || !keysAre(entry.TCP, [port]) ||
      !keysAre(entry.TCP[port], ['HTTPS']) || entry.TCP[port].HTTPS !== true ||
      !keysAre(entry.Web, [authority])) return { kind: 'conflict' };
  const web = entry.Web[authority];
  if (!rootProxy(web)) return { kind: 'conflict' };
  return { kind: 'foreground', proxy: web.Handlers['/'].Proxy };
}

// 'empty' means the target is free, not that unrelated background Serve is empty.
// Preflight is not atomic with the CLI; matching never establishes ownership.
export function classifyStatus(status, authority, socketPath) {
  const parsed = singleForegroundProxy(status, authority);
  if (parsed.kind !== 'foreground') return parsed.kind;
  if (typeof socketPath !== 'string' || !isAbsolute(socketPath) || parsed.proxy !== `unix:${socketPath}`) return 'conflict';
  return 'matching';
}

function extractForegroundProxy(status, authority) {
  const parsed = singleForegroundProxy(status, authority);
  if (parsed.kind !== 'foreground' || !parsed.proxy.startsWith('unix:')) return null;
  const socketPath = parsed.proxy.slice(5);
  return isAbsolute(socketPath) && !socketPath.includes('\0') ? socketPath : null;
}

// No shell; argv holds only CLI flags and a Unix socket path, never credentials.
// `status` captures bounded JSON only and kills its own CLI process on timeout.
export function createTailscaleAdapter({ executable = 'tailscale', spawn = nodeSpawn, statusTimeoutMs = 8000, maxStatusBytes = 65536 } = {}) {
  if (typeof executable !== 'string' || !executable || typeof spawn !== 'function' ||
      !Number.isSafeInteger(statusTimeoutMs) || statusTimeoutMs < 1 ||
      !Number.isSafeInteger(maxStatusBytes) || maxStatusBytes < 1) throw unavailable();
  return Object.freeze({
    launch({ port, socketPath }) {
      return spawn(executable, ['serve', `--https=${port}`, `unix:${socketPath}`], { shell: false, stdio: ['ignore', 'ignore', 'ignore'] });
    },
    status() {
      return new Promise((resolve, reject) => {
        let child, timer, total = 0, chunks = [], finished = false;
        const finish = (error, value) => {
          if (finished) return;
          finished = true; clearTimeout(timer);
          if (error) { try { child?.kill('SIGKILL'); } catch {} reject(unavailable(error === 'timeout' ? 'timeout' : undefined)); }
          else resolve(value);
        };
        try {
          child = spawn(executable, ['serve', 'status', '--json'], { shell: false, stdio: ['ignore', 'pipe', 'ignore'] });
          child.on('error', () => finish(true));
          child.stdout.on('error', () => finish(true));
          child.stdout.on('data', chunk => {
            total += chunk.length;
            if (total > maxStatusBytes) return finish(true);
            chunks.push(chunk);
          });
          child.on('close', code => {
            if (code !== 0) return finish(true);
            try { finish(false, JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { finish(true); }
          });
          timer = setTimeout(() => finish('timeout'), statusTimeoutMs);
        } catch { finish(true); }
      });
    },
  });
}

// Reject after a bounded time even for a buggy injected adapter. Late proxy
// creation is separately handled below, so cancellation cannot orphan it.
function bounded(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(unavailable('timeout')), ms);
    Promise.resolve(promise).then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(unavailable(faults.get(error))); });
  });
}
function delay(ms, signal) {
  if (signal?.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); };
    const timer = setTimeout(done, ms);
    timer.unref?.();
    signal?.addEventListener('abort', done, { once: true });
  });
}

function probeDeadUnixSocket(socketPath, ms, signal) {
  if (signal?.aborted || ms < 1) return Promise.resolve(false);
  return new Promise(resolve => {
    let settled = false;
    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      try { socket.destroy(); } catch {}
      resolve(result);
    };
    const onAbort = () => finish(false);
    let socket;
    try { socket = net.connect(socketPath); } catch { return resolve(false); }
    const timer = setTimeout(() => finish(false), ms);
    timer.unref?.();
    signal?.addEventListener('abort', onAbort, { once: true });
    socket.once('connect', () => finish(false));
    socket.once('error', error => finish(error?.code === 'ECONNREFUSED' || error?.code === 'ENOENT'));
  });
}

function readProcessTable({ spawn, psExecutable, uid, timeoutMs, maxPsBytes, signal }) {
  if (signal?.aborted || timeoutMs < 1) return Promise.reject(unavailable());
  return new Promise((resolve, reject) => {
    let child, timer, total = 0, chunks = [], finished = false;
    const finish = (error, value) => {
      if (finished) return;
      finished = true; clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (error) { try { child?.kill('SIGKILL'); } catch {} reject(unavailable()); }
      else resolve(value);
    };
    const onAbort = () => finish(true);
    try {
      child = spawn(psExecutable, ['-U', String(uid), '-ww', '-o', 'pid=,ppid=,uid=,args='], { shell: false, stdio: ['ignore', 'pipe', 'ignore'] });
      signal?.addEventListener('abort', onAbort, { once: true });
      child.on('error', () => finish(true));
      child.stdout.on('error', () => finish(true));
      child.stdout.on('data', chunk => {
        total += chunk.length;
        if (total > maxPsBytes) return finish(true);
        chunks.push(chunk);
      });
      child.on('close', code => {
        if (code !== 0) return finish(true);
        finish(false, Buffer.concat(chunks).toString('utf8'));
      });
      timer = setTimeout(() => finish(true), timeoutMs);
      timer.unref?.();
    } catch { finish(true); }
  });
}

/**
 * Strictly verified orphan reclaimer for crashed foreground Serve processes.
 * Never calls `tailscale serve off/reset`, never removes filesystem entries,
 * and sends SIGTERM only when all independent checks prove a dead-socket orphan
 * owned by this UID with PPID=1 and exact argv matching our private socket shape.
 */
export function createOrphanReclaimer({
  socketParent,
  tailscaleExecutable,
  timeoutMs = 3000,
  probeTimeoutMs = 500,
  spawn = nodeSpawn,
  killProcess = process.kill.bind(process),
  psExecutable = '/bin/ps',
  maxPsBytes = 4 * 1024 * 1024,
  getuid = process.getuid,
  currentPid = process.pid,
} = {}) {
  if (typeof socketParent !== 'string' || !isAbsolute(socketParent) || socketParent.includes('\0') ||
      typeof tailscaleExecutable !== 'string' || !isAbsolute(tailscaleExecutable) || tailscaleExecutable.includes('\0') ||
      typeof spawn !== 'function' || typeof killProcess !== 'function' || typeof psExecutable !== 'string' || !psExecutable ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000 ||
      !Number.isSafeInteger(probeTimeoutMs) || probeTimeoutMs < 1 || probeTimeoutMs > 10000 ||
      !Number.isSafeInteger(maxPsBytes) || maxPsBytes < 1) throw unavailable();
  return async function reclaimOrphan({ port, socketPath, signal } = {}) {
    try {
      const deadline = Date.now() + timeoutMs;
      const remaining = () => deadline - Date.now();
      if (signal?.aborted || remaining() <= 0) return false;
      if (typeof getuid !== 'function') return false;
      const uidSelf = getuid();
      if (!Number.isSafeInteger(uidSelf) || uidSelf < 0) return false;
      if (typeof port !== 'string' || !/^[1-9][0-9]{0,4}$/.test(port) || +port > 65535) return false;
      if (typeof socketPath !== 'string' || !isAbsolute(socketPath) || socketPath.includes('\0') || Buffer.byteLength(socketPath) > 103) return false;
      const base = await realpath(socketParent);
      if (signal?.aborted || remaining() <= 0) return false;
      const parentInfo = await lstat(base);
      if (signal?.aborted || remaining() <= 0) return false;
      if (!parentInfo.isDirectory() || (parentInfo.uid !== 0 && parentInfo.uid !== uidSelf)) return false;
      if ((parentInfo.mode & 0o022) && !(parentInfo.mode & 0o1000)) return false;
      const dir = dirname(socketPath), dirName = basename(dir);
      if (dirname(dir) !== base || !/^mp-[0-9a-f]{32}$/.test(dirName) || basename(socketPath) !== 's' || join(base, dirName, 's') !== socketPath) return false;
      let socketExists = false;
      try {
        const dirInfo = await lstat(dir);
        if (!dirInfo.isDirectory() || (dirInfo.mode & 0o777) !== 0o700 || dirInfo.uid !== uidSelf) return false;
        try {
          const sockInfo = await lstat(socketPath);
          if (!sockInfo.isSocket() || sockInfo.uid !== uidSelf) return false;
          socketExists = true;
        } catch (error) {
          if (error?.code !== 'ENOENT') return false;
        }
      } catch (error) {
        if (error?.code !== 'ENOENT') return false;
      }
      if (signal?.aborted || remaining() <= 0) return false;
      if (socketExists && !await probeDeadUnixSocket(socketPath, Math.min(probeTimeoutMs, remaining()), signal)) return false;
      if (signal?.aborted || remaining() <= 0) return false;
      const table = await readProcessTable({ spawn, psExecutable, uid: uidSelf, timeoutMs: remaining(), maxPsBytes, signal });
      if (signal?.aborted || remaining() <= 0) return false;
      const expected = `${tailscaleExecutable} serve --https=${port} unix:${socketPath}`;
      const matches = [];
      for (const line of table.split(/\r?\n/)) {
        const match = /^\s*([1-9][0-9]*)\s+([0-9]+)\s+([0-9]+)\s+(.*)$/.exec(line);
        if (!match) continue;
        const pid = Number(match[1]), ppid = Number(match[2]), uid = Number(match[3]), args = match[4];
        if (!Number.isSafeInteger(pid) || pid <= 1 || pid === currentPid || ppid !== 1 || uid !== uidSelf) continue;
        if (args === expected) matches.push(pid);
      }
      if (matches.length !== 1) return false;
      if (signal?.aborted || remaining() <= 0) return false;
      const pid = matches[0];
      try { killProcess(pid, 'SIGTERM'); } catch (error) { return error?.code === 'ESRCH'; }
      while (!signal?.aborted && remaining() > 0) {
        try { killProcess(pid, 0); } catch (error) { return error?.code === 'ESRCH'; }
        await delay(Math.min(50, Math.max(1, remaining())), signal);
      }
      if (signal?.aborted) return false;
      try { killProcess(pid, 0); return false; } catch (error) { return error?.code === 'ESRCH'; }
    } catch { return false; }
  };
}

/**
 * Single-use foreground controller. `createProxy` supplies a fresh private
 * listener with {socketPath, stop(), failed}; caller must also bind proxy to a
 * per-connection verified upstream and guarantee trusted parent/ACL. Polling
 * bounds detection latency; it cannot make status, process and traffic atomic.
 */
export function createServeRuntime({
  authority,
  createProxy,
  adapter = createTailscaleAdapter(),
  reclaimOrphan,
  timeoutMs,
  statusTimeoutMs,
  startupMs = 15000,
  pollMs,
  monitorPollMs,
  monitorMaxFailures = 3,
} = {}) {
  const port = parseAuthority(authority);
  const effectiveTimeoutMs = timeoutMs ?? 3000;
  const effectiveStatusTimeoutMs = statusTimeoutMs ?? (timeoutMs ?? 8000);
  const effectivePollMs = pollMs ?? 1000;
  const effectiveMonitorPollMs = monitorPollMs ?? (pollMs ?? 5000);
  if (typeof createProxy !== 'function' || typeof adapter.status !== 'function' || typeof adapter.launch !== 'function' ||
      (reclaimOrphan !== undefined && typeof reclaimOrphan !== 'function') ||
      ![effectiveTimeoutMs, effectiveStatusTimeoutMs, startupMs, effectivePollMs, effectiveMonitorPollMs].every(v => Number.isSafeInteger(v) && v > 0 && v <= 60000) ||
      !Number.isSafeInteger(monitorMaxFailures) || monitorMaxFailures < 1 || monitorMaxFailures > 20) throw unavailable();
  let phase = 'idle', proxy, proxyPending, child, childDone, startPromise, stopPromise, monitor, sleepTimer, sleepDone, proxyCleanup, reclaimAbort;
  let stopped = false, childExited = false, notifyFailed, diagnostic = null, cleanupUnconfirmed = false;
  let monitorFailures = 0, exitGuardAttached = false;
  const record = (stage, code) => { if (!stopped && !diagnostic) diagnostic = sanitizeDiagnostic({ stage, code }); };
  const failed = new Promise(resolve => { notifyFailed = resolve; });
  const fail = (stage, code) => { record(stage, code); notifyFailed('serve-failed'); void stop().catch(() => {}); };
  const onProcessExit = () => { if (child && !childExited) { try { child.kill('SIGTERM'); } catch {} } };
  const attachExitGuard = () => { if (exitGuardAttached) return; exitGuardAttached = true; process.once('exit', onProcessExit); };
  const detachExitGuard = () => { if (!exitGuardAttached) return; exitGuardAttached = false; process.off('exit', onProcessExit); };
  const wait = ms => new Promise(resolve => {
    if (stopped) return resolve();
    sleepDone = resolve;
    sleepTimer = setTimeout(() => { sleepTimer = undefined; sleepDone = undefined; resolve(); }, ms);
    sleepTimer.unref?.();
  });
  const cancelWait = () => {
    if (sleepTimer) { clearTimeout(sleepTimer); sleepTimer = undefined; }
    if (sleepDone) { const done = sleepDone; sleepDone = undefined; done(); }
  };
  const closeProxy = () => {
    if (!proxy) return Promise.resolve();
    if (!proxyCleanup) {
      try { proxyCleanup = Promise.resolve(proxy.stop()); }
      catch { proxyCleanup = Promise.reject(unavailable()); }
    }
    return proxyCleanup;
  };
  const stop = () => {
    if (stopPromise) return stopPromise;
    stopped = true; phase = 'stopping'; clearTimeout(monitor); cancelWait();
    reclaimAbort?.abort(); reclaimAbort = undefined;
    // Initiate proxy shutdown immediately, before waiting for the child.
    const closing = closeProxy();
    if (child && !childExited) { try { child.kill('SIGTERM'); } catch {} }
    stopPromise = (async () => {
      let bad = false;
      try {
        try { await bounded(closing, effectiveTimeoutMs); } catch { bad = true; }
        // A late-created listener must not be reported as already cleaned up.
        // Even after a timeout the pending continuation still closes it; a failed
        // or timed-out barrier leaves shutdown explicitly unconfirmed.
        if (proxyPending) {
          try { await bounded(proxyPending, effectiveTimeoutMs); } catch { bad = true; }
        }
        if (child && !childExited) {
          if (!childDone) bad = true;
          try { if (!childDone) throw unavailable(); await bounded(childDone, effectiveTimeoutMs); } catch {
            try { if (!childExited) child.kill('SIGKILL'); } catch {}
            try { await bounded(childDone, effectiveTimeoutMs); } catch { bad = true; }
          }
        }
      } finally {
        detachExitGuard();
      }
      phase = 'stopped';
      if (bad) { cleanupUnconfirmed = true; throw unavailable(); }
    })();
    return stopPromise;
  };
  const fetchRawStatus = async () => {
    const value = await bounded(Promise.resolve().then(() => adapter.status()), effectiveStatusTimeoutMs);
    if (stopped) throw unavailable();
    return value;
  };
  const status = async stage => {
    try {
      const value = await fetchRawStatus();
      return classifyStatus(value, authority, proxy?.socketPath);
    } catch (error) {
      record(stage, faults.get(error) === 'timeout' ? 'status-timeout' : 'status-failed');
      throw unavailable();
    }
  };
  const scheduleMonitor = () => {
    if (stopped || childExited) return;
    clearTimeout(monitor);
    monitor = setTimeout(() => { void monitorOnce(); }, effectiveMonitorPollMs);
    monitor.unref?.();
  };
  async function monitorOnce() {
    if (stopped || childExited) return;
    let current;
    try {
      const value = await fetchRawStatus();
      current = classifyStatus(value, authority, proxy?.socketPath);
    } catch (error) {
      if (stopped || childExited) return;
      monitorFailures++;
      if (monitorFailures >= monitorMaxFailures) {
        fail('monitor', faults.get(error) === 'timeout' ? 'status-timeout' : 'status-failed');
        return;
      }
      scheduleMonitor();
      return;
    }
    if (stopped || childExited) return;
    if (current !== 'matching') {
      fail('monitor', 'mapping-mismatch');
      return;
    }
    monitorFailures = 0;
    scheduleMonitor();
  }
  async function run() {
    let stage = 'preflight';
    try {
      let preflightRaw;
      try { preflightRaw = await fetchRawStatus(); }
      catch (error) { record('preflight', faults.get(error) === 'timeout' ? 'status-timeout' : 'status-failed'); throw unavailable(); }
      let preflightKind = classifyStatus(preflightRaw, authority, undefined);
      if (preflightKind !== 'empty' && typeof reclaimOrphan === 'function') {
        const candidate = extractForegroundProxy(preflightRaw, authority);
        if (candidate) {
          let reclaimed = false;
          const abort = new AbortController();
          reclaimAbort = abort;
          try {
            if (!stopped) {
              reclaimed = await bounded(Promise.resolve().then(() => reclaimOrphan({ port, socketPath: candidate, signal: abort.signal })), effectiveTimeoutMs) === true;
            }
          } catch {
            reclaimed = false;
          } finally {
            abort.abort();
            if (reclaimAbort === abort) reclaimAbort = undefined;
          }
          if (stopped) throw unavailable();
          if (reclaimed) {
            const settleDeadline = Date.now() + effectiveTimeoutMs;
            while (!stopped) {
              let afterRaw;
              try { afterRaw = await fetchRawStatus(); }
              catch (error) { record('preflight', faults.get(error) === 'timeout' ? 'status-timeout' : 'status-failed'); throw unavailable(); }
              preflightKind = classifyStatus(afterRaw, authority, undefined);
              if (preflightKind === 'empty') break;
              if (extractForegroundProxy(afterRaw, authority) !== candidate || Date.now() >= settleDeadline) break;
              await wait(Math.min(effectivePollMs, 200, Math.max(1, settleDeadline - Date.now())));
            }
            if (stopped) throw unavailable();
          }
        }
      }
      if (preflightKind !== 'empty') { record('preflight', 'status-conflict'); throw unavailable(); }
      stage = 'proxy';
      proxyPending = Promise.resolve().then(createProxy).then(async created => {
        if (!created || typeof created.stop !== 'function') throw unavailable();
        proxy = created;
        if (typeof created.socketPath !== 'string' || !isAbsolute(created.socketPath)) {
          await closeProxy();
          throw unavailable();
        }
        if (stopped) await closeProxy();
        return created;
      });
      await bounded(proxyPending, effectiveTimeoutMs);
      if (proxy.failed && typeof proxy.failed.then === 'function') proxy.failed.then(() => { if (!stopped) fail('proxy', 'runtime-failed'); }, () => { if (!stopped) fail('proxy', 'runtime-failed'); });
      stage = 'prelaunch';
      if (stopped || await status('prelaunch') !== 'empty') { record('prelaunch', 'status-conflict'); throw unavailable(); }
      stage = 'launch';
      child = adapter.launch({ port, socketPath: proxy.socketPath });
      if (!child || typeof child.once !== 'function' || typeof child.on !== 'function' || typeof child.kill !== 'function') throw unavailable();
      attachExitGuard();
      childDone = new Promise(resolve => {
        const done = () => { if (childExited) return; childExited = true; detachExitGuard(); resolve(); if (!stopped) fail('launch', 'child-exit'); };
        // An error can mean kill failed, not that the process exited. Keep
        // listening and attempt bounded cleanup until exit/close confirms it.
        child.on('error', () => { if (!stopped) fail('launch', 'child-error'); });
        child.once('exit', done); child.once('close', done);
        if (child.exitCode != null || child.signalCode != null) done();
      });
      stage = 'readiness';
      const deadline = Date.now() + startupMs;
      while (!stopped && !childExited && Date.now() < deadline) {
        const current = await status('readiness');
        if (current === 'matching') {
          if (stopped || childExited) throw unavailable();
          phase = 'ready'; monitorFailures = 0; scheduleMonitor();
          return;
        }
        if (current !== 'empty') { record('readiness', 'status-conflict'); throw unavailable(); }
        await wait(Math.min(effectivePollMs, Math.max(1, deadline - Date.now())));
      }
      record('readiness', 'timeout');
      throw unavailable();
    } catch (error) {
      record(stage, stage === 'proxy' ? (faults.get(error) === 'timeout' ? 'create-timeout' : 'create-failed') : stage === 'launch' ? 'failed' : 'status-failed');
      try { await stop(); } catch {}
      throw unavailable();
    }
  }
  return Object.freeze({
    start() {
      if (stopped) return Promise.reject(unavailable());
      if (startPromise) return startPromise;
      if (phase !== 'idle') return Promise.reject(unavailable());
      phase = 'starting'; startPromise = run(); return startPromise;
    },
    stop,
    failed,
    get phase() { return phase; },
    get diagnostic() { return sanitizeDiagnostic(diagnostic); },
    get cleanupUnconfirmed() { return cleanupUnconfirmed; },
  });
}
