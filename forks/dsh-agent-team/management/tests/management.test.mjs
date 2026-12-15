import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

function findZodUrl() {
  const candidates = [];
  if (process.env.DSH_TEAM_TEST_RUNTIME) {
    candidates.push(join(process.env.DSH_TEAM_TEST_RUNTIME, 'node_modules/zod/index.js'));
  }
  let dir = import.meta.dirname;
  for (let i = 0; i < 10; i++) {
    candidates.push(join(dir, '.dsh-local/v030/core/node_modules/zod/index.js'));
    candidates.push(join(dir, 'node_modules/zod/index.js'));
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  for (const file of candidates) {
    if (existsSync(file)) return pathToFileURL(file).href;
  }
  return null;
}

const schemasteryStub = `
  function field(def) {
    const api = {
      _default: def,
      default(v) { api._default = v; return api; },
      description() { return api; },
      max() { return api; },
      volatile() { return api; },
    };
    return api;
  }
  const Schema = {
    boolean: () => field(false),
    string: () => field(''),
    union: values => field(values[0]),
    object(shape) {
      const fn = (input = {}) => {
        const out = {};
        for (const [k, f] of Object.entries(shape)) {
          const val = input && k in input ? input[k] : f._default;
          out[k] = val && typeof val === 'object' && typeof val.get === 'function' ? val : { get: () => val };
        }
        return out;
      };
      fn.shape = shape;
      return fn;
    },
  };
  export default Schema;
`;

const subagentStub = `
  export function delegationDepthOf(agent) {
    return agent?.session?.header?.delegationDepth ?? agent?.options?.subagentDepth ?? 0;
  }
  export function parentAgentOptionsForDelegation(agent) {
    return agent?.parentRoute ?? agent?.model?.current?.() ?? undefined;
  }
`;

const zodUrl = findZodUrl();
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@deepseek-ai/schemastery') {
      return { url: `data:text/javascript,${encodeURIComponent(schemasteryStub)}`, shortCircuit: true };
    }
    if (specifier === '@deepseek-ai/dsh-subagent') {
      return { url: `data:text/javascript,${encodeURIComponent(subagentStub)}`, shortCircuit: true };
    }
    if (specifier === 'zod' && zodUrl) {
      try { return next(specifier, context); }
      catch { return { url: zodUrl, shortCircuit: true }; }
    }
    return next(specifier, context);
  },
});

const { mountManagement, Config } = await import('../index.js').finally(() => hooks.deregister());

function memoryRoleStorage() {
  const tables = new Map();
  let open = false;
  return {
    get active() { return open; },
    async open(spec) {
      assert.equal(spec.name, 'local_team_roles');
      assert.equal(spec.version, 1);
      assert.equal(spec.layout, 'per-record');
      assert.equal(open, false);
      open = true;
      return {
        table(tableName) {
          const { valueSchema } = spec.tables[tableName];
          if (!tables.has(tableName)) tables.set(tableName, new Map());
          const rows = tables.get(tableName);
          return {
            get(key) { assert.ok(open); return structuredClone(rows.get(key)); },
            entries() { assert.ok(open); return [...rows.entries()].map(([k, v]) => [k, structuredClone(v)])[Symbol.iterator](); },
            async put(key, value) { assert.ok(open); rows.set(key, structuredClone(valueSchema.parse(value))); },
            async delete(key) { assert.ok(open); return rows.delete(key); },
          };
        },
        async close() { open = false; },
      };
    },
  };
}

