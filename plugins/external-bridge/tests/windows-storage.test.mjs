import assert from 'node:assert/strict';
import fs, { chmodSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import timers from 'node:timers/promises';

// The test runner isolates this module. Keep native paths but simulate Windows metadata.
const temp = tmpdir(), platform = Object.getOwnPropertyDescriptor(process, 'platform'), uid = process.getuid;
Object.defineProperty(process, 'platform', { value: 'win32' });
if (uid) process.getuid = undefined;
after(() => {
  Object.defineProperty(process, 'platform', platform);
  if (uid) process.getuid = uid;
});
const { createBridgeStore, ensurePrivateDir, writeAtomicPrivate } = await import('../store.js');
const { createPushQueue } = await import('../push-queue.js');
const { openTitleJournal, WAIT_PREFIX } = await import('../title-sync.mjs');

const state = 'state.json', cursors = 'push-cursors.json', journal = '.dsh-bridge-title-sync-app.json';
function fixture(t) {
  const root = mkdtempSync(join(temp, 'bridge-win-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const directory = join(root, 'storage');
  mkdirSync(directory);
  return directory;
}

test('Windows accepts synthetic modes without getuid or chmod, persists state, cursors and title rows', async t => {
  const directory = fixture(t);
  chmodSync(directory, 0o777);
  const mode = lstatSync(directory).mode;
  const store = createBridgeStore({ directory });
  assert.equal(store.getPushConfig().agentapiPath, '~/.gemini/antigravity/bin/agentapi.bat');
  await store.setEnabled(true);
  const queue = createPushQueue({ directory });
  assert.equal(queue.baseline('synthetic', 42), true);
  await queue.close();
  const titles = await openTitleJournal(directory, 'app');
  await titles.change('demo', { original: null, applied: WAIT_PREFIX + 'Demo', phase: 'owned' });
  assert.equal(lstatSync(directory).mode, mode);
  for (const name of [state, cursors, journal]) chmodSync(join(directory, name), 0o666);
  assert.equal(createBridgeStore({ directory }).isEnabled(), true);
  const restored = createPushQueue({ directory });
  assert.equal(restored.hasFloor('synthetic'), true);
  await restored.close();
  assert.equal((await openTitleJournal(directory, 'app')).rows.has('demo'), true);
  linkSync(join(directory, journal), join(directory, 'alias'));
  await assert.rejects(openTitleJournal(directory, 'app'), /Title sync state unavailable/);
});

async function failsClosed(directory) {
  assert.equal(createBridgeStore({ directory }).isEnabled(), false);
  const queue = createPushQueue({ directory });
  assert.equal(queue.status().lastErrorCode, 'CURSOR_UNAVAILABLE');
  await queue.close();
  await assert.rejects(openTitleJournal(directory, 'app'), /Title sync state unavailable/);
}

test('Windows rejects redirected directories, including for writes', async t => {
  const directory = fixture(t);
  writeFileSync(join(directory, state), '{"enabled":true}');
  const alias = join(directory, '..', 'alias');
  symlinkSync(directory, alias, 'junction');
  await failsClosed(alias);
  await assert.rejects(ensurePrivateDir(alias));
});

test('Windows rejects dangling file links instead of initializing empty cursors or journal', async t => {
  const directory = fixture(t);
  for (const name of [state, cursors, journal]) symlinkSync(join(directory, 'missing'), join(directory, name), 'junction');
  // The host may have O_NOFOLLOW. Require rejection before open even there.
  const sync = t.mock.method(fs, 'openSync'), asyncOpen = t.mock.method(fs.promises, 'open');
  syncBuiltinESMExports();
  try {
    await failsClosed(directory);
    assert.equal(sync.mock.callCount(), 0);
    assert.equal(asyncOpen.mock.callCount(), 0);
  } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
});

test('Windows enforces size limits even on valid JSON', async t => {
  const directory = fixture(t);
  writeFileSync(join(directory, state), '{"enabled":true}'.padEnd(512 * 1024 + 1));
  writeFileSync(join(directory, cursors), '{"version":1,"turns":[],"pending":[]}'.padEnd(4 * 1024 * 1024 + 1));
  writeFileSync(join(directory, journal), '{"version":1,"rows":[]}'.padEnd(1024 * 1024 + 1));
  await failsClosed(directory);
});

test('Windows replaces unsafe token targets and removes temporary files after a failed rename', async t => {
  const directory = fixture(t), store = createBridgeStore({ directory });
  await store.setEnabled(true);
  await store.setEnabled(false);
  const alias = join(directory, 'alias');
  renameSync(store.tokenPath, alias);
  linkSync(alias, store.tokenPath);
  await store.setEnabled(true);
  assert.equal(lstatSync(store.tokenPath).nlink, 1);
  const target = join(directory, 'occupied');
  mkdirSync(target);
  const before = readdirSync(directory);
  await assert.rejects(writeAtomicPrivate(target, 'test'));
  assert.deepEqual(readdirSync(directory), before);
});

test('Windows retries only transient rename failures and never commits a failed replacement', async t => {
  const directory = fixture(t), path = join(directory, state);
  const titles = await openTitleJournal(directory, 'app');
  const rename = fs.promises.rename, delays = [];
  let failures = ['EPERM', 'EBUSY'];
  t.mock.method(timers, 'setTimeout', async ms => { delays.push(ms); });
  const replace = t.mock.method(fs.promises, 'rename', async (from, to) => {
    const code = failures.shift();
    if (code) throw Object.assign(new Error(code), { code });
    return rename(from, to);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  writeFileSync(path, 'old');
  await writeAtomicPrivate(path, 'new');
  assert.equal(fs.readFileSync(path, 'utf8'), 'new');
  assert.deepEqual(delays.splice(0), [20, 40]);
  failures = ['EBUSY'];
  await titles.change('demo', { original: null, applied: WAIT_PREFIX + 'Demo', phase: 'owned' });
  assert.deepEqual(delays.splice(0), [20]);
  failures = Array(5).fill('EPERM');
  await assert.rejects(titles.change('demo', null), { code: 'EPERM' });
  assert.deepEqual(delays.splice(0), [20, 40, 60, 80]);
  assert.ok(titles.rows.has('demo') && (await openTitleJournal(directory, 'app')).rows.has('demo'));
  failures = ['EACCES'];
  await assert.rejects(writeAtomicPrivate(path, 'lost'), { code: 'EACCES' });
  assert.equal(replace.mock.callCount(), 3 + 2 + 5 + 1);
  assert.deepEqual(delays, []);
  assert.equal(fs.readFileSync(path, 'utf8'), 'new');
  assert.deepEqual(readdirSync(directory).sort(), [journal, state]);
});
