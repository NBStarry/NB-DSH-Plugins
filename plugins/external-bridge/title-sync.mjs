import { randomUUID } from 'node:crypto';
import http from 'node:http';
import { constants } from 'node:fs';
import { access, lstat, open, realpath, unlink } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { isRelaySurface, validConversationId } from './push-transport.js';
import { peerTitle } from './push-content.js';
import { READ_FLAGS, renamePrivate } from './store.js';

export const WAIT_PREFIX = '⏳[DSH] ';
export const INPUT_PREFIX = '⚠️[DSH] ';
const prefixes = [WAIT_PREFIX, INPUT_PREFIX];
const prefixFor = state => ['waiting_approval', 'waiting_question'].includes(state) ? INPUT_PREFIX :
  ['queued', 'running', 'delivering'].includes(state) ? WAIT_PREFIX : undefined;
const MAX_RECORDS = 128, MAX_TITLE = 1024, MAX_RECORD_BYTES = 1024 * 1024;
const text = value => typeof value === 'string' && value.length <= MAX_TITLE && !value.includes('\0');
const invalid = () => new Error('Title sync state unavailable.');
const ownerOnly = stat => process.platform === 'win32' || (stat.uid === process.getuid?.() && (stat.mode & 0o077) === 0);

const record = value => value && typeof value === 'object' && !Array.isArray(value);
const CONVERSATION_LIMIT = 60;
const RUN_STATES = ['RUN_STATE_UNSPECIFIED', 'RUN_STATE_IDLE', 'RUN_STATE_RUNNING', 'RUN_STATE_CANCELLING'];
const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

export const validProjectId = id => typeof id === 'string' && id.length > 0 && id.length <= 128 && id !== '.' && id !== '..' && !/[^A-Za-z0-9._-]/.test(id);
export function safeProjectName(value) {
  if (typeof value !== 'string' || /[\\/\0]/.test(value)) return;
  const name = peerTitle(value.trim());
  return name && name !== '.' && name !== '..' && !/^[A-Za-z]:/.test(name) ? name : undefined;
}