function managementFixture(t, storageDomain = memoryRoleStorage()) {
  const events = new EventEmitter();
  const registry = new Map();
  const teamEnabled = new Set();
  const rootsByAgent = new Map();
  const namesByAgent = new Map();
  const descendantsByRoot = new Map();
  const includedSources = [], guards = [], commands = new Map();
  const sections = new Map(), contexts = new Map();
  const selectModelCalls = [], sentNotices = [], listenerOpts = [];
  let allowedRoutesValue = undefined;
  let coordMode = 'coordinator';

  const boardEntry = {
    options: { id: 'fork-board', name: '@local/dsh-agent-team-fork', config: {} },
    fiber: { state: 2 },
  };
  const config = Config({
    mode: { get: () => coordMode },
  });

  function attach(id, { enabled = false, parent, path, depth = 0, label = '', model = { provider: 'openai-codex', model: 'gpt-6.3-astra' } } = {}) {
    const restrictions = new Set();
    const root = parent ? (rootsByAgent.get(parent) ?? parent) : null;
    const agent = {
      id,
      status: 'idle',
      session: { id, header: parent ? { id, parentSession: parent.id, origin: 'subagent', delegationDepth: depth } : { id, delegationDepth: 0 } },
      options: { subagentDepth: depth },
      model: { current: () => model },
      restrictions,
      send(message, target, wakeup) { sentNotices.push({ to: id, message, target, wakeup }); },
      ctx: {
        fiber: { uid: 1, state: 2 },
        tools: {
          restrict(filter) {
            const row = { deny: [...(filter.deny ?? [])] };
            restrictions.add(row);
            return () => restrictions.delete(row);
          },
        },
      },
    };
    registry.set(id, agent);
    const actualRoot = root ?? agent;
    rootsByAgent.set(agent, actualRoot);
    if (!parent) {
      namesByAgent.set(agent, { self: 'lead' });
      if (enabled) teamEnabled.add(id);
      if (!descendantsByRoot.has(id)) descendantsByRoot.set(id, []);
    } else {
      const parentName = namesByAgent.get(parent)?.self ?? 'lead';
      namesByAgent.set(agent, { self: path, parent: parentName });
      const list = descendantsByRoot.get(actualRoot.id) ?? [];
      descendantsByRoot.set(actualRoot.id, list);
      list.push({
        kind: 'child',
        id,
        mode: 'continuable',
        label,
        name: path.split('/').at(-1),
        path,
        parentId: parent.id,
        depth,
        activity: 'running',
        hasChildren: false,
      });
    }
    events.emit('agent/created', { agent });
    return agent;
  }

  const root = attach('lead-1', { enabled: true });
  const dev = attach('dev-1', { parent: root, path: 'developer', depth: 1, label: 'Implements backend' });
  const checker = attach('checker-1', { parent: dev, path: 'developer/checker', depth: 2, label: 'Verifies diff' });
  const standalone = attach('standalone-1', { enabled: false });

  descendantsByRoot.get('lead-1').push({
    kind: 'child',
    id: 'cold-rev',
    mode: 'continuable',
    label: 'Cold reviewer',
    name: 'reviewer',
    path: 'reviewer',
    parentId: 'lead-1',
    depth: 1,
    activity: 'inactive',
    hasChildren: false,
  });

  const ctx = {
    agents: { get: id => registry.get(id), list: () => [...registry.values()] },
    agentTeams: {
      isEnabled(agent) {
        const r = rootsByAgent.get(agent);
        if (!r || registry.get(r.id) !== r) throw Object.assign(new Error('unavail'), { code: 'UNAUTHORIZED' });
        return teamEnabled.has(r.id);
      },
    },
    subagents: {
      maxActiveSubagents: 8,
      resolveMaxDepth: () => 2,
      capacityOf: () => ({ running: 2, limit: 8 }),
      rootOf(agent) {
        const r = rootsByAgent.get(agent);
        if (!r || registry.get(r.id) !== r) throw Object.assign(new Error('unavail'), { code: 'UNAUTHORIZED' });
        return r;
      },
      namesOf(agent) {
        const n = namesByAgent.get(agent);
        if (!n) throw Object.assign(new Error('unavail'), { code: 'UNAUTHORIZED' });
        return n;
      },
      async listDescendants(rootId) {
        return structuredClone(descendantsByRoot.get(rootId) ?? []);
      },
      async selectModel(childId, sel, authority, signal) {
        signal?.throwIfAborted();
        selectModelCalls.push({ childId, sel, authority });
        return sel;
      },
    },
    subagentModelSelection: {
      allowedRoutes: () => allowedRoutesValue,
    },
    sessionQuery: {
      async observeSession(id) {
        if (id !== 'cold-rev') throw new Error('not found');
        return {
          cursor: 12,
          header: { id: 'cold-rev', parentSession: 'lead-1', origin: 'subagent' },
          projections: { values: { modelSelection: { next: { provider: 'openai-codex', model: 'gpt-6.2-astra' } } } },
          [Symbol.dispose]() {},
        };
      },
    },
    tools: {
      include(source) {
        includedSources.push(source);
        return () => { const i = includedSources.indexOf(source); if (i >= 0) includedSources.splice(i, 1); };
      },
      guard(fn) {
        guards.push(fn);
        return () => { const i = guards.indexOf(fn); if (i >= 0) guards.splice(i, 1); };
      },
    },
    systemPrompt: {
      section(spec) { sections.set(spec.name, spec); return () => sections.delete(spec.name); },
      context(spec) { contexts.set(spec.name, spec); return () => contexts.delete(spec.name); },
    },
    storageDomain,
    commands: {
      register(cmd) { commands.set(cmd.name, cmd); return () => commands.delete(cmd.name); },
    },
    configEditor: {
      entries: () => [boardEntry],
      async edit(entry, fn) {
        const next = fn(entry.options.config, { mode: 'coordinator' });
        entry.options.config = next;
        coordMode = next.mode;
      },
    },
    logger: { warn: () => {} },
    get: service => ctx[service],
    on(eventName, handler, options) {
      listenerOpts.push({ name: eventName, options });
      events.on(eventName, handler);
      return () => events.off(eventName, handler);
    },
  };

  let handle = null;
  const mount = async () => {
    handle = await mountManagement(ctx, config);
    return handle;
  };
  const close = async () => {
    const h = handle;
    handle = null;
    await h?.dispose();
  };
  t.after(close);

  const visibleNames = agent => includedSources.flatMap(s => s.getAll(agent)).map(d => d.name).sort();
  const callTool = (agent, toolName, args = {}) => {
    const def = includedSources.map(s => s.get(toolName, agent)).find(Boolean);
    assert.ok(def, `tool ${toolName} should be visible to ${agent.id}`);
    return def.execute(args, { agent, signal: t.signal });
  };
  const checkGuards = (agent, toolName) => {
    for (const fn of guards) {
      const denial = fn({ agent, name: toolName });
      if (denial !== undefined) return denial;
    }
    return undefined;
  };
  const setTeamMode = (agent, enabled) => {
    if (enabled) teamEnabled.add(agent.id);
    else teamEnabled.delete(agent.id);
    events.emit('session/event', agent.session, { type: 'team/mode', data: { enabled }, time: Date.now() });
  };

  return {
    ctx, config, root, dev, checker, standalone, events, sections, contexts, commands,
    storageDomain, visibleNames, callTool, checkGuards, setTeamMode, selectModelCalls,
    sentNotices, listenerOpts, mount, close,
    setAllowedRoutes: v => { allowedRoutesValue = v; },
  };
}

