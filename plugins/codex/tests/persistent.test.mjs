import { createLiveSession } from './session.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

const { Context } = await import('@deepseek-ai/cordis');
const { SessionStore } = await import('@deepseek-ai/dsh-session-store');
const { PersistedSessionDataService } = await import('@deepseek-ai/dsh-session-data-persisted');
const { SessionProjectionRegistry } = await import('@deepseek-ai/dsh-session-projection');
const { CommandRuntime } = await import('@deepseek-ai/dsh-commands');
const { ToolsService } = await import('@deepseek-ai/dsh-tools');
const { LlmRuntime } = await import('@deepseek-ai/dsh-llm');
const plugin = await import('../index.js');
const unixMs = Date.UTC(2026, 11, 13, 0, 1, 2, 345);

async function setup(t) {
  const ctx = new Context();
  ctx.provide('systemPrompt', { tools() {} });
  const runtime = await ctx.plugin(LlmRuntime);
  await ctx.plugin(SessionStore);
  await ctx.plugin(PersistedSessionDataService);
  await ctx.plugin(SessionProjectionRegistry);
  new CommandRuntime(ctx);
  new ToolsService(ctx);
  let source;
  ctx.tools.setRoot({
    include(src) { source = src; return () => { if (source === src) source = undefined; }; },
    get: (name, scope) => source?.get(name, scope),
    getAll: scope => source?.getAll(scope) ?? [],
  });
  const route = { provider: 'openai-codex', model: 'gpt-6.3-astra' };
  const agent = async id => ({ id, ctx, session: await createLiveSession(ctx, id), model: { current: () => route } });
  const root = await agent('root');
  const child = await agent('child');
  ctx.provide('agents', { get: id => [root, child].find(a => a.id === id), roots: () => [root] });
  const original = globalThis.fetch;
  const fork = await ctx.plugin(plugin);
  t.after(async () => {
    await fork.dispose();
    await runtime.dispose();
    assert.equal(globalThis.fetch, original);
    assert.equal(ctx.get('codexPersistent'), undefined);
  });
  const signal = new AbortController().signal;
  async function command(input, agent = root) {
    return (await ctx.commands.execute(agent, '/persistent ' + input, [], signal)).result;
  }
  async function tools(agent = root) {
    return new Map(ctx.tools.getAll(agent).map(tool => [tool.name, tool]));
  }
  return { ctx, root, child, route, command, tools, signal, fork };
}

test('persistent commands and service share the live projection and strict JSON contract', async t => {
  const { ctx, root, command } = await setup(t);
  assert.match((await command('')).text, /off/);
  for (const input of ['{"action":"on"}', 'status --json', '--json', '--json toggle']) {
    const { kind, text } = await command(input);
    assert.equal(kind, 'success');
    const state = ctx.codexPersistent.status(root.id);
    assert.equal(state.enabled, !input.includes('toggle'));
    assert.deepEqual(JSON.parse(text), { ok: true, state });
  }
  for (const input of ['{', '{}', '{"action":"on","id":"root"}', 'on off', 'bad']) {
    assert.equal((await command(input)).kind, 'error');
  }
  assert.equal(ctx.codexPersistent.status(root.id).enabled, false);
  await ctx.codexPersistent.setEnabled(root.id, true);
  assert.match((await command('status')).text, /on/);
  assert.match((await command('off')).text, /off/);
});

test('children and stale references cannot use a command, guarded tool or cached definition', async t => {
  const { ctx, root, child, command, tools, signal } = await setup(t);
  await command('on');
  const admitted = await tools();
  assert.equal(admitted.size, 3);
  for (const agent of [child, { ...root }]) {
    assert.equal((await tools(agent)).size, 0);
    for (const input of ['status', 'on', '{"action":"off"}']) assert.equal((await command(input, agent)).kind, 'error');
    for (const [name, tool] of admitted) {
      const exec = { name, agent, signal };
      assert.match(ctx.tools.checkGuards(exec)?.reason ?? '', /root session/);
      await assert.rejects(tool.execute({ action: 'off', seconds: 0 }, exec), /root session/);
    }
    assert.equal(ctx.tools.checkGuards({ name: 'unrelated', agent }), undefined);
  }
  assert.equal(ctx.codexPersistent.status(root.id).enabled, true);
});

