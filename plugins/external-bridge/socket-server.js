/**
 * Local HTTP RPC over a Windows named pipe or a Unix socket (0700 dir, 0600 socket).
 * Never binds TCP. Both transports require Bearer token auth.
 */
import { createHash } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import { chmod, lstat, mkdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const MAX_BODY_BYTES = 256 * 1024;
const MAX_UNIX_PATH_BYTES = 100; // macOS sun_path limit is 104 bytes including NUL

export function isWindowsPipePath(path) {
  return typeof path === 'string' && /^\\\\[.?]\\pipe\\(?!\.{1,2}$)[^\\/\x00-\x1f\x7f-\x9f]+$/i.test(path);
}

export function resolveSocketPath(homeDir, platform = process.platform) {
  if (platform === 'win32') {
    const digest = createHash('sha256').update(resolve(homeDir).toLowerCase()).digest('hex').slice(0, 16);
    return `\\\\.\\pipe\\dsh-ext-bridge-${digest}`;
  }
  const preferred = join(homeDir, 'run', 'ext-bridge.sock');
  if (Buffer.byteLength(preferred, 'utf8') <= MAX_UNIX_PATH_BYTES) {
    return preferred;
  }
  const digest = createHash('sha256').update(homeDir).digest('hex').slice(0, 12);
  const inTmpdir = join(tmpdir(), `dsh-eb-${digest}`, 's');
  if (Buffer.byteLength(inTmpdir, 'utf8') <= MAX_UNIX_PATH_BYTES) {
    return inTmpdir;
  }
  return join('/tmp', `dsh-eb-${digest}`, 's');
}

function isLiveUnixSocket(socketPath) {
  return new Promise((resolve) => {
    const probe = net.createConnection(socketPath);
    const done = (alive) => {
      probe.removeAllListeners();
      probe.destroy();
      resolve(alive);
    };
    probe.once('connect', () => done(true));
    probe.once('error', () => done(false));
  });
}

async function prepareSocketPath(socketPath) {
  if (process.platform === 'win32') {
    if (!isWindowsPipePath(socketPath)) throw new Error('Bridge requires a local Windows named pipe');
    if (await isLiveUnixSocket(socketPath)) {
      throw new Error('Another external-bridge listener is already active on this pipe');
    }
    return;
  }
  const dir = dirname(socketPath);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const dirStat = await lstat(dir);
  if (!dirStat.isDirectory()) throw new Error('Bridge socket parent is not a directory');
  if (typeof process.getuid === 'function' && dirStat.uid !== process.getuid()) {
    throw new Error('Bridge socket parent is not owned by the current user');
  }
  if ((dirStat.mode & 0o777) !== 0o700) await chmod(dir, 0o700);
  let existing;
  try {
    existing = await lstat(socketPath);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  if (existing) {
    if (!existing.isSocket()) throw new Error('Refusing to overwrite non-socket file at bridge socket path');
    if (typeof process.getuid === 'function' && existing.uid !== process.getuid()) {
      throw new Error('Refusing to replace socket owned by another user');
    }
    if (await isLiveUnixSocket(socketPath)) {
      throw new Error('Another external-bridge listener is already active on this socket');
    }
    await unlink(socketPath);
  }
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        req.destroy();
        reject(Object.assign(new Error('Request body too large'), { code: 'BODY_TOO_LARGE', statusCode: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('error', (err) => reject(err));
    req.on('end', () => {
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(Object.assign(new Error('Expected a JSON object body'), { code: 'INVALID_REQUEST', statusCode: 400 }));
          return;
        }
        resolve(parsed);
      } catch {
        reject(Object.assign(new Error('Invalid JSON body'), { code: 'INVALID_JSON', statusCode: 400 }));
      }
    });
  });
}

function sendJson(res, status, payload) {
  if (res.destroyed || res.writableEnded) return;
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(body.length),
    'cache-control': 'no-store',
  });
  res.end(body);
}

export async function startSocketServer({ socketPath, verifyToken, dispatchRpc, recordAudit }) {
  await prepareSocketPath(socketPath);
  const sockets = new Set();

  const server = http.createServer(async (req, res) => {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    req.on('aborted', cancel);
    res.on('close', () => { if (!res.writableFinished) cancel(); });

    if (req.method !== 'POST' || req.url !== '/rpc') {
      sendJson(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: 'Not found' } });
      return;
    }
    const authHeader = req.headers.authorization;
    const token = typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
      ? authHeader.slice('Bearer '.length).trim()
      : '';
    if (!verifyToken(token)) {
      recordAudit?.({ action: 'mcp.auth', ok: false, detail: 'rejected invalid or missing token' });
      sendJson(res, 401, { ok: false, error: { code: 'UNAUTHORIZED', message: 'Invalid or missing bridge token' } });
      return;
    }

    try {
      const body = await readJsonBody(req);
      const stillAuthorized = () => {
        if (verifyToken(token)) return true;
        cancel();
        sendJson(res, 401, { ok: false, error: { code: 'UNAUTHORIZED', message: 'Bridge access revoked' } });
        return false;
      };
      if (!stillAuthorized()) return;
      const result = await dispatchRpc(body.method, body.params ?? {}, controller.signal);
      if (!stillAuthorized()) return;
      if (body.method === 'push_watch') {
        // The open response is the sidecar's execution permit. Closing it kills the local child.
        const close = () => res.destroy();
        if (controller.signal.aborted || result.signal.aborted) return close();
        result.signal.addEventListener('abort', close, { once: true });
        res.once('close', () => result.signal.removeEventListener('abort', close));
        res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });
        res.write(`${JSON.stringify({ leaseId: body.params.leaseId, job: result.job })}\n`);
        return;
      }
      sendJson(res, 200, { ok: true, result });
    } catch (error) {
      const status = Number.isInteger(error?.statusCode) && error.statusCode >= 400 && error.statusCode < 600
        ? error.statusCode
        : 500;
      const code = typeof error?.code === 'string' ? error.code : 'INTERNAL_ERROR';
      const message = status === 500 && code === 'INTERNAL_ERROR'
        ? 'Internal bridge error'
        : String(error?.message ?? 'Bridge error');
      sendJson(res, status, { ok: false, error: { code, message,
        ...(code === 'SESSION_BOUND_CONFLICT' ? { boundTo: error.boundTo } : {}) } });
    }
  });

  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });

  await new Promise((resolve, reject) => {
    const onError = (err) => { server.off('listening', onListening); reject(err); };
    const onListening = () => { server.off('error', onError); resolve(); };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(socketPath);
  });
  try { if (process.platform !== 'win32') await chmod(socketPath, 0o600); }
  catch (error) {
    await new Promise(resolve => { server.close(resolve); for (const sock of sockets) sock.destroy(); });
    throw error;
  }

  // Invalidate in-flight pulls/watches on token rotation, without closing the listener.
  const disconnect = () => Promise.all([...sockets].map(socket => new Promise(resolve => {
    socket.once('close', resolve);
    socket.destroy();
  })));
  let stopping = null;
  const stop = () => {
    if (stopping) return stopping;
    stopping = (async () => {
      await new Promise((resolve) => {
        server.close(() => resolve());
        for (const sock of sockets) sock.destroy();
      });
      if (process.platform !== 'win32') await unlink(socketPath).catch(() => {});
    })();
    return stopping;
  };

  return Object.freeze({ socketPath, stop, disconnect });
}