test('strict Team-mode scoping and clean dispose leave non-Team sessions untouched', async t => {
  const f = managementFixture(t);
  await f.mount();

  assert.equal(f.listenerOpts.some(l => l.name === 'session/event' && l.options?.global === true), true);
  assert.deepEqual(f.visibleNames(f.standalone), []);
  assert.equal(f.checkGuards(f.standalone, 'wait_agent'), undefined);
  assert.equal(f.standalone.restrictions.size, 0);
  assert.equal(f.sections.get('local:team-only').text({ agent: f.standalone }), '');
  assert.equal(f.contexts.get('local:team-role').text({ agent: f.standalone }), '');

  assert.deepEqual(f.visibleNames(f.root), ['team_coordination_mode', 'team_hierarchy_status', 'team_member_model', 'team_roles']);
  assert.ok(f.checkGuards(f.root, 'wait_agent'));
  assert.equal(f.checkGuards(f.root, 'subagent'), undefined);
  assert.equal(f.checkGuards(f.root, 'subagent_fork'), undefined);
  assert.equal(f.checkGuards(f.root, 'workflow'), undefined);
  assert.ok([...f.root.restrictions].some(r => r.deny.includes('wait_agent')));
  assert.match(f.sections.get('local:team-only').text({ agent: f.root }), /团队负责人/);

  assert.deepEqual(f.visibleNames(f.dev), ['team_roles']);
  assert.deepEqual(f.visibleNames(f.checker), ['team_roles']);
  assert.ok(f.checkGuards(f.dev, 'team_member_model'));
  assert.match(f.sections.get('local:team-only').text({ agent: f.checker }), /嵌套协作成员/);

  f.setTeamMode(f.root, false);
  assert.deepEqual(f.visibleNames(f.root), []);
  assert.equal(f.checkGuards(f.root, 'wait_agent'), undefined);
  assert.equal(f.root.restrictions.size, 0);
  assert.equal(f.sections.get('local:team-only').text({ agent: f.root }), '');

  // Disposing management handle unwinds all tools, prompts, commands, listeners, and storage
  f.setTeamMode(f.root, true);
  await f.close();
  assert.equal(f.storageDomain.active, false);
  assert.deepEqual(f.visibleNames(f.root), []);
  assert.equal(f.commands.size, 0);
  assert.equal(f.sections.size, 0);
  assert.equal(f.contexts.size, 0);
  assert.equal(f.root.restrictions.size, 0);
  assert.deepEqual(f.events.eventNames(), []);
});

