import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Context } from '@deepseek-ai/cordis';
import Sessions, { appendPluginRecord, pluginRecordOf } from '@deepseek-ai/dsh-session-store';
import SessionData from '@deepseek-ai/dsh-session-data-persisted';
import Projections from '@deepseek-ai/dsh-session-projection';
import { createLiveSession, forkLiveSession } from './session.mjs';
import { registerFast } from '../fast.js';
import { Config } from '../index.js';

const record = 'plugin:codex-fast/state';
async function setup(t) {
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  await ctx.plugin(Sessions);
  await ctx.plugin(SessionData);
  await ctx.plugin(Projections);
  const live = new Map();
  ctx.provide('agents', live);
  ctx.provide('subagents', { rootOf(agent) {
    if (agent.stale) throw new Error('unauthorized');
    return agent.root ?? agent;
  } });
  const options = { defaults: true, inherit: true };
  let command;
  const enabled = await registerFast(ctx, (_, handlerLabel, handler) => { command = handler; }, {
    fastDefaultForNewSessions: { get: () => options.defaults },
    fastInheritSubagents: { get: () => options.inherit },
  });
  async function create(args, source = 'startup', prepare) {
    const session = args?.session ?? await createLiveSession(ctx, undefined, args);
    const agent = { id: session.id, session, model: { current: () => ({ provider: 'openai-codex' }) } };
    live.set(agent.id, agent);
    prepare?.(agent);
    await ctx.serial('agent/created', { agent, source });
    return agent;
  }
  return { ctx, live, options, create, enabled, command };
}

test('only empty startup roots get a default, even when another plugin initializes first', async t => {
  const { create, enabled, options, ctx } = await setup(t);
  const root = await create({}, 'startup', a => a.session.append('team/mode', { enabled: true }));
  assert.equal(enabled(root.id), true);
  const events = root.session.snapshotEvents();
  assert.deepEqual(pluginRecordOf(events.at(-1)).data, { enabled: true });
  const fork = await forkLiveSession(ctx, root.session);
  const excluded = [
    await create({}, 'resume'), await create({}, 'clear'), await create({}, 'compact'),
    await create({ session: fork }), await create({ seed: events.slice(0, 1) }),
    await create({ meta: { parentSession: root.id } }), await create({ meta: { origin: 'side' } }),
    await create({ meta: { origin: 'rewind' } }), await create({ meta: { delegationDepth: 1 } }),
    await create({ meta: { origin: 'subagent' } }),
    await create({}, 'startup', a => a.session.append('turn/start', { turn: 1 })),
    await create({}, 'startup', a => appendPluginRecord(a.session, record, { enabled: false })),
  ];
  options.defaults = false;
  excluded.push(await create());
  assert.equal(enabled(root.id), true);
  for (const a of excluded) assert.equal(enabled(a.id), false);
});

test('root switch is live across a delegated tree; explicit off survives inheritance and replay', async t => {
  const { create, command, enabled, options, live } = await setup(t);
  const root = await create();
  const child = await create({ meta: { origin: 'subagent', delegationDepth: 2 } }, 'startup', a => { a.root = root; });
  assert.equal(child.session.seq, 0);
  assert.equal(enabled(child.id), true);
  await command(root, 'toggle');
  assert.equal(enabled(child.id), false);
  await command(root, 'on');
  options.inherit = false;
  assert.equal(enabled(child.id), false);
  await command(child, 'off');
  options.inherit = true;
  assert.equal(enabled(child.id), false);
  const restored = await create({ seed: child.session.snapshotEvents() }, 'resume');
  assert.equal(enabled(restored.id), false);
  await command(child, 'on');
  assert.equal(enabled(child.id), true);
  const orphan = await create({ meta: { origin: 'subagent' } });
  orphan.stale = true;
  assert.equal(enabled(orphan.id), false);
  live.delete(child.id);
  assert.equal(enabled(child.id), false);
  await assert.rejects(command(child, 'on'), /live session/);
});

test('restored state ignores malformed and unrelated records, not explicit selections', async t => {
  const { enabled, create } = await setup(t);
  const root = await create();
  appendPluginRecord(root.session, record, { enabled: 'false' });
  appendPluginRecord(root.session, record, { enabled: false, extra: true });
  appendPluginRecord(root.session, 'plugin:other/state', { enabled: false });
  const other = await create({ seed: root.session.snapshotEvents() }, 'resume');
  assert.equal(enabled(other.id), true);
  const ownRecords = a => a.session.snapshotEvents().map(pluginRecordOf).filter(r => r?.type === record);
  assert.deepEqual(ownRecords(other), ownRecords(root));
});

test('settings enforce defaults and integer bounds', () => {
  const config = Config({});
  assert.deepEqual(Object.fromEntries(Object.entries(config).map(([k, v]) => [k, v.get()])), {
    fastDefaultForNewSessions: true, fastInheritSubagents: true, overloadRetry: true, accountsFirstSnapshotTimeoutMs: 10000,
  });
  for (const value of [0, 1.5, 120001]) assert.throws(() => Config({ accountsFirstSnapshotTimeoutMs: value }));
  for (const value of [1, 120000]) assert.equal(Config({ accountsFirstSnapshotTimeoutMs: value }).accountsFirstSnapshotTimeoutMs.get(), value);
});
