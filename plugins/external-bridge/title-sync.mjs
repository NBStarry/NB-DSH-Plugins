import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, realpath, rename, unlink } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { isRelaySurface, validConversationId } from './push-transport.js';

export const WAIT_PREFIX = '⏳[DSH] ';
export const INPUT_PREFIX = '⚠️[DSH] ';
const prefixes = [WAIT_PREFIX, INPUT_PREFIX];
const prefixFor = state => ['waiting_approval', 'waiting_question'].includes(state) ? INPUT_PREFIX :
  ['queued', 'running', 'delivering'].includes(state) ? WAIT_PREFIX : undefined;
const MAX_RECORDS = 128, MAX_TITLE = 1024, MAX_RECORD_BYTES = 1024 * 1024;
const text = value => typeof value === 'string' && value.length <= MAX_TITLE && !value.includes('\0');
const invalid = () => new Error('Title sync state unavailable.');
const ownerOnly = stat => stat.uid === process.getuid?.() && (stat.mode & 0o077) === 0;

export async function openTitleJournal(directory, surface) {
  if (!isRelaySurface(surface) || typeof directory !== 'string' || !isAbsolute(directory) || /[\u0000-\u001f\u007f]/.test(directory)) throw invalid();
  const canonical = await realpath(directory), root = await lstat(directory);
  if (!root.isDirectory() || root.uid !== process.getuid?.() || (root.mode & 0o022) !== 0) throw invalid();
  const base = join(canonical, `.dsh-bridge-title-sync-${surface}.json`);
  const rows = new Map();
  let file;
  try {
    file = await open(base, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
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
    const next = new Map(rows);
    if (entry) next.set(id, entry); else next.delete(id);
    const serialized = JSON.stringify({ version: 1, rows: Array.from(next, ([id, row]) => ({ id, ...row })) });
    if (next.size > MAX_RECORDS || Buffer.byteLength(serialized) > MAX_RECORD_BYTES) throw invalid();
    const temp = `${base}.${randomUUID()}.tmp`;
    const handle = await open(temp, 'wx', 0o600);
    try {
      try { await handle.writeFile(serialized, 'utf8'); await handle.sync(); }
      finally { await handle.close(); }
      await rename(temp, base);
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

// Prototype only: writeTitle must atomically compare the prior title and apply the update.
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
      if (!owned) {
        if (prefix) await journal.change(id, { ...row, phase: 'manual', previous: undefined });
        else await journal.change(id, null);
        return;
      }
      if (!prefix) {
        if (await writeTitle(id, row.original, current, signal)) await journal.change(id, null);
        return;
      }
      const priorPrefix = prefixes.find(mark => current.custom.startsWith(mark));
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
