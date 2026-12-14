import { createLiveSession, forkLiveSession } from './test-runtime.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

const { Context } = await import('@deepseek-ai/cordis');
const { default: SessionStore, appendPluginRecord, pluginRecordOf } = await import('@deepseek-ai/dsh-session-store');
const { PersistedSessionDataService } = await import('@deepseek-ai/dsh-session-data-persisted');
const { default: SessionProjectionRegistry } = await import('@deepseek-ai/dsh-session-projection');
const { createUserMessage } = await import('@deepseek-ai/dsh-llm');
const { createState, isEligibleRootAgent } = await import('./state.js');

const type = 'plugin:codex-persistent/state';
const empty = {
  enabled: false, eligible: true, isSubagent: false, updatedAt: 0,
  turnStartedAt: null, deadlineAt: null, lastReminderAt: null,
};
const times = { turnStartedAt: 100, deadlineAt: 86_400_100, lastReminderAt: 100 };

async function fixture(t) {
  const host = new Context();
  t.after(() => host.fiber.dispose());
  await host.plugin(SessionStore);
  await host.plugin(PersistedSessionDataService);
  await host.plugin(SessionProjectionRegistry);
  const live = new Map();
  const ctx = {
    agents: { get: id => live.get(id), roots: () => [...live.values()].filter(a => !a.parent) },
    get: name => name === 'agentTeams' ? { tryMembership: agent => agent.membership } : undefined,
    sessionProjections: host.sessionProjections,
  };
  function load(session) {
    const agent = { id: session.id, session };
    live.set(agent.id, agent);
    return agent;
  }
  let now = 100;
  const state = await createState(ctx, () => now++);
  const agent = load(await createLiveSession(host));
  return { host, ctx, state, load, live, agent, projections: ctx.sessionProjections };
}

test('live updates, state snapshot and full log replay agree without duplicate writes', async t => {
  const { host, state, projections, agent: { session, id }, load } = await fixture(t);
  const changes = [];
  projections.onChanged((_, key, view) => changes.push([key, view]));
  assert.deepEqual(state.status(id), empty);
  assert.deepEqual(await state.setEnabled(id, false), empty);
  const on = await state.setEnabled(id, true);
  assert.deepEqual(on, { ...empty, enabled: true, updatedAt: 100 });
  const checkpoint = session.readonlyView().getStates(['codexPersistent']);
  assert.equal(checkpoint.meta.codexPersistent.stateVersion, 1);
  const started = await state.updateTiming(id, times);
  assert.deepEqual(await state.setEnabled(id, true), started);
  assert.deepEqual(await state.updateTiming(id, times), started);
  const current = await state.updateTiming(id, { lastReminderAt: 200 });
  assert.deepEqual(current, { ...on, ...times, updatedAt: 102, lastReminderAt: 200 });
  assert.deepEqual(changes, [on, started, current].map(view => ['codexPersistent', view]));
  const seed = session.snapshotEvents();
  assert.deepEqual(seed.map(event => pluginRecordOf(event).type), [type, type, type]);
  assert.deepEqual(projections.getProjections(session).values.codexPersistent, current);
  const replay = load(await createLiveSession(host, undefined, { seed }));
  assert.deepEqual(state.status(replay.id), current);
  current.enabled = false;
  assert.equal(state.status(id).enabled, true);
});

test('off clears clocks and a late timing update cannot re-enable a closed switch', async t => {
  const { state, agent: { id, session } } = await fixture(t);
  await state.setEnabled(id, true);
  await state.updateTiming(id, times);
  const off = await state.setEnabled(id, false);
  assert.deepEqual(off, { ...empty, updatedAt: 102 });
  assert.deepEqual(await state.updateTiming(id, times), off);
  assert.deepEqual(await state.setEnabled(id, false), off);
  assert.equal(session.seq, 3);
});

test('steering keeps the current clock; the next turn resets only timing, including on replay', async t => {
  const { host, state, agent: { session, id }, load } = await fixture(t);
  await state.setEnabled(id, true);
  session.append('turn/start', { turn: 1 });
  const current = await state.updateTiming(id, times);
  session.append('user/message', createUserMessage({
    source: { kind: 'user' }, content: [{ type: 'text', text: 'steer' }],
  }), { surfaceOp: 'append' });
  assert.deepEqual(state.status(id), current);
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } });
  session.append('turn/start', { turn: 2 });
  const reset = state.status(id);
  assert.deepEqual(reset, { ...empty, enabled: true, updatedAt: current.updatedAt });
  const replay = load(await createLiveSession(host, undefined, { seed: session.snapshotEvents() }));
  assert.deepEqual(state.status(replay.id), reset);
  assert.equal(session.seq, 6);
});

