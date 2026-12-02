/**
 * Persistent state, revocable bridge token, and in-memory audit store for
 * @local/dsh-external-bridge. All mutations are serialized through one mutex
 * and written atomically with owner-only permissions (0700 dir, 0600 files).
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import { chmod, lstat, mkdir, open, rename, rm } from 'node:fs/promises';
import { validAgentapiPath, validConversationId } from './push-transport.js';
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

export async function ensurePrivateDir(dir) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const stat = await lstat(dir);
  if (!stat.isDirectory() || (process.getuid && stat.uid !== process.getuid())) throw new Error('Unsafe bridge storage directory');
  if ((stat.mode & 0o777) !== 0o700) await chmod(dir, 0o700);
}

export async function writeAtomicPrivate(file, data) {
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`;
  const handle = await open(tmp, 'wx', 0o600);
  try {
    try { await handle.writeFile(data); await handle.sync(); }
    finally { await handle.close(); }
    await rename(tmp, file);
  } catch (error) {
    await rm(tmp, { force: true });
    throw error;
  }
}

const PUSH_DEFAULTS = Object.freeze({
  enabled: false, mode: 'direct', defaultConversationId: '', agentapiPath: '~/.gemini/antigravity/bin/agentapi',
  events: Object.freeze({ turnEnd: true, approvalRequest: true, questionRequest: true }),
});
const INHERIT = Object.freeze({ mode: 'inherit', conversationId: '' });
const OFF = Object.freeze({ mode: 'off', conversationId: '' });
const plain = (value) => value && typeof value === 'object' && !Array.isArray(value);
const invalid = (field) => Object.assign(new Error('Invalid ' + field), { statusCode: 400, code: 'INVALID_REQUEST' });

function checkKeys(value, defaults, name) {
  if (!plain(value) || Object.keys(value).some((k) => !Object.hasOwn(defaults, k))) throw invalid(name);
}

export function pushConfig(patch, current = PUSH_DEFAULTS) {
  checkKeys(patch, PUSH_DEFAULTS, 'push configuration');
  const cfg = { ...current, ...patch };
  if (typeof cfg.enabled !== 'boolean') throw invalid('push.enabled');
  if (cfg.mode !== 'direct' && cfg.mode !== 'sidecar') throw invalid('channel mode');
  if (cfg.defaultConversationId !== '' && !validConversationId(cfg.defaultConversationId)) throw invalid('defaultConversationId');
  if (!validAgentapiPath(cfg.agentapiPath)) throw invalid('agentapiPath (expected absolute path or ~/)');
  const events = patch.events === undefined ? {} : patch.events;
  checkKeys(events, PUSH_DEFAULTS.events, 'event switches');
  if (Object.values(events).some((v) => typeof v !== 'boolean')) throw invalid('event switch');
  return Object.freeze({ ...cfg, events: Object.freeze({ ...current.events, ...events }) });
}

export function sessionPush(patch, current = INHERIT) {
  checkKeys(patch, INHERIT, 'session push override');
  const cfg = { ...current, ...patch };
  if (cfg.mode !== 'inherit' && cfg.mode !== 'off') throw invalid('session push mode');
  if (cfg.conversationId !== '' && !validConversationId(cfg.conversationId)) throw invalid('conversationId');
  return Object.freeze(cfg);
}

function normalizeSessionEntry(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const authorizedAt = Number.isSafeInteger(value.authorizedAt) && value.authorizedAt > 0
    ? value.authorizedAt
    : Date.now();
  let push;
  try { push = sessionPush(value.push === undefined ? {} : value.push); }
  catch { push = OFF; } // A damaged override must never silently redirect to the global recipient.
  return { authorizedAt, allowApproval: value.allowApproval === undefined || value.allowApproval === true, push };
}

function normalizeState(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const enabled = src.enabled === true;
  const tokenHash = typeof src.tokenHash === 'string' && /^[0-9a-f]{64}$/.test(src.tokenHash) ? src.tokenHash : null;
  const tokenSalt = typeof src.tokenSalt === 'string' && /^[0-9a-f]{32}$/.test(src.tokenSalt) ? src.tokenSalt : null;
  let push;
  try { push = pushConfig(src.push === undefined ? {} : src.push); }
  catch { push = PUSH_DEFAULTS; }
  const authorizedSessions = Object.create(null);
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
    push,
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

  let fd;
  try {
    const dirStat = lstatSync(directory);
    const own = stat => !process.getuid || stat.uid === process.getuid();
    if (!dirStat.isDirectory() || !own(dirStat) || (dirStat.mode & 0o077)) throw invalid('storage directory');
    fd = openSync(statePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || !own(stat) || (stat.mode & 0o177) || stat.size > 512 * 1024) throw invalid('private state');
    state = normalizeState(JSON.parse(readFileSync(fd, 'utf8')));
  } catch (error) {
    if (error.code !== 'ENOENT') logger?.warn?.('external-bridge: state unreadable; bridge and push are disabled');
  } finally { if (fd !== undefined) closeSync(fd); }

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
    const authorized = Object.create(null);
    for (const [id, entry] of Object.entries(state.authorizedSessions)) {
      authorized[id] = { ...entry };
    }
    return {
      enabled: state.enabled,
      tokenConfigured: state.tokenHash !== null,
      push: state.push,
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
    };
    await ensurePrivateDir(directory);
    await writeAtomicPrivate(tokenPath, `${token}\n`);
    await persist(next);
    recordAudit({ action: 'token.rotate', ok: true });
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
    getPushConfig: () => state.push,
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

    async setSessionAuthorization(sessionId, { authorized, allowApproval, requireAuthorized } = {}) {
      if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 256 || sessionId !== sessionId.trim()) {
        throw Object.assign(new Error('Invalid sessionId'), { code: 'INVALID_REQUEST' });
      }
      return mutex(async () => {
        const nextSessions = Object.assign(Object.create(null), state.authorizedSessions);
        if (requireAuthorized && !Object.hasOwn(nextSessions, sessionId)) throw invalid('session authorization (revoked)');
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
            push: existing?.push ?? INHERIT,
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

    async setPushConfig(patch) {
      return mutex(() => persist({ ...state, push: pushConfig(patch, state.push) }).then(snapshot));
    },

    async setSessionPush(sessionId, patch) {
      return mutex(async () => {
        if (!Object.hasOwn(state.authorizedSessions, sessionId)) {
          throw Object.assign(new Error('Explicit authorization required'), { statusCode: 403 });
        }
        const auth = state.authorizedSessions[sessionId];
        await persist({ ...state, authorizedSessions: { ...state.authorizedSessions,
          [sessionId]: { ...auth, push: sessionPush(patch, auth.push) } } });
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
