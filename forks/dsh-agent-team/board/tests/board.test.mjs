import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtempDisposable, symlink, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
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

const protocolStub = `
  export class TypertRemoteService {
    static init = Symbol('init');
    constructor(ctx, name) { this.ctx = ctx; this.serviceName = name; }
  }
  export class RemoteError extends Error {
    constructor(code, message) { super(message); this.code = code; }
  }
`;

const schemasteryStub = `
  function field(def) {
    const api = {
      _default: def,
      default(v) { api._default = v; return api; },
      description() { return api; },
      max() { return api; },
      volatile() { api._volatile = true; return api; },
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
    if (specifier === '@deepseek-ai/dsh-typert-protocol') {
      return { url: `data:text/javascript,${encodeURIComponent(protocolStub)}`, shortCircuit: true };
    }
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

const { contribution, imageDataSchema, remoteContribution, requests, snapshotSchema, memberSchema, taskSchema } = await import('../contract.js');
const { emptyBoard, parseMentions, appendPost, updateOverview, readPosts, createActivityTracker } = await import('../core.js');
const { default: TeamBoard, Config } = await import('../index.js').finally(() => hooks.deregister());
const { TypertRemoteService } = await import(`data:text/javascript,${encodeURIComponent(protocolStub)}`);

const time = '2026-12-15T00:00:00.000Z';
const lead = { author: 'lead', time };
const post = { ...lead, id: 'p', kind: 'discussion', text: 'hello', mentions: [], deliveries: [] };
const group = { id: 'docs', title: 'Docs', status: 'pending', owners: ['writer'], summary: '' };

test('host and remote use identical strict snapshot/request codecs, including stream cancellation and 0.3.0 superset fields', () => {
  const ds = remoteContribution.descriptors;
  assert.equal(ds, contribution.invocations);
  assert.deepEqual(ds.map(d => d.method).sort(), ['interruptMember', 'postUserMessage', 'readImage', 'snapshot', 'updateOverview', 'watch']);
  for (const d of ds) {
    assert.equal(d.service, 'teamBoard');
    assert.equal(d.parameters[0].codec.create(), requests[d.method]);
    assert.equal(d.result.create(), d.method === 'readImage' ? imageDataSchema : snapshotSchema);
    assert.deepEqual(d.invocation, { kind: 'direct' });
    assert.deepEqual(d.parameters.map(({ name, wire, source }) => [name, wire, source]), [['request', 'request', 'json']]);
    assert.equal(d.parameters[0].codec.mode, 'strict');
    assert.equal(d.result.mode, 'strict');
    assert.equal(d.mode === 'stream', d.method === 'watch');
  }
  assert.deepEqual(ds.find(d => d.method === 'watch').cancellation, { parameter: 'signal' });
  const nestedMember = { id: 'checker-id', name: 'developer/checker', role: 'teammate', status: 'inactive', parentId: 'dev-id' };
  assert.deepEqual(memberSchema.parse(nestedMember), nestedMember);
  const relaxedTask = { id: 'task-1', revision: 1, subject: 'Sub', description: '', status: 'pending',
    blockedBy: [], writeScopes: ['', 'src/a'], ready: true, writeScopeWarnings: [], archived: false };
  assert.deepEqual(taskSchema.parse(relaxedTask), relaxedTask);
  const snapshot = { ...emptyBoard(), teamId: 'root', leadSessionId: 'root', isTeam: true, writable: true, members: [nestedMember], tasks: [relaxedTask], activity: {} };
  assert.deepEqual(snapshotSchema.parse(snapshot), snapshot);
  assert.throws(() => snapshotSchema.parse({ ...snapshot, overview: { ...snapshot.overview, secret: 1 } }));
  assert.throws(() => requests.snapshot.parse({ sessionId: 'root', teamId: 'other' }));
  assert.throws(() => requests.postUserMessage.parse({ sessionId: 'root', message: 'x', author: 'lead' }));
  assert.throws(() => requests.updateOverview.parse({ sessionId: 'root', title: 'new' }));
  assert.throws(() => requests.updateOverview.parse({ sessionId: 'root', groups: Array(33).fill(group), expectedRevision: 0 }));
});

test('mentions resolve single-segment and nested slash paths once, exclude self, and reject malformed handles', () => {
  const members = [
    { role: 'lead', name: 'lead' },
    { role: 'teammate', name: 'qa-bot' },
    { name: 'developer' },
    { name: 'developer/checker' },
    { name: 'bad', status: 'failed' },
    { name: 'soon', status: 'provisioning' },
  ];
  assert.deepEqual(parseMentions('@lead @all @qa-bot @developer/checker', members, ['qa-bot'], 'developer'),
    { recipients: ['qa-bot', 'lead', 'developer/checker'], skipped: [] });
  assert.deepEqual(parseMentions('mail@developer.example @@developer @developer_no @developer- @developer/ @/developer @developer//a @developerXYZ @bad', members),
    { recipients: [], skipped: ['bad'] });
  assert.deepEqual(parseMentions('new (public) note', members), { recipients: [], skipped: [] });
  assert.deepEqual(parseMentions('new (public) note', members, [], 'user'), { recipients: [], skipped: [] });
  assert.deepEqual(parseMentions('@2nd-reviewer', [...members, { name: '2nd-reviewer' }]), { recipients: ['2nd-reviewer'], skipped: [] });
  assert.deepEqual(parseMentions('owner note', members, [], null), { recipients: ['lead'], skipped: [] });
  assert.deepEqual(parseMentions('owner note', members, [], null, false), { recipients: [], skipped: [] });
  assert.deepEqual(parseMentions('@unknown', members, ['unknown', 'bad', 'soon', 'developer'], 'developer'),
    { recipients: [], skipped: ['unknown', 'bad', 'soon', 'developer'] });
  for (const invalid of ['Bad', '@developer', 'developer/', '/developer', 'developer//a']) {
    assert.throws(() => requests.postUserMessage.parse({ sessionId: 'root', message: 'hi', mentions: [invalid] }));
  }
});

test('post log monotonic sequence and retention; exclusive pagination never advances past unseen entries', () => {
  let state = emptyBoard();
  assert.throws(() => appendPost(state, { ...post, text: ' ' }));
  assert.throws(() => appendPost(state, { ...post, text: 'x'.repeat(16001) }));
  for (let i = 1; i <= 510; i++) state = appendPost(state, { ...post, id: `p${i}` });
  assert.equal(state.posts.length, 500);
  assert.equal(state.latestBoardSeq, 510);
  assert.equal(state.posts[0].seq, 11);
  assert.equal(readPosts(state)[0].seq, 491);
  assert.deepEqual(readPosts(state, { sinceSeq: 11, limit: 2 }).map(p => p.seq), [12, 13]);
  assert.throws(() => appendPost(state, { ...post, id: 'p510' }), /Duplicate/);
  for (const limit of [-1, 0, 51, 1.5]) assert.throws(() => readPosts(state, { limit }));
});

test('overview CAS, bounded milestones, validated groups, no partial mutation on failure', () => {
  const initial = emptyBoard();
  let state = updateOverview(initial, { groups: [group], expectedRevision: 0 }, lead);
  assert.equal(initial.overview.revision, 0);
  assert.throws(() => updateOverview(state, { goal: 'late', expectedRevision: 0 }, lead), { code: 'TEAM_BOARD_REVISION_CONFLICT' });
  assert.throws(() => updateOverview(state, { groups: [group, group] }, lead), /Duplicate/);
  assert.throws(() => updateOverview(state, { milestone: { text: 'missing', groupId: 'wrong' } }, lead), /Unknown/);
  assert.throws(() => updateOverview(state, { title: 'x' }, { author: 'writer', time }), /Lead only/);
  assert.throws(() => updateOverview(state, { title: 'x' }, { author: 'user', role: 'teammate', time }), /Lead only/);
  assert.equal(updateOverview(state, { title: 'x' }, { author: 'user', role: 'owner', time }).overview.title, 'x');
  assert.throws(() => updateOverview(state, { goal: 'x'.repeat(2001) }, lead));
  assert.throws(() => updateOverview(state, { title: 'x'.repeat(121) }, lead));
  state = updateOverview(state, { groupUpdate: { id: 'docs', status: 'done' } }, { author: 'writer', time });
  for (let i = 0; i < 104; i++) state = updateOverview(state, { milestone: { text: `entry ${i}`, groupId: 'docs' } }, { author: 'writer', time });
  assert.equal(state.overview.groups[0].status, 'done');
  assert.equal(state.overview.milestones.length, 100);
  assert.equal(state.overview.milestones[0].seq, 5);
  assert.equal(state.overview.milestones.at(-1).seq, 104);
  assert.equal(state.latestBoardSeq, 0);
});

test('activity follows parallel calls and approvals, filters members, resets on end, leaks no bodies', () => {
  const tracker = createActivityTracker();
  const event = (type, data = {}) => tracker.observe('a', { type, data, time: 100 });
  const view = () => tracker.snapshot(['a']).a;
  event('turn/start');
  for (const id of ['1', '2']) { event('tool/call', { callId: id, name: `tool${id}`, arguments: 'private' }); event('approval/asked', { id, reason: 'private' }); }
  event('tool/result', { message: { toolCallId: '1' } }); event('approval/decided', { id: '1' });
  assert.equal(view().waitingApproval, true); assert.equal(view().pendingTool, 'tool2');
  assert.doesNotMatch(JSON.stringify(view()), /private/);
  assert.equal(event('unrelated'), false);
  assert.deepEqual(Object.keys(tracker.snapshot(['b'])), ['b']);
  event('turn/end'); assert.equal(view().running, false); assert.equal(view().waitingApproval, false); assert.equal(view().pendingTool, null);
  event('agent/status', { status: 'running' }); assert.equal(view().running, true);
  assert.equal(tracker.snapshot(['unseen']).unseen.updatedAt, null);
});

function memoryStorage() {
  const domains = new Map();
  const openSet = new Set();
  const getDomainTables = name => {
    if (!domains.has(name)) domains.set(name, new Map());
    return domains.get(name);
  };
  return {
    get active() { return openSet.has('local_team_board'); },
    isOpen(name) { return openSet.has(name); },
    keys(tableName, domainName = 'local_team_board') {
      return [...(domains.get(domainName)?.get(tableName)?.keys() ?? [])];
    },
    seed(tableName, key, value, domainName = 'local_team_board') {
      const tables = getDomainTables(domainName);
      if (!tables.has(tableName)) tables.set(tableName, new Map());
      tables.get(tableName).set(key, structuredClone(value));
    },
    async open(spec) {
      assert.ok(['local_team_board', 'local_team_roles'].includes(spec.name), `unexpected domain ${spec.name}`);
      assert.equal(spec.version, 1);
      assert.equal(spec.layout, 'per-record');
      assert.equal(openSet.has(spec.name), false, `domain ${spec.name} already open`);
      openSet.add(spec.name);
      const tables = getDomainTables(spec.name);
      return {
        table(tableName) {
          const { valueSchema } = spec.tables[tableName];
          if (!tables.has(tableName)) tables.set(tableName, new Map());
          const rows = tables.get(tableName);
          return {
            get(key) { assert.ok(openSet.has(spec.name)); return structuredClone(rows.get(key)); },
            entries() { assert.ok(openSet.has(spec.name)); return [...rows.entries()].map(([k, v]) => [k, structuredClone(v)])[Symbol.iterator](); },
            async put(key, value) { assert.ok(openSet.has(spec.name)); rows.set(key, structuredClone(valueSchema.parse(value))); },
            async delete(key) { assert.ok(openSet.has(spec.name)); return rows.delete(key); },
          };
        },
        async close() { openSet.delete(spec.name); },
      };
    },
  };
}

const owner = { principal: { kind: 'owner' }, interactions: 'answer' };
const rootRequest = { sessionId: 'root' };
const memberRequest = { sessionId: 'worker-id' };
const coldRoot = { sessionId: 'cold-root' };
const coldWorker = { sessionId: 'cold-worker' };
const coldHelper = { sessionId: 'cold-helper' };
const coldChild = { sessionId: 'cold-independent-child' };
const legacyRoot = { sessionId: 'legacy-root' };
const emptySnapshot = { ...emptyBoard(), teamId: null, leadSessionId: null, isTeam: false, writable: false, members: [], tasks: [], activity: {} };

function hostFixture(t, storageDomain = memoryStorage()) {
  const events = new EventEmitter();
  const disposed = new Set();
  const registry = new Map();
  const teamEnabled = new Set();
  const rootsByAgent = new Map();
  const namesByAgent = new Map();
  const descendantsByRoot = new Map();
  const steered = [], sent = [], interrupted = [], warnings = [], registered = new Set();
  const includedSources = [], guards = [], promptContexts = new Map(), promptSections = new Map(), commands = new Map();
  const tasksByRoot = new Map([
    ['root', [{ id: 'task-1', revision: 1, subject: 'Test Board', description: '', status: 'pending',
      blockedBy: [], writeScopes: [], ownerId: undefined, ownerName: undefined, ready: true, writeScopeWarnings: [] }]],
  ]);
  const observed = [], released = [], resolved = [];
  const coldTasks = [{ id: 'task-1', revision: 1, subject: 'Persisted cold task', description: '', status: 'pending',
    blockedBy: [], writeScopes: [], ownerId: coldWorker.sessionId, ownerName: 'cold-worker', ready: true, writeScopeWarnings: [] }];
  const records = new Map([
    [coldRoot.sessionId, { header: { id: coldRoot.sessionId }, agentTeam: { enabled: true, tasks: coldTasks } }],
    [coldWorker.sessionId, { header: { id: coldWorker.sessionId, parentSession: coldRoot.sessionId, origin: 'subagent' } }],
    [coldHelper.sessionId, { header: { id: coldHelper.sessionId, parentSession: coldWorker.sessionId, origin: 'subagent' } }],
    [coldChild.sessionId, { header: { id: coldChild.sessionId, parentSession: coldRoot.sessionId, origin: 'subagent' },
      agentTeam: { enabled: true, tasks: [] } }],
    [legacyRoot.sessionId, { header: { id: legacyRoot.sessionId }, agentTeam: { enabled: false, tasks: [] } }],
  ]);
  descendantsByRoot.set(coldRoot.sessionId, [
    { kind: 'child', id: coldWorker.sessionId, mode: 'continuable', label: 'Worker', name: 'cold-worker', path: 'cold-worker', parentId: coldRoot.sessionId, depth: 1, activity: 'inactive', hasChildren: true },
    { kind: 'child', id: coldHelper.sessionId, mode: 'continuable', label: 'Helper', name: 'helper', path: 'cold-worker/helper', parentId: coldWorker.sessionId, depth: 2, activity: 'inactive', hasChildren: false },
  ]);
  descendantsByRoot.set(legacyRoot.sessionId, []);

  function effect(setup) {
    const result = setup();
    if (typeof result === 'function') return result;
    const cleanups = [...result];
    return () => cleanups.reverse().forEach(fn => fn());
  }

  function attach(id, { enabled = false, path, parent, label = '', mode = 'continuable', model = null } = {}) {
    const restrictions = new Set();
    const root = parent ? (rootsByAgent.get(parent) ?? parent) : null;
    const depth = parent ? (path ?? id).split('/').length : 0;
    const agent = {
      id,
      status: 'idle',
      session: { id, header: parent ? { id, parentSession: parent.id, origin: 'subagent', delegationDepth: depth } : { id, delegationDepth: 0 } },
      options: { subagentDepth: depth },
      model: { current: () => model },
      restrictions,
      steer: async message => { steered.push({ id, message }); },
      send: () => {},
      ctx: {
        fiber: { uid: 1, state: 2 },
        effect,
        tools: {
          restrict(filter) {
            const entry = { deny: [...(filter.deny ?? [])] };
            restrictions.add(entry);
            return () => restrictions.delete(entry);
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
      const selfPath = path ?? id;
      namesByAgent.set(agent, { self: selfPath, parent: parentName });
      const list = descendantsByRoot.get(actualRoot.id) ?? [];
      descendantsByRoot.set(actualRoot.id, list);
      if (!list.some(row => row.id === id)) {
        list.push({
          kind: 'child',
          id,
          mode,
          label,
          name: selfPath.split('/').at(-1),
          path: selfPath,
          parentId: parent.id,
          depth,
          activity: 'running',
          hasChildren: false,
        });
      }
    }
    events.emit('agent/created', { agent });
    return agent;
  }

  const root = attach('root', { enabled: true });
  const worker = attach('worker-id', { parent: root, path: 'worker', label: 'Primary worker' });
  const helper = attach('helper-id', { parent: worker, path: 'worker/helper', label: 'Nested helper' });
  attach('flaky-id', { parent: root, path: 'flaky', label: 'Flaky worker' });
  const standalone = attach('standalone', { enabled: false });
  const other = attach('other-root', { enabled: true });

  const agentTeams = {
    isEnabled(agent) {
      const r = rootsByAgent.get(agent);
      if (!r || registry.get(r.id) !== r) throw Object.assign(new Error('root unavailable'), { name: 'SubagentError', code: 'UNAUTHORIZED' });
      return teamEnabled.has(r.id);
    },
    listTasks(agent) {
      const r = rootsByAgent.get(agent);
      return structuredClone(tasksByRoot.get(r.id) ?? []);
    },
  };

  const subagents = {
    maxActiveSubagents: 8,
    resolveMaxDepth: () => 2,
    capacityOf: () => ({ running: 2, limit: 8 }),
    rootOf(agent) {
      const r = rootsByAgent.get(agent);
      if (!r || registry.get(r.id) !== r) throw Object.assign(new Error('root unavailable'), { name: 'SubagentError', code: 'UNAUTHORIZED' });
      return r;
    },
    namesOf(agent) {
      const n = namesByAgent.get(agent);
      if (!n) throw Object.assign(new Error('unknown agent'), { name: 'SubagentError', code: 'UNAUTHORIZED' });
      return n;
    },
    async listDescendants(rootId, signal) {
      signal?.throwIfAborted();
      return structuredClone(descendantsByRoot.get(rootId) ?? []);
    },
    async resolveName(caller, name, signal) {
      signal?.throwIfAborted();
      const r = subagents.rootOf(caller);
      if (name === 'lead') return r.id;
      const hit = (descendantsByRoot.get(r.id) ?? []).find(row => row.path === name || row.id === name);
      if (hit) return hit.id;
      if (name.includes('/')) throw Object.assign(new Error('not found'), { name: 'SubagentError', code: 'AGENT_NAME_NOT_FOUND' });
      return name;
    },
    async sendMessage(sender, targetId, content, { signal }) {
      signal?.throwIfAborted();
      sent.push({ from: sender.id, targetId, text: content[0].text });
      if (targetId === 'flaky-id') throw new Error('private delivery error');
      return 'msg-1';
    },
    interrupt(targetSessionId, authority) {
      interrupted.push({ targetSessionId, authority });
    },
    async selectModel(_childId, sel) { return sel; },
  };

  const boardEntry = {
    options: { id: 'fork-board', name: '@local/dsh-agent-team-fork', config: {} },
    fiber: { state: 2 },
  };

  const listenerOpts = [];
  const ctx = {
    invocation: { peer: owner },
    storageDomain,
    agentTeams,
    subagents,
    sessionQuery: {
      async observeSession(id, { signal } = {}) {
        signal?.throwIfAborted();
        observed.push(id);
        const row = records.get(id);
        if (!row) throw Object.assign(new Error('No fixed session record'), { code: 'session/not-found' });
        return {
          source: 'prepared',
          header: row.header,
          projections: { values: row.agentTeam ? { agentTeam: row.agentTeam } : {} },
          [Symbol.dispose]() { released.push(id); },
        };
      },
    },
    sessionController: {
      async resolveAgent(id) {
        resolved.push(id);
        if (id !== coldRoot.sessionId) return { error: { code: 'session/not-found' } };
        const agent = registry.get(id) ?? attach(id, { enabled: true });
        return { agent };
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
      section(spec) { promptSections.set(spec.name, spec); return () => promptSections.delete(spec.name); },
      context(spec) { promptContexts.set(spec.name, spec); return () => promptContexts.delete(spec.name); },
    },
    commands: {
      register(cmd) { commands.set(cmd.name, cmd); return () => commands.delete(cmd.name); },
    },
    configEditor: {
      entries: () => [boardEntry],
      async edit(entry, fn) { entry.options.config = fn(entry.options.config, { mode: 'coordinator' }); },
    },
    get: service => ctx[service],
    agents: { get: id => registry.get(id), list: () => [...registry.values()] },
    logger: { warn: message => warnings.push(message) },
    typert: { register(value) { registered.add(value); return () => registered.delete(value); } },
    effect(setup) {
      const dispose = effect(setup);
      const cleanup = async () => { if (disposed.delete(cleanup)) await dispose(); };
      disposed.add(cleanup);
      return cleanup;
    },
    on(name, handler, options) {
      listenerOpts.push({ name, options });
      return ctx.effect(() => { events.on(name, handler); return () => events.off(name, handler); });
    },
  };
  const close = async () => { for (const cleanup of [...disposed].reverse()) await cleanup(); };
  t.after(close);

  const visibleTools = agent => includedSources.flatMap(source => source.getAll(agent));
  const checkGuards = (agent, name) => {
    for (const fn of guards) {
      const denial = fn({ agent, name });
      if (denial !== undefined) return denial;
    }
    return undefined;
  };
  const tool = (agent, name, input = {}) => {
    const def = includedSources.map(s => s.get(name, agent)).find(Boolean);
    assert.ok(def, `tool ${name} should be visible to ${agent.id}`);
    return def.execute(input, { agent, signal: t.signal });
  };
  const setTeamMode = (agent, enabled) => {
    if (enabled) teamEnabled.add(agent.id);
    else teamEnabled.delete(agent.id);
    events.emit('session/event', agent.session, { type: 'team/mode', data: { enabled }, time: Date.now() });
  };

  return {
    ctx, root, worker, helper, standalone, other, storageDomain, attach, close, events, registry,
    teamEnabled, descendantsByRoot, steered, sent, interrupted, warnings, registered, tasksByRoot,
    tool, visibleTools, checkGuards, includedSources, guards, promptContexts, promptSections, commands,
    listenerOpts, observed, released, resolved, coldTasks, records, setTeamMode,
  };
}

async function mount(t, storageDomain, config) {
  const fixture = hostFixture(t, storageDomain);
  const board = new TeamBoard(fixture.ctx, config);
  await board[TypertRemoteService.init]();
  return { ...fixture, board };
}

test('single-row TeamBoard mounts directly on native 0.3.0 services and fails closed when storage is unavailable', async t => {
  const failed = hostFixture(t, { async open() { throw new Error('storage unavailable'); } });
  const board = new TeamBoard(failed.ctx);
  await assert.rejects(board[TypertRemoteService.init](), /storage unavailable/);
  assert.equal(failed.registered.size, 0);
  assert.equal(failed.includedSources.length, 0);
  assert.equal(failed.promptContexts.size, 0);
  assert.deepEqual(failed.events.eventNames(), []);

  const ok = await mount(t);
  assert.equal(ok.storageDomain.isOpen('local_team_board'), true);
  assert.equal(ok.storageDomain.isOpen('local_team_roles'), true);
  assert.equal(ok.listenerOpts.some(l => l.name === 'session/event' && l.options?.global === true), true);
  assert.equal(ok.listenerOpts.some(l => l.name === 'tools/result' && l.options?.global === true), true);
  for (const def of ok.visibleTools(undefined)) assert.equal(def.host, 'independent');
});

async function creationFixture(t, config) {
  const f = await mount(t, memoryStorage(), config);
  const writes = [];
  f.ctx.agentTeams.setEnabled = async (agent, enabled, signal) => {
    writes.push([agent, enabled, signal]);
    f.setTeamMode(agent, enabled);
  };
  // Native agent/created dispatch is serial and awaits persistence; EventEmitter.emit does not.
  const announce = async (agent, source = 'startup') => {
    for (const listener of f.events.listeners('agent/created')) await listener({ agent, source, signal: t.signal });
  };
  return { ...f, announce, writes };
}

test('startup enables a new root once with the creation signal', async t => {
  const f = await creationFixture(t);
  assert.equal(f.ctx.agentTeams.isEnabled(f.standalone), false);
  await f.announce(f.standalone);
  assert.deepEqual(f.writes, [[f.standalone, true, t.signal]]);
  assert.equal(f.ctx.agentTeams.isEnabled(f.standalone), true);
});

test('startup treats an ordinary fork as a root, ignoring inherited mode events', async t => {
  const f = await creationFixture(t);
  Object.assign(f.standalone.session.header, { parentSession: f.root.id, isSeeded: true });
  f.standalone.session.ownEvents = () => [];
  await f.announce(f.standalone);
  assert.deepEqual(f.writes, [[f.standalone, true, t.signal]]);
});

test('resume never enables a historical session even without a recorded choice', async t => {
  const f = await creationFixture(t);
  await f.announce(f.standalone, 'resume');
  assert.deepEqual(f.writes, []);
});

test('startup preserves an explicit team/mode selection made during setup, including false', async t => {
  const f = await creationFixture(t);
  for (const agent of [f.standalone, f.root]) {
    const enabled = f.ctx.agentTeams.isEnabled(agent);
    agent.session.ownEvents = () => [{ type: 'team/mode', data: { enabled } }];
    await f.announce(agent);
  }
  assert.deepEqual(f.writes, []);
});

test('startup skips subagents even when their root has Team mode off', async t => {
  const f = await creationFixture(t);
  f.setTeamMode(f.root, false);
  await f.announce(f.worker);
  assert.deepEqual(f.writes, []);
});

test('startup does not rewrite an already enabled root', async t => {
  const f = await creationFixture(t);
  await f.announce(f.root);
  assert.deepEqual(f.writes, []);
});

test('volatile defaultTeamEnabled affects only subsequent creations without remounting management', async t => {
  assert.equal(Config.shape.defaultTeamEnabled._volatile, true);
  let enabled = true;
  const f = await creationFixture(t, Config({ defaultTeamEnabled: { get: () => enabled } }));
  const management = f.board.board.mgmt;
  await f.announce(f.standalone);
  enabled = false;
  f.events.emit('loader/volatile-update', [['defaultTeamEnabled']]);
  const next = f.attach('next');
  await f.announce(next);
  assert.deepEqual(f.writes, [[f.standalone, true, t.signal]]);
  assert.equal(f.ctx.agentTeams.isEnabled(f.standalone), true);
  assert.equal(f.ctx.agentTeams.isEnabled(next), false);
  assert.equal(f.board.board.mgmt, management);
});

test('single-row live volatile toggles cleanly enable/disable management and unifiedBoardMessaging without disturbing teamBoard', async t => {
  let unified = true;
  let mgmt = true;
  const cfg = Config({
    unifiedBoardMessaging: { get: () => unified },
    managementEnabled: { get: () => mgmt },
  });
  const f = await mount(t, memoryStorage(), cfg);
  const watch = f.board.watch(rootRequest, t.signal);
  assert.equal((await watch.next()).value.isTeam, true);

  // Initially both board (4 tools) and management (4 tools) are mounted for Lead
  assert.deepEqual(f.visibleTools(f.root).map(d => d.name).sort(), [
    'board_post', 'board_read', 'team_coordination_mode', 'team_hierarchy_status',
    'team_member_model', 'team_progress_read', 'team_progress_update', 'team_roles',
  ]);
  assert.equal(f.storageDomain.isOpen('local_team_roles'), true);
  assert.equal(f.commands.size, 3);
  assert.ok(f.checkGuards(f.root, 'wait_agent'));
  assert.ok(f.checkGuards(f.root, 'send_message'));
  assert.ok([...f.root.restrictions].some(r => r.deny.includes('wait_agent')));
  assert.ok([...f.root.restrictions].some(r => r.deny.includes('send_message')));

  // Toggle managementEnabled OFF via loader/volatile-update -> management unmounts cleanly, teamBoard stays live!
  mgmt = false;
  f.events.emit('loader/volatile-update', [['managementEnabled']]);
  await f.board.board.mgmtChain;
  assert.equal(f.storageDomain.isOpen('local_team_roles'), false);
  assert.equal(f.storageDomain.isOpen('local_team_board'), true);
  assert.deepEqual(f.visibleTools(f.root).map(d => d.name).sort(), [
    'board_post', 'board_read', 'team_progress_read', 'team_progress_update',
  ]);
  assert.equal(f.commands.size, 0);
  assert.equal(f.promptSections.has('local:team-only'), false);
  assert.equal(f.promptContexts.has('local:team-role'), false);
  assert.equal(f.checkGuards(f.root, 'wait_agent'), undefined);
  assert.equal([...f.root.restrictions].some(r => r.deny.includes('wait_agent')), false);
  assert.ok([...f.root.restrictions].some(r => r.deny.includes('send_message')));

  // TeamBoard & existing watch stream continue working uninterrupted!
  const posted = await f.tool(f.worker, 'board_post', { message: 'Still live with management off' });
  assert.equal(posted.post.seq, 1);
  const frame = await watch.next();
  assert.equal(frame.value.posts[0].text, 'Still live with management off');

  // Toggle unifiedBoardMessaging OFF via loader/volatile-update -> send_message restriction lifts immediately!
  unified = false;
  f.events.emit('loader/volatile-update', [['unifiedBoardMessaging']]);
  assert.equal(f.checkGuards(f.root, 'send_message'), undefined);
  assert.equal(f.root.restrictions.size, 0);

  // Toggle both back ON -> cleanly remounts management & restores send_message restriction
  mgmt = true;
  unified = true;
  f.events.emit('loader/volatile-update', [['managementEnabled'], ['unifiedBoardMessaging']]);
  await f.board.board.mgmtChain;
  assert.equal(f.storageDomain.isOpen('local_team_roles'), true);
  assert.equal(f.visibleTools(f.root).length, 8);
  assert.equal(f.commands.size, 3);
  assert.ok(f.checkGuards(f.root, 'wait_agent'));
  assert.ok(f.checkGuards(f.root, 'send_message'));
  await watch.return();

  // Booting with managementEnabled: false never opens local_team_roles
  const boardOnly = await mount(t, memoryStorage(), Config({ managementEnabled: { get: () => false } }));
  assert.equal(boardOnly.storageDomain.isOpen('local_team_board'), true);
  assert.equal(boardOnly.storageDomain.isOpen('local_team_roles'), false);
  assert.equal(boardOnly.visibleTools(boardOnly.root).length, 4);
});

test('Board mounts its Typert contribution, exposes nested members with parentId and accurate idle status, and persists across reopen', async t => {
  const first = await mount(t);
  assert.deepEqual([...first.registered], [contribution]);
  const snap = await first.board.snapshot(memberRequest);
  assert.equal(snap.leadSessionId, 'root');
  assert.deepEqual(snap.tasks, [{ id: 'task-1', revision: 1, subject: 'Test Board', description: '', status: 'pending',
    blockedBy: [], writeScopes: [], ready: true, writeScopeWarnings: [], archived: false }]);
  const helperRow = snap.members.find(m => m.id === 'helper-id');
  assert.deepEqual(helperRow, { id: 'helper-id', name: 'worker/helper', role: 'teammate', status: 'inactive', parentId: 'worker-id', description: 'Nested helper' });
  await first.tool(first.worker, 'board_post', { message: 'First note' });
  await first.tool(first.root, 'team_progress_update', { title: 'Initial overview', expectedRevision: 0 });
  const progress = await first.tool(first.worker, 'team_progress_read');
  const current = await first.board.snapshot(memberRequest);
  assert.deepEqual(progress, { overview: current.overview, latestBoardSeq: 1, members: current.members, tasks: current.tasks });
  assert.deepEqual((await first.board.snapshot({ sessionId: first.other.id })).posts, []);
  await first.close();
  assert.equal(first.storageDomain.isOpen('local_team_board'), false);
  assert.equal(first.storageDomain.isOpen('local_team_roles'), false);
  assert.equal(first.registered.size, 0);
  assert.equal(first.includedSources.length, 0);
  assert.equal(first.worker.restrictions.size, 0);
  const second = await mount(t, first.storageDomain);
  const reloaded = await second.board.snapshot(rootRequest);
  assert.deepEqual(reloaded.posts.map(p => [p.seq, p.author, p.text]), [[1, 'worker', 'First note']]);
  assert.equal(reloaded.overview.title, 'Initial overview');
  assert.equal(reloaded.overview.revision, 1);
  const { post: next } = await second.tool(second.root, 'board_post', { message: 'After reopen' });
  assert.equal(next.seq, 2);
});

test('Board posts deliver by SessionId via ctx.subagents.sendMessage (including nested slash targets) and failures stay visible', async t => {
  const { board, root, worker, sent, steered, tool } = await mount(t);
  const brief = await tool(root, 'board_post', { kind: 'brief', message: 'Public note' });
  assert.equal(brief.post.kind, 'brief');
  assert.deepEqual(sent, []);
  const report = await tool(worker, 'board_post', { message: '@all @lead @worker/helper @unknown\nHandoff', mentions: ['lead', 'worker'] });
  assert.deepEqual(report.delivered.sort(), ['lead', 'worker/helper']);
  assert.deepEqual([...report.skipped].sort(), ['flaky', 'unknown', 'worker']);
  assert.deepEqual(sent.map(row => [row.from, row.targetId]), [['worker-id', 'root'], ['worker-id', 'helper-id'], ['worker-id', 'flaky-id']]);
  assert.match(sent[0].text, /^\[Discussion Board #2 \| @worker -> @lead, @worker\/helper, @flaky\]\n@all @lead @worker\/helper @unknown\nHandoff$/);
  const visible = (await board.snapshot(rootRequest)).posts.at(-1);
  assert.deepEqual(visible.deliveries.map(d => [d.target, d.status]), [['lead', 'delivered'], ['worker/helper', 'delivered'], ['flaky', 'failed']]);
  assert.doesNotMatch(JSON.stringify(visible), /private delivery error/);
  await board.postUserMessage({ ...memberRequest, message: 'Owner note' });
  assert.equal(steered.length, 1);
  assert.equal(steered[0].id, 'root');
  assert.match(steered[0].message.content[0].text, /@user -> @lead/);
  await board.postUserMessage({ ...rootRequest, message: '@worker/helper Direct from owner' });
  assert.equal(sent.at(-1).from, 'root');
  assert.equal(sent.at(-1).targetId, 'helper-id');
  await board.postUserMessage({ ...rootRequest, message: '@lead @worker quiet note', notify: false });
  assert.equal(steered.length, 1);
  assert.equal(sent.length, 4);
});

test('unifiedBoardMessaging hides and guards send_message ONLY in Team mode and lifts cleanly on team/mode OFF', async t => {
  const { root, worker, standalone, checkGuards, visibleTools, setTeamMode } = await mount(t);
  assert.ok(checkGuards(root, 'send_message'));
  assert.ok(checkGuards(worker, 'send_message'));
  assert.equal(checkGuards(standalone, 'send_message'), undefined);
  assert.ok([...root.restrictions].some(r => r.deny.includes('send_message')));
  assert.ok([...worker.restrictions].some(r => r.deny.includes('send_message')));
  assert.equal(standalone.restrictions.size, 0);
  assert.equal(visibleTools(standalone).length, 0);
  assert.equal(visibleTools(root).length, 8);

  setTeamMode(root, false);
  assert.equal(checkGuards(root, 'send_message'), undefined);
  assert.equal(checkGuards(worker, 'send_message'), undefined);
  assert.equal(root.restrictions.size, 0);
  assert.equal(worker.restrictions.size, 0);
  assert.equal(visibleTools(root).length, 0);
  assert.ok(checkGuards(root, 'board_post'));

  setTeamMode(root, true);
  assert.ok(checkGuards(root, 'send_message'));
  assert.ok([...root.restrictions].some(r => r.deny.includes('send_message')));
  assert.equal(visibleTools(root).length, 8);

  const open = await mount(t, memoryStorage(), Config({ unifiedBoardMessaging: { get: () => false }, managementEnabled: { get: () => false } }));
  assert.equal(open.checkGuards(open.root, 'send_message'), undefined);
  assert.equal(open.root.restrictions.size, 0);
});

test('successful subagent and subagent_fork outcomes log one brief per continuable child (depth 1 and 2)', { timeout: 2_000 }, async t => {
  const { board, root, worker, standalone, events, attach, sent, steered, warnings } = await mount(t);
  function result(name, args, value, agent = root, isError = false) {
    events.emit('tools/result', { agent, name, arguments: args }, { value, isError });
  }
  const oneShot = attach('oneshot-id', { parent: root, path: 'oneshot', mode: 'one-shot' });
  result('subagent', { prompt: 'Errored spawn' }, { kind: 'activation', name: 'worker' }, root, true);
  result('subagent', { prompt: 'Non-team spawn' }, { kind: 'activation', name: 'worker' }, standalone, false);
  result('subagent', { prompt: 'One-shot task' }, { kind: 'activation', name: oneShot.id }, root, false);
  await delay(20);
  assert.deepEqual((await board.snapshot(rootRequest)).posts, []);

  result('subagent', { prompt: 'Implement the tests' }, { kind: 'activation', name: 'worker' }, root);
  result('subagent', { prompt: 'Implement the tests' }, { kind: 'activation', name: 'worker' }, root);
  result('subagent_fork', { prompt: 'Verify nested output' }, { kind: 'activation', name: 'worker/helper' }, worker);
  await delay(30);
  assert.deepEqual((await board.snapshot(rootRequest)).posts.map(p => [p.seq, p.author, p.kind, p.text, p.mentions, p.deliveries]), [
    [1, 'lead', 'brief', 'Implement the tests', ['worker'], []],
    [2, 'worker', 'brief', 'Verify nested output', ['worker/helper'], []],
  ]);
  assert.deepEqual([...sent, ...steered, ...warnings], []);
});

test('only owner-answer peers write; Lead and teammate progress obey CAS; interruptMember calls ctx.subagents.interrupt', async t => {
  const { board, ctx, worker, root, tool, interrupted } = await mount(t);
  const patch = { ...memberRequest, title: 'Owner title', groups: [group], expectedRevision: 0 };
  const postReq = { ...memberRequest, message: 'Unauthorised write' };
  const interrupt = { ...memberRequest, target: 'worker' };
  const forbidden = { code: 'team-board/forbidden' };
  ctx.invocation.peer = { principal: { kind: 'guest' }, interactions: 'answer' };
  await assert.rejects(async () => board.snapshot(memberRequest), forbidden);
  await assert.rejects(async () => board.postUserMessage(postReq), forbidden);
  ctx.invocation.peer = { ...owner, interactions: 'observe' };
  assert.equal((await board.snapshot(memberRequest)).writable, false);
  await assert.rejects(async () => board.updateOverview(patch), forbidden);
  await assert.rejects(async () => board.interruptMember(interrupt), forbidden);
  ctx.invocation.peer = owner;
  await assert.rejects(async () => tool(worker, 'team_progress_update', { goal: 'not Lead' }), /[Ll]ead/);
  const attempts = await Promise.allSettled([board.updateOverview(patch), board.updateOverview({ ...patch, title: 'Racing title' })]);
  assert.equal(attempts.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(attempts.find(result => result.status === 'rejected').reason.code, 'team-board/revision-conflict');
  const overview = await tool(worker, 'team_progress_update', { expectedRevision: 1,
    groupUpdate: { id: 'docs', status: 'done' }, milestone: { text: 'Evidence recorded', groupId: 'docs' } });
  assert.equal(overview.revision, 2);
  assert.equal(overview.groups[0].status, 'done');
  assert.equal(overview.milestones[0].author, 'worker');
  assert.equal((await board.snapshot(rootRequest)).tasks[0].status, 'pending');
  assert.deepEqual((await board.snapshot(rootRequest)).posts, []);
  await assert.rejects(async () => board.interruptMember({ ...interrupt, target: 'lead' }), /[Ll]ead/);
  const watch = board.watch(memberRequest, t.signal);
  assert.equal((await watch.next()).done, false);
  await assert.rejects(board.interruptMember(interrupt), { code: 'team-board/member-not-running' });
  worker.status = 'running';
  await board.interruptMember(interrupt);
  assert.deepEqual(interrupted, [{ targetSessionId: 'worker-id', authority: { kind: 'user' } }]);
  assert.equal(await Promise.race([watch.next().then(frame => frame.done), delay(1000, 'missing invalidation', { ref: false })]), false);
  await watch.return();
});

test('watch projects live session/approval events, team/mode toggle OFF->ON, and aborts cleanly', { timeout: 2_000 }, async t => {
  const { board, worker, standalone, root, events, setTeamMode } = await mount(t);
  const cancel = new AbortController();
  t.after(() => cancel.abort());
  const watch = board.watch(rootRequest, cancel.signal);
  const event = (type, data, session = worker.session) => events.emit('session/event', session, { type, data, time: 100 });
  const read = async () => {
    const frame = await watch.next();
    assert.equal(frame.done, false);
    return frame.value;
  };
  assert.equal((await read()).activity[worker.id].running, false);
  event('approval/asked', { id: 'wrong-session' }, { id: worker.id });
  event('approval/asked', { id: 'not-team' }, standalone.session);
  event('turn/start');
  const started = await read();
  assert.equal(started.activity[worker.id].running, true);
  assert.equal(started.activity[worker.id].waitingApproval, false);
  assert.equal(started.activity[standalone.id], undefined);
  event('tool/call', { callId: 'call-1', name: 'example', arguments: 'private marker' });
  event('approval/asked', { id: 'approval-1', reason: 'private marker' });
  const blocked = await read();
  assert.equal(blocked.activity[worker.id].waitingApproval, true);
  assert.equal(blocked.activity[worker.id].pendingTool, 'example');
  assert.doesNotMatch(JSON.stringify(blocked), /private marker/);
  event('approval/decided', { id: 'approval-1' });
  event('tool/result', { message: { toolCallId: 'call-1', content: 'private marker' } });
  const resolved = await read();
  assert.equal(resolved.activity[worker.id].waitingApproval, false);
  assert.equal(resolved.activity[worker.id].pendingTool, null);
  event('turn/end');
  assert.equal((await read()).activity[worker.id].running, false);
  setTeamMode(root, false);
  assert.equal((await read()).isTeam, false);
  setTeamMode(root, true);
  assert.equal((await read()).isTeam, true);
  const pending = watch.next();
  cancel.abort();
  assert.equal((await pending).done, true);
});

test('watch coalesces changes over 100 ms and invalidates a detached member session', { timeout: 2_000 }, async t => {
  const { board, worker, root, events, registry } = await mount(t);
  const cancel = new AbortController();
  t.after(() => cancel.abort());
  const watch = board.watch(memberRequest, cancel.signal);
  assert.equal((await watch.next()).value.isTeam, true);
  const next = watch.next();
  const startedAt = performance.now();
  events.emit('session/event', worker.session, { type: 'turn/start', data: { turn: 1 }, time: 100 });
  events.emit('session/event', worker.session, { type: 'approval/asked', data: { id: 'a' }, time: 150 });
  assert.equal((await next).value.activity[worker.id].waitingApproval, true);
  assert.ok(performance.now() - startedAt >= 90, 'the burst must use the 100 ms coalescing window');
  const afterBurst = watch.next();
  assert.equal(await Promise.race([afterBurst, delay(125, 'no extra frame')]), 'no extra frame');
  registry.delete(worker.id);
  events.emit('agent/disposed', { agent: worker });
  const detached = await afterBurst;
  assert.equal(detached.value.isTeam, false);
  assert.deepEqual(detached.value.activity, {});
  const waiting = watch.next();
  assert.equal(await Promise.race([waiting, delay(125, 'still subscribed')]), 'still subscribed');
  cancel.abort();
  assert.equal((await waiting).done, true);
  const rootFrame = await board.snapshot({ sessionId: root.id });
  assert.equal(rootFrame.activity[worker.id]?.waitingApproval ?? false, false);
});

test('cold root, depth-1, depth-2 members and legacy 0.2.3 cold boards resolve without resuming an Agent', async t => {
  const storage = memoryStorage();
  storage.seed('posts', legacyRoot.sessionId, [{ ...post, id: 'legacy-post', seq: 1 }]);
  const { board, coldTasks, observed, released, resolved, registry } = await mount(t, storage);
  const root = await board.snapshot(coldRoot);
  const worker = await board.snapshot(coldWorker);
  const nested = await board.snapshot(coldHelper);
  assert.equal(root.isTeam, true);
  assert.equal(root.writable, true);
  assert.equal(root.teamId, coldRoot.sessionId);
  assert.equal(root.leadSessionId, coldRoot.sessionId);
  assert.deepEqual(worker, root);
  assert.deepEqual(nested, root);
  assert.deepEqual(root.tasks, coldTasks.map(({ ownerId, ...rest }) => ({ ...rest, archived: false })));
  assert.deepEqual(root.members.map(({ id, name, parentId, status }) => [id, name, parentId, status]), [
    [coldRoot.sessionId, 'lead', undefined, 'inactive'],
    [coldWorker.sessionId, 'cold-worker', coldRoot.sessionId, 'inactive'],
    [coldHelper.sessionId, 'cold-worker/helper', coldWorker.sessionId, 'inactive'],
  ]);
  assert.equal(root.activity[coldWorker.sessionId].running, false);
  assert.deepEqual(await board.snapshot(coldChild), emptySnapshot, 'non-catalog child cannot claim the Team');
  await assert.rejects(board.postUserMessage({ ...coldChild, message: 'Do not cross the roster boundary' }), { code: 'team-board/unavailable' });
  const legacySnap = await board.snapshot(legacyRoot);
  assert.equal(legacySnap.isTeam, true);
  assert.equal(legacySnap.posts[0].id, 'legacy-post');
  assert.ok(observed.includes(coldHelper.sessionId));
  assert.deepEqual([...released].sort(), [...observed].sort());
  assert.deepEqual(resolved, []);
  assert.equal(registry.has(coldRoot.sessionId), false);
});

test('cold overview and announcement persist without a wake; interrupt does not restore the member', async t => {
  const { board, storageDomain, close, resolved, registry, steered, sent, interrupted } = await mount(t);
  const update = await board.updateOverview({ ...coldWorker, goal: 'Cold goal', expectedRevision: 0 });
  assert.equal(update.overview.revision, 1);
  await assert.rejects(board.updateOverview({ ...coldRoot, goal: 'Stale cold goal', expectedRevision: 0 }), { code: 'team-board/revision-conflict' });
  const posted = await board.postUserMessage({ ...coldRoot, message: '@lead Cold announcement', notify: false });
  assert.deepEqual(posted.posts.map(({ seq, mentions, deliveries }) => [seq, mentions, deliveries]), [[1, [], []]]);
  await assert.rejects(async () => board.interruptMember({ ...coldWorker, target: 'cold-worker' }), { code: 'team-board/member-not-running' });
  assert.deepEqual([...resolved, ...steered, ...sent, ...interrupted], []);
  assert.equal(registry.has(coldRoot.sessionId), false);
  await close();
  const reopened = await mount(t, storageDomain);
  const snapshot = await reopened.board.snapshot(coldWorker);
  assert.equal(snapshot.overview.goal, 'Cold goal');
  assert.equal(snapshot.posts[0].text, '@lead Cold announcement');
  assert.deepEqual(reopened.resolved, []);
});

test('a notifying cold post resumes exactly the Lead and records accepted delivery', async t => {
  const { board, resolved, steered, sent } = await mount(t);
  const snapshot = await board.postUserMessage({ ...coldWorker, message: '@lead Please see this update', notify: true });
  assert.deepEqual(resolved, [coldRoot.sessionId]);
  assert.deepEqual(snapshot.posts[0].deliveries, [{ target: 'lead', status: 'delivered' }]);
  assert.equal(steered.length, 1);
  assert.equal(steered[0].id, coldRoot.sessionId);
  assert.match(steered[0].message.content[0].text, /^\[Discussion Board #1 \| @user -> @lead\]/);
  assert.deepEqual(sent, []);
});

test('an empty watch upgrades on Agent creation and abort stops invalidations', { timeout: 2_000 }, async t => {
  const { board, attach, events, observed, resolved } = await mount(t);
  const request = { sessionId: 'not-mounted-yet' };
  const cancel = new AbortController();
  t.after(() => cancel.abort());
  const watch = board.watch(request, cancel.signal);
  assert.deepEqual(await watch.next(), { done: false, value: emptySnapshot });
  const firstChange = watch.next();
  const root = attach(request.sessionId, { enabled: true });
  const upgraded = await firstChange;
  assert.equal(upgraded.done, false);
  assert.equal(upgraded.value.leadSessionId, request.sessionId);
  assert.equal(upgraded.value.isTeam, true);
  const waiting = watch.next();
  cancel.abort();
  assert.equal((await waiting).done, true);
  const callsAfterAbort = observed.length;
  events.emit('session/event', root.session, { type: 'turn/start', data: { turn: 1 }, time: 100 });
  assert.equal((await watch.next()).done, true);
  assert.equal(observed.length, callsAfterAbort);
  assert.deepEqual(resolved, []);
});

test('non-Team sessions have no scoped tools, empty prompt context, empty snapshots, and no write authority', { timeout: 2_000 }, async t => {
  const { board, worker, standalone, visibleTools, promptContexts } = await mount(t);
  assert.equal(visibleTools(standalone).length, 0);
  const prompt = promptContexts.get('local:team-board');
  assert.deepEqual([prompt.required, prompt.interpolate, prompt.order], [true, false, 976]);
  assert.equal(prompt.text({ agent: standalone }), '');
  assert.match(prompt.text({ agent: worker }), /Swarm discussion board:/);
  const request = { sessionId: standalone.id };
  assert.deepEqual(await board.snapshot(request), emptySnapshot);
  const cancel = new AbortController();
  t.after(() => cancel.abort());
  const watch = board.watch(request, cancel.signal);
  assert.deepEqual(await watch.next(), { done: false, value: emptySnapshot });
  const waiting = watch.next();
  assert.equal(await Promise.race([waiting, delay(125, 'still subscribed')]), 'still subscribed');
  cancel.abort();
  assert.equal((await waiting).done, true);
  for (const write of [
    () => board.postUserMessage({ ...request, message: 'no' }),
    () => board.updateOverview({ ...request, title: 'no', expectedRevision: 0 }),
    () => board.interruptMember({ ...request, target: 'worker' }),
  ]) {
    await assert.rejects(async () => write(), /[Tt]eam/);
  }
});

const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+nmZ0AAAAASUVORK5CYII=', 'base64');
const gifBytes = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
const pngName = 'evidence.png';
const imageNotFound = { code: 'team-board/image-not-found' };

async function imageWorkspace(t, agent) {
  const scratch = await mkdtempDisposable(join(tmpdir(), 'team-board-images-'));
  t.after(() => scratch.remove());
  const cwd = join(scratch.path, 'workspace');
  await mkdir(cwd);
  await writeFile(join(cwd, pngName), pngBytes);
  agent.session.header = { ...agent.session.header, cwd };
  return { cwd, outside: join(scratch.path, 'outside.png') };
}

function imageInput(fields = {}) { return { path: pngName, ...fields }; }

function assertImageMetadataOnly(value, workspace) {
  const wire = JSON.stringify(value);
  assert.ok(!wire.includes(workspace));
  assert.ok(!wire.includes(pngBytes.toString('base64')));
  assert.doesNotMatch(wire, /"(?:path|dataBase64)":/);
}

test('a teammate can publish a visual snapshot; its bytes survive source replacement, cold lookup, and reload', async t => {
  const { board, root, worker, other, ctx, tool, storageDomain, close } = await mount(t);
  const { cwd } = await imageWorkspace(t, worker);
  await tool(root, 'team_progress_update', { groups: [group], expectedRevision: 0 });
  const overview = await tool(worker, 'team_progress_update', {
    snapshot: imageInput({ caption: 'Durable proof', groupId: 'docs' }), expectedRevision: 1,
  });
  const [image] = overview.snapshots;
  assert.equal(overview.revision, 2);
  assert.deepEqual({ ...image, id: '<generated>', time: '<generated>' }, {
    id: '<generated>', time: '<generated>', author: 'worker', seq: 1, groupId: 'docs',
    mediaType: 'image/png', filename: pngName, caption: 'Durable proof', bytes: pngBytes.length,
  });
  assert.match(image.id, /^[0-9a-f-]{36}$/i);
  assert.deepEqual(storageDomain.keys('images'), [`root--${image.id}`]);
  assertImageMetadataOnly(await board.snapshot(memberRequest), cwd);
  assertImageMetadataOnly(await tool(worker, 'team_progress_read'), cwd);
  const request = { ...memberRequest, imageId: image.id };
  const expected = { id: image.id, filename: pngName, mediaType: 'image/png', bytes: pngBytes.length, dataBase64: pngBytes.toString('base64') };
  ctx.invocation.peer = { ...owner, interactions: 'observe' };
  assert.deepEqual(await board.readImage(request), expected);
  ctx.invocation.peer = { principal: { kind: 'guest' }, interactions: 'answer' };
  await assert.rejects(board.readImage(request), { code: 'team-board/forbidden' });
  ctx.invocation.peer = owner;
  await assert.rejects(board.readImage({ sessionId: other.id, imageId: image.id }), imageNotFound);
  await assert.rejects(board.readImage({ ...rootRequest, imageId: '11111111-1111-4111-8111-111111111111' }), imageNotFound);
  await writeFile(join(cwd, pngName), gifBytes);
  await close();
  const reopened = await mount(t, storageDomain);
  for (const id of [root.id, worker.id]) reopened.registry.delete(id);
  reopened.records.set(root.id, { header: { id: root.id }, agentTeam: { enabled: true, tasks: [] } });
  reopened.records.set(worker.id, { header: { id: worker.id, origin: 'subagent', parentSession: root.id } });
  assert.deepEqual(await reopened.board.readImage(request), expected);
  assert.deepEqual(reopened.resolved, []);
  assert.deepEqual((await reopened.board.snapshot(rootRequest)).overview.snapshots, [image]);
});

test('workspace JPEG and WebP reach both image tools while the initial watch carries only metadata', async t => {
  const { board, worker, tool } = await mount(t);
  const { cwd } = await imageWorkspace(t, worker);
  const cases = [
    ['evidence.jpeg', 'image/jpeg', '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAAf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AH//Z'],
    ['evidence.webp', 'image/webp', 'UklGRiQAAABXRUJQVlA4IBgAAABQAQCdASoBAAEAAUAmJaQABHQAAP4AAAA='],
  ];
  for (const [filename, , data] of cases) await writeFile(join(cwd, filename), Buffer.from(data, 'base64'));
  const posted = await tool(worker, 'board_post', { message: 'Two raster formats', images: [
    { path: join(cwd, cases[0][0]) }, { path: cases[1][0] },
  ] });
  const progress = await tool(worker, 'team_progress_update', { snapshot: { path: cases[0][0] } });
  const latest = await tool(worker, 'team_progress_update', { snapshot: { path: join(cwd, cases[1][0]) } });
  for (const [index, [filename, mediaType, dataBase64]] of cases.entries()) {
    const bytes = Buffer.from(dataBase64, 'base64').length;
    for (const image of [posted.post.images[index], [progress, latest][index].snapshots.at(-1)]) {
      assert.deepEqual([image.filename, image.mediaType, image.bytes], [filename, mediaType, bytes]);
      assert.deepEqual(await board.readImage({ ...rootRequest, imageId: image.id }), { id: image.id, filename, mediaType, dataBase64, bytes });
    }
  }
  const watch = board.watch(memberRequest, t.signal);
  try {
    const { value: frame, done } = await watch.next();
    assert.equal(done, false);
    assert.deepEqual(frame.posts[0].images, posted.post.images);
    assert.deepEqual(frame.overview.snapshots, latest.snapshots);
    assertImageMetadataOnly(frame, cwd);
    for (const [, , data] of cases) assert.ok(!JSON.stringify(frame).includes(data));
  } finally {
    await watch.return();
  }
});

test('image ingestion rejects unsafe, oversized, mismatched and invalid grouped input without partial writes', async t => {
  const { board, worker, tool, storageDomain } = await mount(t);
  const { cwd, outside } = await imageWorkspace(t, worker);
  await Promise.all([
    writeFile(outside, pngBytes), writeFile(join(cwd, 'empty.png'), ''),
    writeFile(join(cwd, 'too-big.png'), Buffer.concat([pngBytes, Buffer.alloc(4_194_305 - pngBytes.length)])),
    writeFile(join(cwd, 'wrong-magic.png'), gifBytes), writeFile(join(cwd, 'forged.png'), '<html>not a PNG</html>'),
    writeFile(join(cwd, 'valid-bytes.svg'), pngBytes), writeFile(join(cwd, 'actual.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>'),
    writeFile(join(cwd, 'valid-bytes.html'), pngBytes), symlink(outside, join(cwd, 'escape.png')), mkdir(join(cwd, 'directory.png')),
  ]);
  const rejectedInputs = [
    ...[outside, '../outside.png', 'escape.png', 'empty.png', 'too-big.png', 'missing.png', 'wrong-magic.png',
      'forged.png', 'valid-bytes.svg', 'actual.svg', 'valid-bytes.html', 'directory.png'].map(path => ({ path })),
    imageInput({ groupId: 'no-such-group' }),
  ];
  const before = await board.snapshot(rootRequest);
  for (const snapshot of rejectedInputs) {
    await assert.rejects(async () => tool(worker, 'team_progress_update', { snapshot }), undefined, snapshot.path);
    assert.deepEqual(storageDomain.keys('images'), [], `no bytes stored for ${snapshot.path}`);
  }
  await assert.rejects(async () => tool(worker, 'board_post', { message: '@lead invalid batch', images: [imageInput(), { path: 'wrong-magic.png' }] }));
  await assert.rejects(async () => tool(worker, 'board_post', { message: 'too many', images: Array.from({ length: 5 }, () => imageInput()) }));
  assert.deepEqual(await board.snapshot(rootRequest), before);
  assert.deepEqual(storageDomain.keys('images'), []);
});

test('legacy records reopen; post images pin their bytes in both lists until both retention limits evict them', async t => {
  const storage = memoryStorage();
  const legacy = { ...post, id: 'legacy-no-images', seq: 1 };
  const legacyOverview = emptyBoard().overview;
  delete legacyOverview.snapshots;
  storage.seed('posts', rootRequest.sessionId, [legacy]);
  storage.seed('overviews', rootRequest.sessionId, legacyOverview);
  const { board, worker, tool } = await mount(t, storage);
  const { cwd } = await imageWorkspace(t, worker);
  assert.deepEqual((await board.snapshot(rootRequest)).posts, [legacy]);
  const first = await tool(worker, 'board_post', { message: 'Visual evidence', images: [imageInput({ caption: 'Same bytes' }), imageInput()] });
  const [both, duplicate] = first.post.images;
  assert.notEqual(both.id, duplicate.id);
  const expectedId = { ...rootRequest, imageId: both.id };
  const firstFrame = await board.snapshot(rootRequest);
  assert.equal(firstFrame.posts[1].seq, 2);
  assert.equal(firstFrame.overview.revision, 1);
  assert.deepEqual(firstFrame.overview.snapshots.map(({ id, postSeq }) => [id, postSeq]), [[both.id, 2], [duplicate.id, 2]]);
  assertImageMetadataOnly(firstFrame, cwd);
  assertImageMetadataOnly(await tool(worker, 'board_read'), cwd);
  const visualOnly = await tool(worker, 'team_progress_update', { snapshot: imageInput() });
  const snapshotOnlyId = visualOnly.snapshots.at(-1).id;
  for (let i = 0; i < 40; i++) await tool(worker, 'team_progress_update', { snapshot: imageInput() });
  const visualsEvicted = await board.snapshot(rootRequest);
  assert.equal(visualsEvicted.overview.snapshots.length, 40);
  assert.ok(!visualsEvicted.overview.snapshots.some(row => row.id === both.id));
  assert.deepEqual(visualsEvicted.posts[1].images, [both, duplicate]);
  assert.equal((await board.readImage(expectedId)).dataBase64, pngBytes.toString('base64'));
  assert.ok(storage.keys('images').includes(`root--${both.id}`));
  assert.ok(!storage.keys('images').includes(`root--${snapshotOnlyId}`));
  await assert.rejects(board.readImage({ ...rootRequest, imageId: snapshotOnlyId }), imageNotFound);
  for (let i = 0; i < 499; i++) await tool(worker, 'board_post', { message: `Text only ${i}` });
  assert.equal((await board.snapshot(rootRequest)).posts[0].seq, 2);
  assert.equal((await board.readImage(expectedId)).id, both.id);
  await tool(worker, 'board_post', { message: 'Evict the last post reference' });
  const retained = await board.snapshot(rootRequest);
  assert.equal(retained.posts.length, 500);
  assert.equal(retained.posts[0].seq, 3);
  assert.equal(storage.keys('images').length, 40);
  await assert.rejects(board.readImage(expectedId), imageNotFound);
  await assert.rejects(board.readImage({ ...rootRequest, imageId: duplicate.id }), imageNotFound);
});

test('an image remains readable when its post is evicted before its visual snapshot', async t => {
  const { board, worker, tool, storageDomain } = await mount(t);
  await imageWorkspace(t, worker);
  const attached = await tool(worker, 'board_post', { message: 'Pin by either reference', images: [imageInput()] });
  const imageId = attached.post.images[0].id;
  const request = { ...rootRequest, imageId };
  for (let i = 0; i < 500; i++) await tool(worker, 'board_post', { message: `Advance post window ${i}` });
  const frame = await board.snapshot(rootRequest);
  assert.equal(frame.posts[0].seq, 2);
  assert.ok(frame.overview.snapshots.some(snapshot => snapshot.id === imageId));
  assert.equal((await board.readImage(request)).id, imageId);
  for (let i = 0; i < 40; i++) await tool(worker, 'team_progress_update', { snapshot: imageInput() });
  assert.equal(storageDomain.keys('images').length, 40);
  await assert.rejects(board.readImage(request), imageNotFound);
});
