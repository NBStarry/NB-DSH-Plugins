/**
 * Persistent state, revocable bridge token, and in-memory audit store for
 * @local/dsh-external-bridge. All mutations are serialized through one mutex
 * and written atomically with owner-only permissions (0700 dir, 0600 files).
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { chmod, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const STATE_FILE = 'state.json';
const TOKEN_FILE = 'bridge.token';
const ENDPOINT_FILE = 'endpoint.json';
const AUDIT_LIMIT = 50;
const MAX_AUTHORIZED_SESSIONS = 200;

export function dshHome() {
  return process.env.DSH_HOME || join(homedir(), '.dsh');
}

export function defaultBridgeDir(home = dshHome()) {
  return join(home, 'storages', 'dsh-external-bridge');
}

function hashToken(token, salt) {
  return createHash('sha256').update(`${salt}:${token}`).digest('hex');
}

function createMutex() {
  let chain = Promise.resolve();
  return (fn) => {
    const run = chain.then(fn, fn);
    chain = run.then(() => {}, () => {});
    return run;
  };
}

async function ensurePrivateDir(dir) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700).catch(() => {});
}

async function writeAtomicPrivate(file, data) {
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`;
  await writeFile(tmp, data, { mode: 0o600 });
  await chmod(tmp, 0o600).catch(() => {});
  await rename(tmp, file);
}

function normalizeSessionEntry(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const authorizedAt = Number.isSafeInteger(value.authorizedAt) && value.authorizedAt > 0
    ? value.authorizedAt
    : Date.now();
  return {
    authorizedAt,
    allowApproval: value.allowApproval !== false,
  };
}

function normalizeState(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const enabled = src.enabled === true;
  const tokenHash = typeof src.tokenHash === 'string' && /^[0-9a-f]{64}$/.test(src.tokenHash) ? src.tokenHash : null;
  const tokenSalt = typeof src.tokenSalt === 'string' && /^[0-9a-f]{32}$/.test(src.tokenSalt) ? src.tokenSalt : null;
  const tokenPrefix = typeof src.tokenPrefix === 'string' && src.tokenPrefix.length <= 16 ? src.tokenPrefix : null;
  const authorizedSessions = {};
  if (src.authorizedSessions && typeof src.authorizedSessions === 'object' && !Array.isArray(src.authorizedSessions)) {
    let count = 0;
    for (const [id, entry] of Object.entries(src.authorizedSessions)) {
      if (count >= MAX_AUTHORIZED_SESSIONS) break;
      if (typeof id !== 'string' || !id || id.length > 256 || id !== id.trim()) continue;
      const clean = normalizeSessionEntry(entry);
      if (clean) {
        authorizedSessions[id] = clean;
        count += 1;
      }
    }
  }
  return {
    version: 1,
    enabled,
    tokenHash: tokenHash && tokenSalt ? tokenHash : null,
    tokenSalt: tokenHash && tokenSalt ? tokenSalt : null,
    tokenPrefix: tokenHash && tokenSalt ? tokenPrefix : null,
    authorizedSessions,
  };
}

export function createBridgeStore({ directory = defaultBridgeDir(), logger } = {}) {
  const statePath = join(directory, STATE_FILE);
  const tokenPath = join(directory, TOKEN_FILE);
  const endpointPath = join(directory, ENDPOINT_FILE);
  const mutex = createMutex();
  const audit = [];
  let state = normalizeState(null);

  try {
    if (existsSync(statePath)) {
      state = normalizeState(JSON.parse(readFileSync(statePath, 'utf8')));
    }
  } catch (error) {
    logger?.warn?.(`external-bridge: ignoring unreadable state at ${statePath}: ${String(error?.message ?? error)}`);
  }

  async function persist(next) {
    await ensurePrivateDir(directory);
    await writeAtomicPrivate(statePath, `${JSON.stringify(next, null, 2)}\n`);
    state = next;
    return state;
  }

  function recordAudit(entry) {
    audit.push({
      at: Date.now(),
      action: String(entry.action ?? 'unknown'),
      sessionId: typeof entry.sessionId === 'string' ? entry.sessionId : null,
      ok: entry.ok === true,
      detail: typeof entry.detail === 'string' ? entry.detail.slice(0, 240) : '',
    });
    while (audit.length > AUDIT_LIMIT) audit.shift();
  }

  function snapshot() {
    const authorized = {};
    for (const [id, entry] of Object.entries(state.authorizedSessions)) {
      authorized[id] = { ...entry };
    }
    return {
      enabled: state.enabled,
      tokenConfigured: state.tokenHash !== null,
      tokenPrefix: state.tokenPrefix,
      tokenPath,
      endpointPath,
      authorizedSessions: authorized,
      audit: audit.slice(-AUDIT_LIMIT).reverse(),
    };
  }

  function verifyToken(candidate) {
    if (!state.enabled || !state.tokenHash || !state.tokenSalt) return false;
    if (typeof candidate !== 'string' || candidate.length < 32 || candidate.length > 256) return false;
    const expected = Buffer.from(state.tokenHash, 'hex');
    const actual = Buffer.from(hashToken(candidate, state.tokenSalt), 'hex');
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  }

  async function rotateTokenUnlocked() {
    const token = randomBytes(32).toString('base64url');
    const salt = randomBytes(16).toString('hex');
    const next = {
      ...state,
      tokenHash: hashToken(token, salt),
      tokenSalt: salt,
      tokenPrefix: token.slice(0, 8),
    };
    await ensurePrivateDir(directory);
    await writeAtomicPrivate(tokenPath, `${token}\n`);
    await persist(next);
    recordAudit({ action: 'token.rotate', ok: true, detail: `prefix=${next.tokenPrefix}` });
    return { tokenPrefix: next.tokenPrefix, tokenPath };
  }

  return {
    directory,
    statePath,
    tokenPath,
    endpointPath,
    snapshot,
    recordAudit,
    verifyToken,
    isEnabled: () => state.enabled,
    isAuthorized: (sessionId) => typeof sessionId === 'string' && Object.hasOwn(state.authorizedSessions, sessionId),
    getAuthorization: (sessionId) => (
      typeof sessionId === 'string' && Object.hasOwn(state.authorizedSessions, sessionId)
        ? { ...state.authorizedSessions[sessionId] }
        : null
    ),
    isApprovalAllowed: (sessionId) => (
      typeof sessionId === 'string'
      && Object.hasOwn(state.authorizedSessions, sessionId)
      && state.authorizedSessions[sessionId].allowApproval === true
    ),
    authorizedSessionIds: () => Object.keys(state.authorizedSessions),

    async setEnabled(enabled) {
      return mutex(async () => {
        const want = Boolean(enabled);
        if (want && (!state.tokenHash || !existsSync(tokenPath))) {
          await rotateTokenUnlocked();
        }
        const next = { ...state, enabled: want };
        await persist(next);
        recordAudit({ action: want ? 'bridge.enable' : 'bridge.disable', ok: true });
        return snapshot();
      });
    },

    async rotateToken() {
      return mutex(async () => {
        await rotateTokenUnlocked();
        return snapshot();
      });
    },

    async setSessionAuthorization(sessionId, { authorized, allowApproval } = {}) {
      if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 256 || sessionId !== sessionId.trim()) {
        throw Object.assign(new Error('Invalid sessionId'), { code: 'INVALID_REQUEST' });
      }
      return mutex(async () => {
        const nextSessions = { ...state.authorizedSessions };
        if (authorized === false) {
          delete nextSessions[sessionId];
          await persist({ ...state, authorizedSessions: nextSessions });
          recordAudit({ action: 'session.revoke', sessionId, ok: true });
        } else {
          const existing = nextSessions[sessionId];
          if (!existing && Object.keys(nextSessions).length >= MAX_AUTHORIZED_SESSIONS) {
            throw Object.assign(new Error('Maximum number of authorized sessions reached'), { code: 'LIMIT_REACHED' });
          }
          nextSessions[sessionId] = {
            authorizedAt: existing?.authorizedAt ?? Date.now(),
            allowApproval: typeof allowApproval === 'boolean' ? allowApproval : (existing?.allowApproval ?? true),
          };
          await persist({ ...state, authorizedSessions: nextSessions });
          recordAudit({
            action: existing ? 'session.update' : 'session.authorize',
            sessionId,
            ok: true,
            detail: `allowApproval=${nextSessions[sessionId].allowApproval}`,
          });
        }
        return snapshot();
      });
    },

    async revokeAllSessions() {
      return mutex(async () => {
        const count = Object.keys(state.authorizedSessions).length;
        await persist({ ...state, authorizedSessions: {} });
        recordAudit({ action: 'session.revoke_all', ok: true, detail: `count=${count}` });
        return snapshot();
      });
    },

    async writeEndpoint({ socketPath, pid = process.pid }) {
      return mutex(async () => {
        await ensurePrivateDir(directory);
        await writeAtomicPrivate(endpointPath, `${JSON.stringify({
          version: 1,
          socketPath,
          tokenPath,
          pid,
          startedAt: Date.now(),
        }, null, 2)}\n`);
      });
    },

    async removeEndpoint() {
      return mutex(async () => {
        await rm(endpointPath, { force: true }).catch(() => {});
      });
    },
  };
}