test('team_roles persists local_team_roles v1 with CAS and synchronous role context for Lead & nested teammates', async t => {
  const f = managementFixture(t);
  await f.mount();

  const initial = await f.callTool(f.root, 'team_roles', { action: 'list' });
  assert.equal(initial.canEdit, true);
  assert.equal(initial.limit, 8);
  assert.deepEqual(initial.members.map(m => m.target), ['developer', 'developer/checker', 'reviewer']);

  const updated = await f.callTool(f.root, 'team_roles', {
    action: 'update',
    target: 'developer/checker',
    expectedRevision: 0,
    displayName: 'Diff 校验员',
    description: '独立核查改动与测试',
    instructions: '只读审查并汇报缺陷',
  });
  assert.equal(updated.saved, true);
  assert.equal(updated.member.revision, 1);

  await assert.rejects(
    f.callTool(f.root, 'team_roles', { action: 'update', target: 'developer/checker', expectedRevision: 0, displayName: 'Stale' }),
    /changed elsewhere/,
  );
  await assert.rejects(
    f.callTool(f.dev, 'team_roles', { action: 'update', target: 'developer/checker', expectedRevision: 1, displayName: 'No' }),
    /Only the Team Lead/,
  );

  const leadCtx = f.contexts.get('local:team-role').text({ agent: f.root });
  assert.match(leadCtx, /developer\/checker/);
  assert.match(leadCtx, /Diff 校验员/);
  const checkerCtx = f.contexts.get('local:team-role').text({ agent: f.checker });
  assert.match(checkerCtx, /revision 1/);
  assert.match(checkerCtx, /只读审查并汇报缺陷/);
  assert.equal(f.contexts.get('local:team-role').text({ agent: f.dev }), '');
});

test('team_member_model wraps native ctx.subagents.selectModel for live & cold teammates and honors subagentModelSelection', async t => {
  const f = managementFixture(t);
  await f.mount();

  const coldStatus = await f.callTool(f.root, 'team_member_model', { action: 'status', target: 'reviewer' });
  assert.deepEqual(coldStatus, {
    target: 'reviewer',
    memberId: 'cold-rev',
    selection: { provider: 'openai-codex', model: 'gpt-6.2-astra' },
    live: false,
    asOfSeq: 12,
    requiresWake: false,
  });

  await assert.rejects(
    f.callTool(f.root, 'team_member_model', { action: 'set', target: 'reviewer', provider: 'anthropic', model: 'claude-opus-5-5' }),
    /not authorized/,
  );
  const sameAsParent = await f.callTool(f.root, 'team_member_model', {
    action: 'set', target: 'reviewer', provider: 'openai-codex', model: 'gpt-6.3-astra', wake: true,
  });
  assert.equal(sameAsParent.saved, true);
  assert.equal(sameAsParent.wokeMember, false);
  assert.deepEqual(f.selectModelCalls.at(-1), {
    childId: 'cold-rev',
    sel: { provider: 'openai-codex', model: 'gpt-6.3-astra' },
    authority: { kind: 'ancestor', agent: f.root },
  });

  f.setAllowedRoutes([{ provider: 'anthropic', model: 'claude-opus-5-5' }]);
  const allowed = await f.callTool(f.root, 'team_member_model', {
    action: 'set', target: 'developer/checker', provider: 'anthropic', model: 'claude-opus-5-5', reasoningEffort: 'high',
  });
  assert.equal(allowed.saved, true);
  assert.deepEqual(f.selectModelCalls.at(-1), {
    childId: 'checker-1',
    sel: { provider: 'anthropic', model: 'claude-opus-5-5', reasoningEffort: 'high' },
    authority: { kind: 'ancestor', agent: f.root },
  });
});

test('coordination mode edits the single fork-board row and failure reporting uses global session/event', async t => {
  const f = managementFixture(t);
  await f.mount();

  const before = await f.callTool(f.root, 'team_coordination_mode', { action: 'status' });
  assert.equal(before.mode, 'coordinator');
  const changed = await f.callTool(f.root, 'team_coordination_mode', { action: 'set', mode: 'balanced', expectedMode: 'coordinator' });
  assert.equal(changed.changed, true);
  assert.equal(changed.mode, 'balanced');

  f.events.emit('session/event', f.dev.session, {
    type: 'turn/end',
    seq: 5,
    time: Date.now(),
    data: { turn: 1, reason: { kind: 'error', error: { code: 'QUOTA_EXHAUSTED', message: 'Quota hit' } } },
  });
  const status = await f.callTool(f.root, 'team_hierarchy_status');
  assert.equal(status.mode, 'balanced');
  const devRow = status.members.find(m => m.target === 'developer');
  assert.equal(devRow.lastFailure.code, 'QUOTA_EXHAUSTED');

  await f.close();
  await delay(10);
});
