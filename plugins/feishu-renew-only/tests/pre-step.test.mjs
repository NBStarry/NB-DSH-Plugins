import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { apply, createHandler, runPinned } from '../index.js';

const now = Date.UTC(2026, 0, 1, 8, 5);
const iso = offset => new Date(now + offset).toISOString();
const rrule='DTSTART:20260101T000000Z\nRRULE:FREQ=HOURLY';
const scheduleId = 'schedule-10000000-0000-4000-8000-000000000001';
const sessionId = 'session-20000000-0000-4000-8000-000000000001';
function fixtureMessage({ id = 'claim', kind = 'schedule', scheduledId = scheduleId, at = iso(-300_000) } = {}) {
  const batch = [{ schedule_id: scheduledId, occurrence_at: at, reminder_prompt: 'Synthetic reminder; never a command input' }];
  return { id, role: 'user', source: { kind }, content: [{ type: 'text', text: `[SCHEDULE REMINDER BATCH]\nThis is a scheduled message from the user\nreminders_json: ${JSON.stringify(batch)}` }] };
}

async function fixture(t, runner = () => 'SYNTHETIC_STDOUT_MUST_NOT_ENTER_DECISION') {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'renew-hook-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const workspacePath = join(dir, 'workspace'), home = join(dir, 'host-home');
  await mkdir(workspacePath); await mkdir(home);
  const config = Object.freeze({ sessionId, scheduleId, workspacePath, home, cliPath: '/opt/homebrew/lib/node_modules/@larksuite/cli/bin/lark-cli', cliSha256: 'a'.repeat(64), tasklistGuid: '30000000-0000-4000-8000-000000000001', profile: 'synthetic-profile', rrule });
  const header = { id: sessionId, cwd: workspacePath, isSeeded: false };
  const agent = { id: sessionId, session: { id: sessionId, header } };
  const agents = new Map([[sessionId, agent]]);
  const workspaceRegistry = { archivedSessionIds: [] };
  const calls = [], logs = [], listeners = new Set();
  let current=now, row, onView;
  const receipt = (m, at=iso(-300_000)) => ({id:scheduleId, kind:"rrule", rrule, status:"active", scheduledAt:new Date(Date.parse(at)+3_600_000).toISOString(), target:{kind:"session",sessionId},lastDelivery:{messageId:m.id,targetSessionId:sessionId,scheduledAt:at}});
  const schedule = {view: async ({id})=>{assert.equal(id,scheduleId);const snapshot=row;onView?.();return snapshot;}};
  const changed=()=>{for(const f of [...listeners])f();};
  const workingDirectory = { get: () => workspacePath };
  const ctx = { agents, workspaceRegistry, workingDirectory, schedule, on(event,fn) {assert.equal(event,"schedule/changed");listeners.add(fn);return ()=>listeners.delete(fn);}, get: key => ({ agents, workspaceRegistry, workingDirectory, schedule })[key], logger: Object.fromEntries(['info','debug','warn','error'].map(level => [level, (...args) => logs.push(args)])) };
  const handler = createHandler(ctx, config, { now: () => current, run: async (...args) => { calls.push(args); return runner(...args); } });
  async function step(claimed, selected = claimed, { afterNext, signal = new AbortController().signal, reject = false } = {}) {
    const before = calls.length;
    const decision = reject ? { kind: 'reject' } : { kind: 'enter', messages: selected };
    const result = await handler({ agent, messages: claimed, turn: 1, step: 1, signal }, async () => {
      assert.equal(calls.length, before, 'runner must not execute before next()');
      afterNext?.();
      return decision;
    });
    assert.equal(result, decision, 'hook must preserve the exact downstream decision');
    assert.doesNotMatch(JSON.stringify([result, logs]), /SYNTHETIC_STDOUT_MUST_NOT_ENTER_DECISION/);
    return result;
  }
  return { invoke: step, config, calls, logs, agent, agents, workspaceRegistry, workingDirectory, listeners, changed, receipt, commit:value=>{row=value;}, advance:ms=>{current+=ms;}, onView:fn=>{onView=fn;} };
}

test('native schedule claim runs fixed config after the final selection; occurrence replay does not run twice', async t => {
  const f = await fixture(t), message = fixtureMessage();
  f.commit(f.receipt(message));
  await f.invoke([message]);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.calls[0][0], f.config);
  assert.ok(Object.isFrozen(f.calls[0][0]));
  assert.ok(f.calls[0][1] instanceof AbortSignal);
  const replay=fixtureMessage({ id:'another-id-same-occurrence' });f.commit(f.receipt(replay));
  await f.invoke([replay]);assert.equal(f.calls.length,1);
  f.advance(3_600_000);const next=fixtureMessage({id:'next-hour',at:iso(3_300_000)});f.commit(f.receipt(next,iso(3_300_000)));
  await f.invoke([next]);
  assert.equal(f.calls.length, 2);
});

