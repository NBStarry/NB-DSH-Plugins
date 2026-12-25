/**
 * Persistent state, revocable bridge token, and in-memory audit store for
 * @local/dsh-external-bridge. All mutations are serialized through one mutex
 * and written atomically (POSIX: 0700 dir, 0600 files; Windows: inherited ACLs).
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import { chmod, lstat, mkdir, open, rename, rm } from 'node:fs/promises';
import { isRelaySurface, validAgentapiPath, validConversationId } from './push-transport.js';
import { peerTitle } from './push-content.js';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0);
const windows = process.platform === 'win32';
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
  if (!stat.isDirectory() || (!windows && process.getuid && stat.uid !== process.getuid())) throw new Error('Unsafe bridge storage directory');
  if (windows) return;
  if ((stat.mode & 0o777) !== 0o700) await chmod(dir, 0o700);
}

function hasTokenFile(path) {
  if (!windows) return existsSync(path);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  return stat?.isFile() && stat.nlink === 1 && stat.size >= 32 && stat.size <= 256;
}

// A Windows reader can briefly prevent atomic replacement of the destination.
export async function renamePrivate(tmp, file) {
  for (let attempt = 1; ; attempt++) {
    try { return await rename(tmp, file); }
    catch (error) {
      if (!windows || attempt >= 5 || (error.code !== 'EPERM' && error.code !== 'EBUSY')) throw error;
      await delay(20 * attempt);
    }
  }
}

export async function writeAtomicPrivate(file, data) {
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`;
  const handle = await open(tmp, 'wx', 0o600);
  try {
    try { await handle.writeFile(data); await handle.sync(); }
    finally { await handle.close(); }
    await renamePrivate(tmp, file);
  } catch (error) {
    await rm(tmp, { force: true });
    throw error;
  }
}

const PUSH_DEFAULTS = Object.freeze({
  enabled: false, mode: 'direct', defaultConversationId: '',
  agentapiPath: windows ? '~/.gemini/antigravity/bin/agentapi.bat' : '~/.gemini/antigravity/bin/agentapi',
  events: Object.freeze({ turnEnd: true, approvalRequest: true, questionRequest: true }),
});
const INHERIT = Object.freeze({ mode: 'inherit', conversationId: '' });
const OFF = Object.freeze({ mode: 'off', conversationId: '' });
const plain = (value) => value && typeof value === 'object' && !Array.isArray(value);
const invalid = (field) => Object.assign(new Error('Invalid ' + field), { statusCode: 400, code: 'INVALID_REQUEST' });

const validSessionId = id => typeof id === 'string' && !!id && id.length <= 256 && id === id.trim();
const ADDRESS_KEYS = { conversationId: null, title: null, surface: null };
const BINDING_KEYS = { ...ADDRESS_KEYS, boundAt: null };

export function bindingAddress(value, name = 'binding') {
  checkKeys(value, ADDRESS_KEYS, name);
  if (!validConversationId(value.conversationId) ||
      (value.title !== undefined && (typeof value.title !== 'string' || value.title.length > 120)) ||
      (value.surface !== undefined && !isRelaySurface(value.surface))) throw invalid(name);
  return { conversationId: value.conversationId, title: peerTitle(value.title), surface: value.surface };
}

export function assertCompatibleBinding(boundTo, peer) {
  if (!boundTo || boundTo.conversationId === peer?.conversationId) return;
  const label = boundTo.title ? ` (${boundTo.title})` : '';
  throw Object.assign(new Error('Session is bound to Antigravity conversation ' + boundTo.conversationId + label),
    { statusCode: 409, code: 'SESSION_BOUND_CONFLICT', boundTo: { ...boundTo } });
}

function nextBinding(current, peer) {
  const same = current?.conversationId === peer.conversationId ? current : null;
  return Object.freeze({ conversationId: peer.conversationId, title: peer.title ?? same?.title ?? null,
    surface: peer.surface ?? same?.surface ?? 'app', boundAt: same?.boundAt ?? Date.now() });
}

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
      if (!validSessionId(id)) continue;
      const clean = normalizeSessionEntry(entry);
      if (clean) {
        authorizedSessions[id] = clean;
        count += 1;
      }
    }
  }
  const bindings = Object.create(null);
  if (plain(src.bindings)) for (const [id, binding] of Object.entries(src.bindings)) {
    if (!Object.hasOwn(authorizedSessions, id)) continue;
    try {
      checkKeys(binding, BINDING_KEYS, 'stored binding');
      const { boundAt, title, ...address } = binding;
      const peer = bindingAddress({ ...address, title: title ?? undefined });
      if (Number.isSafeInteger(boundAt) && boundAt > 0) bindings[id] = nextBinding({ ...peer, boundAt }, peer);
    } catch { /* skip malformed state, never use it as a route */ }
  }
  return {
    version: 1,
    enabled,
    tokenHash: tokenHash && tokenSalt ? tokenHash : null,
    tokenSalt: tokenHash && tokenSalt ? tokenSalt : null,
    push,
    authorizedSessions,
    bindings,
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
    const privateMode = (stat, mask) => windows || ((!process.getuid || stat.uid === process.getuid()) && !(stat.mode & mask));
    if (!dirStat.isDirectory() || !privateMode(dirStat, 0o077)) throw invalid('storage directory');
    if (windows && !lstatSync(statePath).isFile()) throw invalid('private state');
    fd = openSync(statePath, READ_FLAGS);
    const stat = fstatSync(fd);
    if (!stat.isFile() || !privateMode(stat, 0o177) || stat.size > 512 * 1024) throw invalid('private state');
    state = normalizeState(JSON.parse(readFileSync(fd, 'utf8')));
  } catch (error) {
    if (error.code !== 'ENOENT') logger?.warn?.('external-bridge: state unreadable; bridge and push are disabled');
  } finally { if (fd !== undefined) closeSync(fd); }

  async function persist(next, onCommit) {
    await ensurePrivateDir(directory);
    await writeAtomicPrivate(statePath, `${JSON.stringify(next, null, 2)}\n`);
    state = next;
    onCommit?.();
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
      bindings: { ...state.bindings },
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
    getBinding: sessionId => Object.hasOwn(state.bindings, sessionId) ? state.bindings[sessionId] : null,

    async setEnabled(enabled) {
      return mutex(async () => {
        const want = Boolean(enabled);
        if (want && (!state.tokenHash || !hasTokenFile(tokenPath))) {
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

    async setSessionAuthorization(sessionId, { authorized, allowApproval, requireAuthorized, bindTo, validate, onBindingChanged } = {}) {
      if (!validSessionId(sessionId)) throw invalid('sessionId');
      if (bindTo !== undefined && authorized === false) throw invalid('bindTo during revocation');
      const peer = bindTo === undefined ? null : bindingAddress(bindTo, 'bindTo');
      return mutex(async () => {
        validate?.();
        const nextSessions = Object.assign(Object.create(null), state.authorizedSessions);
        const bindings = { ...state.bindings };
        if (requireAuthorized && !Object.hasOwn(nextSessions, sessionId)) throw invalid('session authorization (revoked)');
        if (authorized === false) {
          delete nextSessions[sessionId];
          delete bindings[sessionId];
          await persist({ ...state, authorizedSessions: nextSessions, bindings });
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
          let bindingChanged = false;
          if (peer) {
            const current = Object.hasOwn(bindings, sessionId) ? bindings[sessionId] : null;
            assertCompatibleBinding(current, peer);
            bindingChanged = !current;
            bindings[sessionId] = nextBinding(current, peer);
          }
          await persist({ ...state, authorizedSessions: nextSessions, bindings }, bindingChanged ? () => onBindingChanged?.(peer) : undefined);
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

    async setSessionBinding(sessionId, address, { force = false, forSend = false, validate, onBindingChanged } = {}) {
      if (!validSessionId(sessionId)) throw invalid('sessionId');
      if (typeof force !== 'boolean') throw invalid('force');
      const peer = address === null ? null : bindingAddress(address);
      return mutex(async () => {
        validate?.();
        if (!Object.hasOwn(state.authorizedSessions, sessionId)) {
          throw Object.assign(new Error('Explicit session authorization required'), { statusCode: 403, code: 'FORBIDDEN' });
        }
        const current = Object.hasOwn(state.bindings, sessionId) ? state.bindings[sessionId] : null;
        if (!force && (peer || forSend)) assertCompatibleBinding(current, peer);
        if ((!peer && !current) || (forSend && current)) return current;
        const bindingChanged = current?.conversationId !== peer?.conversationId;
        const bindings = { ...state.bindings };
        if (peer) bindings[sessionId] = nextBinding(current, peer);
        else delete bindings[sessionId];
        await persist({ ...state, bindings }, bindingChanged ? () => onBindingChanged?.(peer) : undefined);
        recordAudit({ action: peer ? 'session.bind' : 'session.unbind', sessionId, ok: true });
        return peer ? bindings[sessionId] : null;
      });
    },

    async clearArchivedBindings(ids) {
      return mutex(async () => {
        const bindings = { ...state.bindings };
        let changed = false;
        for (const id of ids) if (Object.hasOwn(bindings, id)) { delete bindings[id]; changed = true; }
        if (changed) await persist({ ...state, bindings });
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
        await persist({ ...state, authorizedSessions: {}, bindings: {} });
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
