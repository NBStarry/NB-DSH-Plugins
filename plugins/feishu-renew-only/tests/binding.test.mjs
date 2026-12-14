import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { apply } from '../index.js';

const sessionId = 'session-20000000-0000-4000-8000-000000000001';
const scheduleId = 'schedule-10000000-0000-4000-8000-000000000001';
const missing = 'feishu-renew-only: no binding file; disabled';
const invalid = 'feishu-renew-only: invalid config; disabled';

function fixture(t, { dshInsideWorkspace = false } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'renew-binding-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const workspacePath = join(base, 'workspace'), home = join(base, 'cli-home');
  const dshHome = join(dshInsideWorkspace ? workspacePath : base, 'dsh-home');
  for (const dir of [workspacePath, home, dshHome]) mkdirSync(dir, { mode: 0o700 });
  const storages = join(dshHome, 'storages');
  mkdirSync(storages, { mode: 0o700 });
  const parent = join(storages, 'feishu-renew-only'), path = join(parent, 'binding.json');
  const config = { sessionId, scheduleId, workspacePath, home, cliPath: '/opt/homebrew/lib/node_modules/@larksuite/cli/bin/lark-cli', cliSha256: 'a'.repeat(64), tasklistGuid: '30000000-0000-4000-8000-000000000001', profile: 'synthetic-profile', rrule: 'DTSTART:20260101T000000Z\nRRULE:FREQ=HOURLY' };
  const parentCreate = () => mkdirSync(parent, { mode: 0o700 });
  const save = (where = path, contents = JSON.stringify(config)) => writeFileSync(where, contents, { flag: 'wx', mode: 0o600 });
  function mount(input, rest = {}) {
    const logs = [], hooks = [], disposers = [];
    const ctx = {
      logger: { warn: (...args) => logs.push(args), info() {} },
      on(event, fn, options) {
        if (event === 'schedule/changed') return () => {};
        assert.equal(event, 'agent/pre-step');
        assert.equal(options.prepend, true);
        hooks.push(fn);
        return () => {};
      },
      effect(fn) { disposers.push(fn()); },
      ...rest,
    };
    const previous = process.env.DSH_HOME;
    process.env.DSH_HOME = dshHome;
    try { apply(ctx, input); } finally {
      if (previous === undefined) delete process.env.DSH_HOME;
      else process.env.DSH_HOME = previous;
    }
    t.after(() => { for (const stop of disposers) stop(); });
    return { logs, hooks, disposers };
  }
  return { base, parent, path, config, parentCreate, save, mount };
}

function disabled({ logs, hooks, disposers }, warning = invalid) {
  assert.deepEqual(hooks, []);
  assert.deepEqual(disposers, []);
  assert.deepEqual(logs, [[warning]]);
}
function enabled({ logs, hooks, disposers }) {
  assert.deepEqual(logs, []);
  assert.equal(hooks.length, 1);
  assert.equal(disposers.length, 1);
  return hooks[0];
}

test('apply activates a real 0700 directory and single-link 0600 binding for omitted and empty config', t => {
  const f = fixture(t);
  f.parentCreate(); f.save();
  enabled(f.mount(undefined));
  enabled(f.mount({}));
});

test('apply reports a missing directory or file without registering a hook', t => {
  const f = fixture(t);
  disabled(f.mount(), missing);
  f.parentCreate();
  disabled(f.mount({}), missing);
});

for (const [label, mutate] of [
  ['0644 file', f => { f.save(); chmodSync(f.path, 0o644); }],
  ['0755 directory', f => { f.save(); chmodSync(f.parent, 0o755); }],
  ['file symlink', f => { const target = join(f.base, 'backup'); f.save(target); symlinkSync(target, f.path); }],
  ['hardlink', f => { const target = join(f.base, 'backup'); f.save(target); linkSync(target, f.path); }],
  ['FIFO', f => {
    const result = spawnSync('/usr/bin/mkfifo', ['-m', '600', f.path], { env: { PATH: '/usr/bin:/bin' }, timeout: 2000 });
    assert.equal(result.status, 0, String(result.stderr));
  }],
  ['valid JSON over 16384 bytes', f => f.save(f.path, JSON.stringify(f.config) + ' '.repeat(16384))],
]) test(`apply rejects ${label} even with otherwise valid binding data`, t => {
  const f = fixture(t);
  f.parentCreate(); mutate(f);
  disabled(f.mount());
});

test('apply rejects a symlink at the private directory even with a valid target', t => {
  const f = fixture(t), target = join(f.base, 'outside');
  mkdirSync(target, { mode: 0o700 });
  f.save(join(target, 'binding.json'));
  symlinkSync(target, f.parent, 'dir');
  disabled(f.mount());
});

test('apply rejects a private binding stored inside the canonical bound workspace', t => {
  const f = fixture(t, { dshInsideWorkspace: true });
  f.parentCreate(); f.save();
  disabled(f.mount());
});

test('apply does not fall back to a valid binding for invalid explicitly supplied values', t => {
  const f = fixture(t);
  f.parentCreate(); f.save();
  enabled(f.mount({}));
  for (const value of [null, [], false, '', { sessionId }, { ...f.config, unknown: true }, { ...f.config, profile: '--option' }]) disabled(f.mount(value));
});

test('explicit config takes precedence over a valid binding with another schedule', async t => {
  const f = fixture(t);
  f.parentCreate(); f.save();
  const explicitId = 'schedule-10000000-0000-4000-8000-000000000002';
  const agent = { id: sessionId, session: { id: sessionId, header: { id: sessionId, cwd: f.config.workspacePath, isSeeded: false } } };
  const ctrl = new AbortController(), seen = [];
  const occurrence = Date.UTC(2026, 0, 1, 8);
  t.mock.method(Date, 'now', () => occurrence + 60_000);
  // Always abort at lookup and provide no receipt, so this test cannot start the real CLI.
  const run = enabled(f.mount({ ...f.config, scheduleId: explicitId }, {
    agents: new Map([[sessionId, agent]]), workspaceRegistry: { archivedSessionIds: [] },
    workingDirectory: { get: () => f.config.workspacePath },
    schedule: { async view({ id }) { seen.push(id); ctrl.abort(); return undefined; } },
  }));
  const at = new Date(occurrence).toISOString();
  const frame = id => `[SCHEDULE REMINDER BATCH]\nThis is a scheduled message from the user\nreminders_json: ${JSON.stringify([{ schedule_id: id, occurrence_at: at, reminder_prompt: 'synthetic' }])}`;
  const batch = [scheduleId, explicitId].map(id => ({ id, role: 'user', source: { kind: 'schedule' }, content: [{ type: 'text', text: frame(id) }] }));
  const decision = { kind: 'enter', messages: batch };
  assert.equal(await run({agent, messages:batch, signal:ctrl.signal}, async () => decision), decision);
  assert.deepEqual(seen, [explicitId]);
});