test('a route change cannot enable via tools or reuse either clock', async t => {
  const { ctx, root, route, tools, signal, command } = await setup(t);
  const exec = { agent: root, signal };
  assert.deepEqual([...(await tools()).keys()], ['codex_persistent']);
  const control = (await tools()).get('codex_persistent');
  assert.equal((await control.execute({ action: 'on' }, exec)).enabled, true);
  await assert.rejects(control.execute({ action: 'toggle' }, exec));
  const clocks = await tools();
  route.model = 'other';
  assert.deepEqual([...(await tools()).keys()], ['codex_persistent']);
  assert.equal((await control.execute({ action: 'status' }, exec)).enabled, true);
  assert.equal((await control.execute({ action: 'off' }, exec)).enabled, false);
  await assert.rejects(control.execute({ action: 'on' }, exec), /route/);
  assert.equal((await command('on')).kind, 'success');
  for (const name of ['clock_curr_time', 'clock_sleep']) {
    assert.match(ctx.tools.checkGuards({ ...exec, name })?.reason ?? '', /route/);
    await assert.rejects(clocks.get(name).execute({ seconds: 0 }, exec), /route/);
  }
  route.model = 'gpt-6.3-astra';
  await command('off');
  await assert.rejects(clocks.get('clock_curr_time').execute({}, exec), /off/);
});

test('clocks report UTC and validate fractional seconds, range and reason', async t => {
  t.mock.method(Date, 'now', () => unixMs);
  const { command, root, tools, signal } = await setup(t);
  await command('on');
  const admitted = await tools();
  const clock = admitted.get('clock_curr_time');
  const exec = { agent: root, signal };
  assert.equal(clock.isConcurrencySafe(), true);
  assert.deepEqual(await clock.execute({}, exec), {
    unixMs, isoUtc: '2026-12-13T00:01:02.345Z', formattedUtc: '2026-12-13 00:01:02 UTC',
  });
  const sleep = admitted.get('clock_sleep');
  assert.equal(sleep.timeoutMs, undefined);
  for (const seconds of [0, 0.001]) {
    assert.deepEqual(await sleep.execute({ seconds, reason: 'wait' }, exec), { interrupted: false });
  }
  const cancelled = { agent: root, signal: AbortSignal.abort() };
  assert.deepEqual(await sleep.execute({ seconds: 86400 }, cancelled), { interrupted: true });
  for (const seconds of [-1, 86401, NaN, Infinity, '2', undefined]) await assert.rejects(sleep.execute({ seconds }, exec));
  await assert.rejects(sleep.execute({ seconds: 0, reason: false }, exec));
});

test('real sleep wakes on cancellation, existing steer or same-session next-step insertion only', async t => {
  const { command, child, root, tools, signal, fork } = await setup(t);
  await command('on');
  const sleep = (await tools()).get('clock_sleep');
  const wait = signal => sleep.execute({ seconds: 1 }, { agent: root, signal });
  const abort = new AbortController();
  const pending = wait(abort.signal);
  abort.abort();
  assert.deepEqual(await pending, { interrupted: true });
  assert.deepEqual(await wait(abort.signal), { interrupted: true });
  const insert = (agent, target) => agent.session.append('agent/inbox/spliced', { target, start: 0, inserted: [{ id: 'new' }] });
  const normal = sleep.execute({ seconds: 0.01 }, { agent: root, signal });
  insert(child, 'next-step');
  insert(root, 'next-turn');
  assert.deepEqual(await normal, { interrupted: false });
  const steered = wait(signal);
  insert(root, 'next-step');
  assert.deepEqual(await steered, { interrupted: true });
  root.inbox = { nextStep: [{}] };
  assert.deepEqual(await wait(signal), { interrupted: true });
  root.inbox.nextStep = [];
  const unloading = wait(signal);
  await fork.dispose();
  assert.deepEqual(await unloading, { interrupted: true });
});
