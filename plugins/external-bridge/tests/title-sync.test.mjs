import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createTitleSync, openTitleJournal, WAIT_PREFIX, INPUT_PREFIX } from '../title-sync.mjs';


const id = 'synthetic-123';
const active = (state = 'running') => ({ conversations: [{ conversationId: id, state, count: 1, sessions: [] }] });
const empty = { conversations: [] };
async function fixture(t, seed = null) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-title-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const model = { current: seed, snapshot: active(), attempts: [], read() { return { custom: this.current, display: this.current ?? 'Automatic' }; } };
  async function open(surface = 'app', override) {
    const journal = await openTitleJournal(dir, surface);
    const sync = createTitleSync({ journal,
      snapshot() { if (model.snapshot instanceof Error) throw model.snapshot; return model.snapshot; },
      readTitle(target) { assert.equal(target, id); return model.read(); },
      writeTitle(target, value, expected) {
        assert.equal(target, id); model.attempts.push(value);
        if (override) return override(value, expected);
        if (model.current !== expected.custom) return false;
        model.current = value; return true;
      },
    });
    return { journal, tick: () => sync.tick(new AbortController().signal) };
  }
  return { dir, model, open };
}

test('applies exact marks idempotently, switches on approval, then restores unset title', async t => {
  const { model, open } = await fixture(t);
  const sync = await open();
  await sync.tick(); await sync.tick(); assert.equal(model.current, WAIT_PREFIX + 'Automatic');
  model.snapshot = active('waiting_approval'); await sync.tick();
  assert.equal(model.current, INPUT_PREFIX + 'Automatic');
  model.snapshot = empty; await sync.tick(); await sync.tick();
  assert.equal(model.current, null);
  assert.deepEqual(model.attempts, [WAIT_PREFIX + 'Automatic', INPUT_PREFIX + 'Automatic', null]);
});

test('startup waits for authoritative snapshot; neither old Host nor a timeout clears titles', async t => {
  const { dir, model, open } = await fixture(t, 'Original');
  await (await open('ide')).tick();
  const privateFile = join(dir, '.dsh-bridge-title-sync-ide.json');
  assert.equal((await stat(privateFile)).mode & 0o777, 0o600);
  const restored = await open('ide'), other = await open('app');
  for (const uncertain of [new Error('METHOD_NOT_FOUND'), new Error('timeout'), { conversations: [], truncated: true }, active('wrong')]) {
    model.snapshot = uncertain;
    assert.equal(await restored.tick(), false); assert.equal(model.current, WAIT_PREFIX + 'Original');
  }
  model.snapshot = empty;
  await other.tick(); assert.equal(model.current, WAIT_PREFIX + 'Original');
  await restored.tick(); assert.equal(model.current, 'Original');
});

test('manual custom title remains untouched while pending and releases after terminal snapshot', async t => {
  const { model, open } = await fixture(t, 'Before');
  await (await open()).tick();
  model.current = 'Manual';
  const afterRestart = await open();
  model.snapshot = active('waiting_question'); await afterRestart.tick();
  assert.equal(afterRestart.journal.rows.get(id).phase, 'manual');
  model.snapshot = active('delivering'); await (await open()).tick();
  assert.equal(model.current, 'Manual'); assert.equal(model.attempts.length, 1);
  model.snapshot = empty; await afterRestart.tick();
  model.snapshot = active(); await afterRestart.tick();
  assert.equal(model.current, WAIT_PREFIX + 'Manual');
});

test('recovers accepted updates whose acknowledgement was lost without writing twice', async t => {
  const { model, open } = await fixture(t, 'Before');
  const uncertain = await open('cli', (value, expected) => {
    assert.equal(model.current, expected.custom);
    model.current = value; throw new Error('synthetic lost reply');
  });
  await uncertain.tick(); assert.equal(uncertain.journal.rows.get(id).phase, 'intent');
  const clean = await open('cli'); await clean.tick();
  assert.equal(clean.journal.rows.get(id).phase, 'owned');
  assert.equal(model.attempts.length, 1);
  model.snapshot = empty; await clean.tick();
  assert.deepEqual(model.attempts, [WAIT_PREFIX + 'Before', 'Before']);
});

test('journal refuses a symlink rather than rewriting its destination', async t => {
  const { dir, open } = await fixture(t);
  await symlink('/synthetic-do-not-touch', join(dir, '.dsh-bridge-title-sync-app.json'));
  await assert.rejects(open(), /Title sync state unavailable/);
});

test('edit between observation and atomic update does not get overwritten or reacquired', async t => {
  const { model, open } = await fixture(t, 'Before');
  const sync = await open('app', (value, expected) => {
    assert.equal(expected.custom, 'Before');
    model.current = 'Manual after read';
    return false; // A compare-and-set adapter refuses the stale observation.
  });
  await sync.tick(); await sync.tick();
  assert.equal(model.current, 'Manual after read');
  assert.equal(sync.journal.rows.get(id).phase, 'manual');
  assert.equal(model.attempts.length, 1);
});