export function conversationTitles(address, token, { resolveProjectName } = {}) {
  const match = typeof address === 'string' && /^(127\.0\.0\.1|localhost|\[::1\]):([1-9][0-9]{0,4})$/.exec(address);
  if (!match || match[0] !== address || Number(match[2]) > 65535 || typeof token !== 'string' ||
      token.length > 1024 || !token || /[^\x21-\x7e]/.test(token)) throw invalid();
  const hostname = match[1] === '[::1]' ? '::1' : '127.0.0.1', port = Number(match[2]);
  async function request(method, params, signal) {
    const body = JSON.stringify(params);
    try {
      const deadline = AbortSignal.timeout(3000);
      return await new Promise((resolve, reject) => {
        const fail = () => reject(invalid());
        const req = http.request({ hostname, port, agent: false, method: 'POST', path: '/product.v1.ConversationService/' + method,
          signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
          headers: { 'Content-Type': 'application/json', 'Connect-Protocol-Version': '1',
            'x-antigravity-csrf-token': token, 'Content-Length': Buffer.byteLength(body) } }, res => {
          res.once('error', fail); res.once('aborted', fail);
          if (res.statusCode !== 200) { res.destroy(); fail(); return; }
          let size = 0;
          const chunks = [];
          res.on('data', chunk => {
            size += chunk.length;
            if (size > MAX_RECORD_BYTES) { res.destroy(); fail(); } else chunks.push(chunk);
          });
          res.once('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { fail(); } });
        });
        req.once('error', fail); req.end(body);
      });
    } catch { throw invalid(); }
  }
  async function invoke(method, conversationId, patch, signal) {
    if (!validConversationId(conversationId)) throw invalid();
    const reply = await request(method, { conversationId, ...patch }, signal);
    const value = record(reply) && !Object.hasOwn(reply, 'id') ? reply.conversation : reply;
    if (!record(value) || value.id !== conversationId ||
        (value.annotations !== undefined && !record(value.annotations)) || (value.state !== undefined && !record(value.state))) throw invalid();
    const title = value.annotations?.title, summary = value.state?.summary;
    const custom = typeof title === 'string' && title !== '' ? title : null;
    const display = custom ?? (typeof summary === 'string' ? summary : '');
    if (!text(display)) throw invalid();
    return { custom, display };
  }
  const readTitle = (id, signal) => invoke('GetConversation', id, undefined, signal);
  // Antigravity 2.37's bundled local API guide specifies recent-first ordering and this single-page response.
  async function listConversations(surface, signal) {
    if (!isRelaySurface(surface)) throw invalid();
    const deadline = AbortSignal.timeout(3000);
    signal = signal ? AbortSignal.any([signal, deadline]) : deadline;
    const reply = await request('ListConversations', { pageSize: CONVERSATION_LIMIT }, signal);
    if (!record(reply) || !Array.isArray(reply.conversations) ||
        (reply.nextPageToken !== undefined && typeof reply.nextPageToken !== 'string')) throw invalid();
    const rows = new Map(), projects = new Map();
    for (const row of reply.conversations.slice(0, CONVERSATION_LIMIT)) {
      if (!record(row) || !validConversationId(row.id) ||
          (row.annotations !== undefined && !record(row.annotations)) ||
          (row.metadata !== undefined && !record(row.metadata)) ||
          (row.state !== undefined && !record(row.state))) throw invalid();
      const custom = row.annotations?.title;
      const display = custom || row.state?.summary;
      const runState = row.state?.runState;
      const updateTime = row.state?.updateTime;
      if ((custom !== undefined && !text(custom)) || (display !== undefined && !text(display)) ||
          (runState !== undefined && !RUN_STATES.includes(runState)) ||
          (updateTime !== undefined && (typeof updateTime !== 'string' || !RFC3339.test(updateTime) || !(Date.parse(updateTime) >= 0)))) throw invalid();
      const title = display?.replace(/[\p{Cc}\u2028\u2029]/gu, ' ').trim().slice(0, 120);
      if (!rows.has(row.id)) {
        rows.set(row.id, { id: row.id, surface,
          ...(title ? { title } : {}), ...(runState === undefined ? {} : { runState }), ...(updateTime === undefined ? {} : { updateTime }) });
        if (validProjectId(row.metadata?.projectId)) projects.set(row.id, row.metadata.projectId);
      }
    }
    if (typeof resolveProjectName === 'function' && projects.size) {
      const names = new Map();
      let abort;
      try {
        await Promise.race([new Promise((_, reject) => {
          abort = () => reject(invalid());
          if (signal.aborted) abort();
          else signal.addEventListener('abort', abort, { once: true });
        }), (async () => {
          for (const [id, projectId] of projects) {
            if (signal.aborted) return;
            if (!names.has(projectId)) {
              let name;
              try { name = safeProjectName(await resolveProjectName(projectId, signal)); } catch { /* The label is optional. */ }
              names.set(projectId, name);
            }
            const projectName = names.get(projectId);
            if (projectName) rows.get(id).projectName = projectName;
          }
        })()]);
      } finally { signal.removeEventListener('abort', abort); }
    }
    return [...rows.values()];
  }
  return { listConversations, readTitle, async writeTitle(id, next, expected, signal) {
    if (next !== null && !text(next)) throw invalid();
    const fresh = await readTitle(id, signal);
    if (fresh.custom !== expected?.custom || fresh.display !== expected?.display) return false;
    // shortcut: AGY's title patch exposes no CAS. A rename between this Get and Update can race; replace with a documented CAS when available.
    const updated = await invoke('UpdateConversation', id, { annotations: { title: next ?? '' } }, signal);
    if (updated.custom !== (next || null)) throw invalid(); // Unknown write outcome: reconcile, don't blindly retry.
    return true;
  } };
}

function nextRows(rows, id, entry) {
  if (!validConversationId(id)) throw invalid();
  const next = new Map(rows);
  if (entry) next.set(id, entry); else next.delete(id);
  const serialized = JSON.stringify({ version: 1, rows: Array.from(next, ([id, row]) => ({ id, ...row })) });
  if (next.size > MAX_RECORDS || Buffer.byteLength(serialized) > MAX_RECORD_BYTES) throw invalid();
  return serialized;
}

export function createMemoryTitleJournal() {
  const rows = new Map();
  return { rows, async change(id, entry) {
    nextRows(rows, id, entry);
    if (entry) rows.set(id, entry); else rows.delete(id);
  } };
}

export async function openTitleJournal(directory, surface) {
  if (!isRelaySurface(surface) || typeof directory !== 'string' || !isAbsolute(directory) || /[\u0000-\u001f\u007f]/.test(directory)) throw invalid();
  const canonical = await realpath(directory), root = await lstat(directory);
  if (!root.isDirectory() || (process.platform !== 'win32' &&
      (root.uid !== process.getuid?.() || (root.mode & 0o022) !== 0 || (root.mode & 0o300) !== 0o300))) throw invalid();
  // Reject read-only mounts or denied directory access before returning a disk journal.
  try { await access(canonical, constants.W_OK | constants.X_OK); } catch { throw invalid(); }
  const base = join(canonical, `.dsh-bridge-title-sync-${surface}.json`);
  const rows = new Map();
  let file;
  try {
    if (process.platform === 'win32' && !(await lstat(base)).isFile()) throw invalid();
    file = await open(base, READ_FLAGS);
    const stat = await file.stat();
    if (!stat.isFile() || !ownerOnly(stat) || stat.nlink !== 1 || stat.size > MAX_RECORD_BYTES) throw invalid();
    const raw = Buffer.alloc(MAX_RECORD_BYTES + 1);
    const { bytesRead } = await file.read(raw, 0, raw.length, 0);
    if (bytesRead > MAX_RECORD_BYTES) throw invalid();
    const parsed = JSON.parse(raw.toString('utf8', 0, bytesRead));
    if (parsed?.version !== 1 || !Array.isArray(parsed.rows) || parsed.rows.length > MAX_RECORDS) throw invalid();
    for (const entry of parsed.rows) {
      const { id, original, applied, previous, phase } = entry ?? {};
      const isMarked = value => text(value) && prefixes.some(prefix => value.startsWith(prefix));
      if (!validConversationId(id) || rows.has(id) || !(original === null || text(original)) || !isMarked(applied) ||
          (previous !== undefined && !isMarked(previous)) || !['intent', 'owned', 'manual'].includes(phase)) throw invalid();
      rows.set(id, { original, applied, previous, phase });
    }
  } catch (error) { if (error.code !== 'ENOENT') throw invalid(); }
  finally { await file?.close(); }

  async function change(id, entry) {
    const serialized = nextRows(rows, id, entry);
    const temp = `${base}.${randomUUID()}.tmp`;
    const handle = await open(temp, 'wx', 0o600);
    try {
      try { await handle.writeFile(serialized, 'utf8'); await handle.sync(); }
      finally { await handle.close(); }
      await renamePrivate(temp, base);
    } finally { await unlink(temp).catch(() => {}); }
    if (entry) rows.set(id, entry); else rows.delete(id);
  }
  return { rows, change };
}

// Only a complete successful Host response may be treated as an empty active set.
function activeIds(snapshot) {
  if (!Array.isArray(snapshot?.conversations) || snapshot.conversations.length > MAX_RECORDS || snapshot.truncated === true) throw invalid();
  const active = new Map();
  for (const row of snapshot.conversations) {
    if (!validConversationId(row?.conversationId) || active.has(row.conversationId) || !Number.isSafeInteger(row.count) || row.count <= 0 ||
      typeof row.state !== 'string' || !row.state || !Array.isArray(row.sessions)) throw invalid();
    const prefix = prefixFor(row.state);
    if (!prefixes.includes(prefix)) throw invalid();
    active.set(row.conversationId, prefix);
  }
  return active;
}

// writeTitle must compare the last observed title before attempting any update.
export function createTitleSync({ snapshot, journal, readTitle, writeTitle }) {
  let running;
  async function one(id, prefix, signal) {
    let row = journal.rows.get(id);
    if (row?.phase === 'manual') {
      if (!prefix) await journal.change(id, null);
      return;
    }
    const current = await readTitle(id, signal);
    if (!current || !(current.custom === null || text(current.custom)) || !text(current.display)) return;
    signal.throwIfAborted();
    if (row) {
      const owned = current.custom === row.applied || (row.previous !== undefined && current.custom === row.previous);
      const priorPrefix = prefixes.find(mark => current.custom?.startsWith(mark));
      if (!owned) {
        const stripped = priorPrefix ? current.custom.slice(priorPrefix.length) : '';
        if (!stripped.trim() || !text(stripped) || prefixes.some(mark => stripped.startsWith(mark))) {
          if (prefix) await journal.change(id, { ...row, phase: 'manual', previous: undefined });
          else await journal.change(id, null);
          return;
        }
        row = { original: stripped, applied: current.custom, phase: 'owned', previous: undefined };
        await journal.change(id, row);
        signal.throwIfAborted();
      }
      if (!prefix) {
        if (await writeTitle(id, row.original, current, signal)) await journal.change(id, null);
        return;
      }
      if (priorPrefix === prefix) {
        if (row.phase !== 'owned' || row.previous !== undefined) await journal.change(id, { ...row, applied: current.custom, phase: 'owned', previous: undefined });
        return;
      }
      const applied = prefix + current.custom.slice(priorPrefix.length);
      if (!text(applied)) return;
      row = { ...row, applied, previous: current.custom, phase: 'intent' };
      await journal.change(id, row);
      signal.throwIfAborted();
      if (await writeTitle(id, applied, current, signal)) await journal.change(id, { ...row, previous: undefined, phase: 'owned' });
      return;
    }
    if (!prefix || journal.rows.size >= MAX_RECORDS || prefixes.some(mark => current.display.startsWith(mark) || current.custom?.startsWith(mark))) return;
    const applied = prefix + current.display;
    if (!text(applied)) return;
    row = { original: current.custom, applied, phase: 'intent' };
    await journal.change(id, row); // Recover a write whose reply was lost; never guess based on a prefix alone.
    signal.throwIfAborted();
    if (await writeTitle(id, applied, current, signal)) await journal.change(id, { ...row, phase: 'owned' });
  }
  function tick(signal) {
    if (signal.aborted) return Promise.resolve(false);
    if (running) return running;
    running = (async () => {
      const active = activeIds(await snapshot(signal));
      for (const id of new Set([...journal.rows.keys(), ...active.keys()])) {
        if (signal.aborted) break;
        try { await one(id, active.get(id), signal); }
        catch { /* Preserve the journal when title state or delivery is uncertain. */ }
      }
      return true;
    })().catch(() => false).finally(() => { running = undefined; });
    return running;
  }
  return { tick };
}