test('fork ignores the inherited prefix but accepts its own records; delegated sessions stay locked', async t => {
  const { host, state, projections, agent: { id, session }, load } = await fixture(t);
  await state.setEnabled(id, true);
  const current = await state.updateTiming(id, times);
  const fork = load(await forkLiveSession(host, session));
  assert.equal(fork.session.inheritedEventCount, 2);
  assert.deepEqual(state.status(fork.id), empty);
  assert.equal((await state.setEnabled(fork.id, true)).enabled, true);
  assert.deepEqual(state.status(id), current);
  const seed = session.snapshotEvents();
  for (const meta of [{ delegationDepth: 1 }, { origin: 'subagent' }]) {
    const child = load(await createLiveSession(host, undefined, { seed, meta }));
    const denied = { ...empty, eligible: false, isSubagent: true };
    assert.deepEqual(projections.getProjections(child.session).values.codexPersistent, denied);
    appendPluginRecord(child.session, type, pluginRecordOf(seed[1]).data);
    assert.deepEqual(projections.getProjections(child.session).values.codexPersistent, denied);
    const count = child.session.seq;
    assert.deepEqual(await state.setEnabled(child.id, true), denied);
    assert.deepEqual(await state.updateTiming(child.id, times), denied);
    assert.equal(child.session.seq, count);
  }
});

test('runtime rejects stale identities, non-roots, runtime depth, teammates and unloaded agents', async t => {
  const { state, ctx, live, agent } = await fixture(t);
  const { id, session } = agent;
  await state.setEnabled(id, true);
  assert.equal(isEligibleRootAgent(ctx, { ...agent }), false);
  for (const patch of [{ parent: true }, { options: { subagentDepth: 1 } }, { membership: { role: 'teammate' } }]) {
    live.set(id, { ...agent, ...patch });
    assert.equal(state.status(id).enabled, false);
    assert.equal((await state.setEnabled(id, false)).eligible, false);
    assert.equal((await state.updateTiming(id, times)).isSubagent, true);
  }
  live.delete(id);
  assert.equal((await state.setEnabled(id, true)).eligible, false);
  assert.equal(session.seq, 1);

  // v0.3.0 AgentRegistry has get()/list() without roots(): root works while subagents.rootOf child is rejected.
  const v030Root = { id: 'v030-root', session: { header: { id: 'v030-root' } } };
  const v030Child = { id: 'v030-child', session: { header: { id: 'v030-child' } } };
  const v030Map = new Map([[v030Root.id, v030Root], [v030Child.id, v030Child]]);
  const v030Ctx = {
    agents: { get: k => v030Map.get(k), list: () => [...v030Map.values()] },
    get: name => name === 'subagents' ? { rootOf: a => a === v030Child ? v030Root : a } : undefined,
  };
  assert.equal(isEligibleRootAgent(v030Ctx, v030Root), true);
  assert.equal(isEligibleRootAgent(v030Ctx, v030Child), false);
  const throwingCtx = {
    agents: { get: k => v030Map.get(k), list: () => [...v030Map.values()] },
    get: name => name === 'subagents' ? { rootOf() { throw new Error('UNAUTHORIZED'); } } : undefined,
  };
  assert.equal(isEligibleRootAgent(throwingCtx, v030Root), false);
});

test('malformed or unrelated records do not grant access or poison the next fold', async t => {
  const { state, agent: { session, id } } = await fixture(t);
  appendPluginRecord(session, type, { ...empty, enabled: 'true' });
  appendPluginRecord(session, type, { ...empty, enabled: true, deadlineAt: 9e15 });
  appendPluginRecord(session, 'plugin:other/state', { ...empty, enabled: true });
  assert.deepEqual(state.status(id), empty);
  assert.equal((await state.setEnabled(id, true)).enabled, true);
  await assert.rejects(state.updateTiming(id, { deadlineAt: Infinity }));
  assert.equal(session.seq, 4);
});