test('same text from fake sources, copied or injected native objects, wrong schedule and stale occurrences do not dispatch', async t => {
  const f = await fixture(t), m = fixtureMessage();
  for (const kind of ['user', 'agent-message', 'runtime-context', 'plugin:synthetic']) await f.invoke([fixtureMessage({ kind })]);
  await f.invoke([m], [structuredClone(m)]);
  await f.invoke([], [m]);
  await f.invoke([m], []);
  await f.invoke([m], [m], { reject: true });
  f.commit(f.receipt(m));
  await f.invoke([fixtureMessage({ scheduledId: scheduleId + '-incorrect' })]);
  await f.invoke([fixtureMessage({ at: iso(-16 * 60_000) })]);
  await f.invoke([fixtureMessage({ at: iso(5000) })]);
  assert.equal(f.calls.length, 0);
});

test('receipt listener handles a commit during the first stale read without losing the change', async t => {
  const f = await fixture(t), m = fixtureMessage();
  let reads = 0;
  f.onView(() => {
    assert.equal(f.listeners.size, 1);
    if (++reads === 1) { f.commit(f.receipt(m)); f.changed(); }
  });
  await f.invoke([m]);
  assert.equal(reads, 2);
  assert.equal(f.calls.length, 1);
  assert.equal(f.listeners.size, 0);
});

test('wrong receipt message, target, occurrence, cadence and pause do not authorize', async t => {
  const f = await fixture(t), m = fixtureMessage();
  for (const mutate of [r => r.lastDelivery.messageId = 'unrelated', r => r.lastDelivery.targetSessionId = 'unrelated', r => r.lastDelivery.scheduledAt = iso(-360_000), r => r.rrule += ';INTERVAL=2', r => r.scheduledAt = iso(3_240_000), r => r.status = 'paused']) {
    const r = f.receipt(m); mutate(r); f.commit(r);
    const abort = new AbortController();
    f.onView(() => setImmediate(() => abort.abort()));
    await f.invoke([m], [m], { signal: abort.signal });
    assert.equal(f.listeners.size, 0);
  }
  assert.equal(f.calls.length, 0);
});

test('failed gates and runner emit only bounded diagnostic strings', async t => {
  const warnings = [];
  apply({ logger: { warn: (...args) => warnings.push(args) }, on() { assert.fail('invalid config registered a hook'); } }, { profile: 'private-fixture' });
  assert.deepEqual(warnings, [['feishu-renew-only: invalid config; disabled']]);
  const f = await fixture(t, async (_config, _signal, _eligible, report) => { report('exit_5'); report('private-fixture\nstdout'); return false; });
  const message = fixtureMessage();
  const abort = new AbortController();
  f.onView(() => setImmediate(() => abort.abort()));
  await f.invoke([message], [message], { signal: abort.signal });
  assert.deepEqual(f.logs, [['feishu-renew-only: skipped (receipt unverified)']]);
  assert.equal(f.calls.length, 0);
  f.onView(undefined); f.commit(f.receipt(message));
  await f.invoke([message]);
  assert.deepEqual(f.logs.at(-1), ['feishu-renew-only: preflight failed (exit_5)']);
  const reasons = [];
  assert.equal(await runPinned(f.config, abort.signal, undefined, code => reasons.push(code)), false);
  assert.deepEqual(reasons, ['aborted']);
});

test('mismatched cwd, child, archived, replaced agent or aborted step never starts the runner', async t => {
  const f = await fixture(t), m = fixtureMessage(), { header } = f.agent.session;
  const originalCwd = header.cwd;
  header.cwd = '/different'; await f.invoke([m]); header.cwd = originalCwd;
  f.workingDirectory.get = () => '/different'; await f.invoke([m]); f.workingDirectory.get = () => originalCwd;
  header.parentSession = 'other'; header.origin = 'subagent'; header.delegationDepth = 1;
  await f.invoke([m]); delete header.parentSession; delete header.origin; delete header.delegationDepth;
  f.workspaceRegistry.archivedSessionIds.push(sessionId); await f.invoke([m]); f.workspaceRegistry.archivedSessionIds.pop();
  await f.invoke([m], [m], { afterNext: () => f.agents.set(sessionId, { ...f.agent }) });
  f.agents.set(sessionId, f.agent);
  const abort = new AbortController(); await f.invoke([m], [m], { signal: abort.signal, afterNext: () => abort.abort() });
  assert.equal(f.calls.length, 0);
});
