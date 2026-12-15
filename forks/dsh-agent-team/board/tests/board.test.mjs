import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtempDisposable, symlink, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setImmediate, setTimeout as delay } from 'node:timers/promises';
import { FORK_TEAM_CAPABILITY } from '../../management/fork-capability.js';
import { contribution, imageDataSchema, remoteContribution, requests, snapshotSchema } from '../contract.js';
import { emptyBoard, parseMentions, appendPost, updateOverview, readPosts, createActivityTracker } from '../core.js';

const time = '2026-12-03T00:00:00.000Z';
const lead = { author: 'lead', time };
const post = { ...lead, id: 'p', kind: 'discussion', text: 'hello', mentions: [], deliveries: [] };
const group = { id: 'docs', title: 'Docs', status: 'pending', owners: ['writer'], summary: '' };

test('host and remote use identical strict snapshot/request codecs, including stream cancellation', () => {
  const ds = remoteContribution.descriptors;
  assert.equal(ds, contribution.invocations);
  assert.deepEqual(ds.map(d => d.method).sort(), ['interruptMember','postUserMessage','readImage','snapshot','updateOverview','watch']);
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
  const snapshot = { ...emptyBoard(), teamId: 'root', leadSessionId: 'root', isTeam: true, writable: true, members: [], tasks: [], activity: {} };
  assert.deepEqual(snapshotSchema.parse(snapshot), snapshot);
  assert.throws(() => snapshotSchema.parse({ ...snapshot, overview: { ...snapshot.overview, secret: 1 } }));
  assert.throws(() => requests.snapshot.parse({ sessionId: 'root', teamId: 'other' }));
  assert.throws(() => requests.postUserMessage.parse({ sessionId: 'root', message: 'x', author: 'lead' }));
  assert.throws(() => requests.updateOverview.parse({ sessionId: 'root', title: 'new' }));
  assert.throws(() => requests.updateOverview.parse({ sessionId: 'root', groups: Array(33).fill(group), expectedRevision: 0 }));
});

test('mentions resolve once by live target, exclude self, and never match malformed handles or email', () => {
  const members = [{ role: 'lead', name: 'lead' }, { role: 'teammate', name: 'qa-bot' }, { name: 'writer' }, { name: 'bad', status: 'failed' }, { name: 'soon', status: 'provisioning' }];
  assert.deepEqual(parseMentions('@lead @all @qa-bot @all', members, ['qa-bot'], 'writer'), { recipients: ['qa-bot', 'lead'], skipped: [] });
  assert.deepEqual(parseMentions('mail@writer.example @@writer @writer_no @writer- @writerXYZ @bad', members), { recipients: [], skipped: ['bad'] });
  assert.deepEqual(parseMentions('new (public) note', members), { recipients: [], skipped: [] });
  assert.deepEqual(parseMentions('new (public) note', members, [], 'user'), { recipients: [], skipped: [] });
  assert.deepEqual(parseMentions('@2nd-reviewer', [...members, { name: '2nd-reviewer' }]), { recipients: ['2nd-reviewer'], skipped: [] });
  assert.deepEqual(parseMentions('owner note', members, [], null), { recipients: ['lead'], skipped: [] });
  assert.deepEqual(parseMentions('owner note', members, [], null, false), { recipients: [], skipped: [] });
  assert.deepEqual(parseMentions('@unknown', members, ['unknown', 'bad', 'soon', 'writer'], 'writer'), { recipients: [], skipped: ['unknown', 'bad', 'soon', 'writer'] });
  for (const invalid of ['Bad', '@writer']) assert.throws(() => requests.postUserMessage.parse({ sessionId: 'root', message: 'hi', mentions: [invalid] }));
});

test('post log monotonic sequence and retention; exclusive pagination never advances past unseen entries', () => {
  let state = emptyBoard();
  assert.throws(() => appendPost(state,{...post,text:' '}));
  assert.throws(() => appendPost(state,{...post,text:'x'.repeat(16001)}));
  for (let i=1; i<=510; i++) state = appendPost(state,{ ...post, id: `p${i}` });
  assert.equal(state.posts.length,500);
  assert.equal(state.latestBoardSeq,510);
  assert.equal(state.posts[0].seq,11);
  assert.equal(readPosts(state)[0].seq,491);
  assert.deepEqual(readPosts(state,{sinceSeq:11,limit:2}).map(p=>p.seq),[12,13]);
  assert.throws(() => appendPost(state,{...post,id:'p510'}), /Duplicate/);
  for (const limit of [-1,0,51,1.5]) assert.throws(() => readPosts(state,{limit}));
});

test('overview CAS, bounded milestones, validated groups, no partial mutation on failure', () => {
  const initial = emptyBoard();
  let state = updateOverview(initial,{ groups:[group], expectedRevision:0 },lead);
  assert.equal(initial.overview.revision,0);
  assert.throws(() => updateOverview(state,{ goal:'late',expectedRevision:0 },lead),{code:'TEAM_BOARD_REVISION_CONFLICT'});
  assert.throws(() => updateOverview(state,{groups:[group,group]},lead),/Duplicate/);
  assert.throws(() => updateOverview(state,{milestone:{text:'missing',groupId:'wrong'}},lead),/Unknown/);
  assert.throws(() => updateOverview(state,{title:'x'},{author:'writer',time}), /Lead only/);
  assert.throws(() => updateOverview(state,{title:'x'},{author:'user',role:'teammate',time}), /Lead only/);
  assert.equal(updateOverview(state,{title:'x'},{author:'user',role:'owner',time}).overview.title, 'x');
  assert.throws(() => updateOverview(state,{goal:'x'.repeat(2001)},lead));
  assert.throws(() => updateOverview(state,{title:'x'.repeat(121)},lead));
  state = updateOverview(state,{groupUpdate:{id:'docs',status:'done'}},{author:'writer',time});
  for(let i=0; i<104; i++) state = updateOverview(state,{milestone:{text:`entry ${i}`,groupId:'docs'}},{author:'writer',time});
  assert.equal(state.overview.groups[0].status,'done');
  assert.equal(state.overview.milestones.length,100);
  assert.equal(state.overview.milestones[0].seq,5);
  assert.equal(state.overview.milestones.at(-1).seq,104);
  assert.equal(state.latestBoardSeq,0);
});

test('activity follows parallel calls and approvals, filters members, resets on end, leaks no bodies', () => {
  const tracker = createActivityTracker();
  const event = (type,data={}) => tracker.observe('a',{type,data,time:100});
  const view = () => tracker.snapshot(['a']).a;
  event('turn/start');
  for (const id of ['1','2']) { event('tool/call',{callId:id,name:`tool${id}`,arguments:'private'}); event('approval/asked',{id,reason:'private'}); }
  event('tool/result',{message:{toolCallId:'1'}}); event('approval/decided',{id:'1'});
  assert.equal(view().waitingApproval,true); assert.equal(view().pendingTool,'tool2');
  assert.doesNotMatch(JSON.stringify(view()),/private/);
  assert.equal(event('unrelated'),false);
  assert.deepEqual(Object.keys(tracker.snapshot(['b'])),['b']);
  event('turn/end'); assert.equal(view().running,false); assert.equal(view().waitingApproval,false); assert.equal(view().pendingTool,null);
  event('agent/status',{status:'running'}); assert.equal(view().running,true);
  assert.equal(tracker.snapshot(['unseen']).unseen.updatedAt, null);
});

// Keep these source tests runnable without a desktop profile or an installed Typert package.
const protocolStub = `
  export class TypertRemoteService {
    static init = Symbol('init');
    constructor(ctx, name) { this.ctx = ctx; this.serviceName = name; }
  }
  export class RemoteError extends Error {
    constructor(code, message) { super(message); this.code = code; }
  }
`;
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@deepseek-ai/dsh-typert-protocol' && context.parentURL === new URL('../index.js', import.meta.url).href) {
      return { url: `data:text/javascript,${encodeURIComponent(protocolStub)}`, shortCircuit: true };
    }
    return next(specifier, context);
  },
});
const { default: TeamBoard } = await import('../index.js').finally(() => hooks.deregister());
const { TypertRemoteService } = await import(`data:text/javascript,${encodeURIComponent(protocolStub)}`);

function memoryStorage() {
  const tables = new Map();
  let open = false;
  return {
    get active() { return open; },
    keys(name) { return [...(tables.get(name)?.keys() ?? [])]; },
    seed(name, key, value) {
      if (!tables.has(name)) tables.set(name, new Map());
      tables.get(name).set(key, structuredClone(value));
    },
    async open(spec) {
      assert.equal(spec.name, 'local_team_board');
      assert.equal(spec.layout, 'per-record');
      assert.equal(open, false);
      open = true;
      return {
        table(name) {
          const { valueSchema } = spec.tables[name];
          if (!tables.has(name)) tables.set(name, new Map());
          const rows = tables.get(name);
          return {
            get(key) { assert.ok(open); return structuredClone(rows.get(key)); },
            async put(key, value) { assert.ok(open); rows.set(key, structuredClone(valueSchema.parse(value))); },
            async delete(key) { assert.ok(open); return rows.delete(key); },
          };
        },
        async close() { open = false; },
      };
    },
  };
}

const owner = { principal: { kind: 'owner' }, interactions: 'answer' };
const rootRequest = { sessionId: 'root' };
const memberRequest = { sessionId: 'worker-id' };
const coldRoot = { sessionId: 'cold-root' };
const coldWorker = { sessionId: 'cold-worker' };
const coldChild = { sessionId: 'cold-independent-child' };
const emptySnapshot = { ...emptyBoard(), teamId: null, leadSessionId: null, isTeam: false, writable: false, members: [], tasks: [], activity: {} };

function hostFixture(t, storageDomain = memoryStorage()) {
  const events = new EventEmitter();
  const disposed = new Set();
  const registry = new Map(), memberships = new Map(), memberRows = new Map();
  const steered = [], sent = [], interrupted = [], warnings = [], registered = new Set();
  const tasks = [{ id: 'task-1', revision: 1, subject: 'Test Board', description: '', status: 'pending',
    blockedBy: [], writeScopes: [], ready: true, writeScopeWarnings: [], archived: false }];
  const observed = [], released = [], resolved = [];
  const coldTasks = [{ ...tasks[0], subject: 'Persisted cold task', ownerName: 'cold-worker' }];
  const records = new Map([
    [coldRoot.sessionId, { header: { id: coldRoot.sessionId }, agentTeam: { members: [
      { id: coldRoot.sessionId, name: 'lead', role: 'lead', phase: 'active' },
      { id: coldWorker.sessionId, name: 'cold-worker', role: 'teammate', phase: 'active' },
    ], tasks: coldTasks } }],
    [coldWorker.sessionId, { header: { id: coldWorker.sessionId, parentSession: coldRoot.sessionId, origin: 'subagent' } }],
    [coldChild.sessionId, { header: { id: coldChild.sessionId, parentSession: coldRoot.sessionId, origin: 'subagent' },
      agentTeam: { members: [{ id: coldChild.sessionId, name: 'lead', role: 'lead', phase: 'active' }], tasks: [] } }],
  ]);
  function effect(setup) {
    const result = setup();
    if (typeof result === 'function') return result;
    const cleanups = [...result];
    return () => cleanups.reverse().forEach(fn => fn());
  }
  function attach(id, name, root) {
    const tools = new Map(), prompts = new Map();
    const agent = { id, session: { id }, tools, prompts, steer: async message => { steered.push({ id, message }); }, ctx: {
      effect,
      tools: { register(definition, options) {
        tools.set(definition.name, { ...definition, ...options });
        return () => tools.delete(definition.name);
      } },
      systemPrompt: { context(spec) { prompts.set(spec.name, spec); return () => prompts.delete(spec.name); } },
    } };
    registry.set(id, agent);
    if (name) {
      root ??= agent;
      const role = root === agent ? 'lead' : 'teammate';
      memberships.set(agent, { root, id: root.id, role, name });
      if (!memberRows.has(root)) memberRows.set(root, []);
      memberRows.get(root).push({ id, name, role, status: 'inactive' });
    }
    events.emit('agent/created', { agent });
    return agent;
  }
  const root = attach('root', 'lead'), worker = attach('worker-id', 'worker', root);
  attach('flaky-id', 'flaky', root);
  const standalone = attach('standalone');
  const other = attach('other-root', 'lead');
  const agentTeams = {
    teamForkCapability: FORK_TEAM_CAPABILITY,
    tryMembership: agent => memberships.get(agent),
    listMembers: agent => memberRows.get(memberships.get(agent).root),
    listTasks: (agent, { includeArchived = false } = {}) => memberships.get(agent).root === root
      ? tasks.filter(task => includeArchived || !task.archived) : [],
    async sendMessage(agent, { target, content, signal }) {
      signal.throwIfAborted();
      sent.push({ from: agent.id, target, text: content[0].text });
      if (target === 'flaky') throw new Error('private delivery error');
    },
    interrupt(agent, target) { interrupted.push([agent.id, target]); },
  };
  const ctx = {
    invocation: { peer: owner }, storageDomain, agentTeams,
    sessionQuery: {
      async observeSession(id, { signal } = {}) {
        signal?.throwIfAborted();
        observed.push(id);
        const row = records.get(id);
        if (!row) throw Object.assign(new Error('No fixed session record'), { code: 'session/not-found' });
        return { source: 'prepared', header: row.header, projections: { values: row.agentTeam ? { agentTeam: row.agentTeam } : {} },
          [Symbol.dispose]() { released.push(id); } };
      },
    },
    sessionController: {
      async resolveAgent(id) {
        resolved.push(id);
        if (id !== coldRoot.sessionId) return { error: { code: 'session/not-found' } };
        const agent = registry.get(id) ?? attach(id, 'lead');
        return { agent };
      },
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
    on(name, handler) { return ctx.effect(() => { events.on(name, handler); return () => events.off(name, handler); }); },
  };
  const close = async () => { for (const cleanup of [...disposed].reverse()) await cleanup(); };
  t.after(close);
  const tool = (agent, name, input = {}) => agent.tools.get(name).execute(input, { agent, signal: t.signal });
  return { ctx, root, worker, standalone, other, storageDomain, attach, close, events, registry, memberRows,
    steered, sent, interrupted, warnings, registered, tasks, tool, observed, released, resolved, coldTasks, records };
}

async function mount(t, storageDomain) {
  const fixture = hostFixture(t, storageDomain);
  const board = new TeamBoard(fixture.ctx);
  await board[TypertRemoteService.init]();
  return { ...fixture, board };
}

test('mount fails closed against stock Team or unavailable Board storage', async t => {
  const stock = hostFixture(t);
  delete stock.ctx.agentTeams.teamForkCapability;
  assert.throws(() => new TeamBoard(stock.ctx), /requires the fork/);
  assert.equal(stock.storageDomain.active, false);
  const failed = hostFixture(t, { async open() { throw new Error('storage unavailable'); } });
  const board = new TeamBoard(failed.ctx);
  await assert.rejects(board[TypertRemoteService.init](), /storage unavailable/);
  for (const fixture of [stock, failed]) {
    assert.equal(fixture.registered.size, 0);
    assert.equal(fixture.worker.tools.size, 0);
    assert.equal(fixture.worker.prompts.size, 0);
    assert.deepEqual(fixture.events.eventNames(), []);
  }
});

test('Board mounts its Typert contribution and persists isolated posts and overview across reopen', async t => {
  const first = await mount(t);
  assert.deepEqual([...first.registered], [contribution]);
  assert.deepEqual((await first.board.snapshot(memberRequest)).tasks, first.tasks);
  assert.equal((await first.board.snapshot(memberRequest)).leadSessionId, 'root');
  await first.tool(first.worker, 'board_post', { message: 'First note' });
  await first.tool(first.root, 'team_progress_update', { title: 'Initial overview', expectedRevision: 0 });
  const progress = await first.tool(first.worker, 'team_progress_read');
  const current = await first.board.snapshot(memberRequest);
  assert.deepEqual(progress, { overview: current.overview, latestBoardSeq: 1, members: current.members, tasks: current.tasks });
  assert.deepEqual((await first.board.snapshot({ sessionId: first.other.id })).posts, []);
  await first.close();
  assert.equal(first.storageDomain.active, false);
  assert.equal(first.registered.size, 0);
  assert.equal(first.worker.tools.size, 0);
  const second = await mount(t, first.storageDomain);
  const reloaded = await second.board.snapshot(rootRequest);
  assert.deepEqual(reloaded.posts.map(p => [p.seq, p.author, p.text]), [[1, 'worker', 'First note']]);
  assert.equal(reloaded.overview.title, 'Initial overview');
  assert.equal(reloaded.overview.revision, 1);
  const { post: next } = await second.tool(second.root, 'board_post', { message: 'After reopen' });
  assert.equal(next.seq, 2);
});

test('Board posts are public by default; explicit targets deliver once and failures stay visible', async t => {
  const { board, root, worker, sent, steered, tool } = await mount(t);
  const brief = await tool(root, 'board_post', { kind: 'brief', message: 'Public note' });
  assert.equal(brief.post.kind, 'brief');
  assert.deepEqual(sent, []);
  const report = await tool(worker, 'board_post', { message: '@all @lead @unknown\nHandoff', mentions: ['lead', 'worker'] });
  assert.deepEqual(report.delivered, ['lead']);
  assert.deepEqual([...report.skipped].sort(), ['flaky', 'unknown', 'worker']);
  assert.deepEqual(sent.map(row => [row.from, row.target]), [['worker-id', 'lead'], ['worker-id', 'flaky']]);
  assert.match(sent[0].text, /^\[Discussion Board #2 \| @worker -> @lead, @flaky\]\n@all @lead @unknown\nHandoff$/);
  const visible = (await board.snapshot(rootRequest)).posts.at(-1);
  assert.deepEqual(visible.deliveries.map(d => [d.target, d.status]), [['lead', 'delivered'], ['flaky', 'failed']]);
  assert.doesNotMatch(JSON.stringify(visible), /private delivery error/);
  await board.postUserMessage({ ...memberRequest, message: 'Owner note' });
  assert.equal(steered.length, 1);
  assert.equal(steered[0].id, 'root');
  assert.match(steered[0].message.content[0].text, /@user -> @lead/);
  await board.postUserMessage({ ...rootRequest, message: '@lead @worker quiet note', notify: false });
  assert.equal(steered.length, 1);
  assert.equal(sent.length, 2);
});

test('successful spawn outcomes log one brief per member without dispatching another message', { timeout: 2_000 }, async t => {
  const { board, root, worker, events, attach, sent, steered, warnings } = await mount(t);
  function result(name, args, value, agent = root, isError = false) {
    events.emit('tools/result', { agent, name, arguments: args }, { value, isError });
  }
  const basic = { name: 'worker', prompt: 'Implement the tests' };
  const basicResult = { member: { role: 'teammate', target: 'worker' } };
  result('spawn_teammate', basic, basicResult, root, true);
  result('spawn_teammate', basic, basicResult, worker);
  result('spawn_teammate', { ...basic, name: 'unknown' }, { member: { role: 'teammate', target: 'unknown' } });
  const model = attach('model-id', 'model-worker', root);
  const modelArgs = { name: 'model-worker', prompt: 'Review the tests' };
  const modelResult = { member: { id: model.id, role: 'teammate', target: 'model-worker' } };
  result('spawn_teammate_with_model', modelArgs, { ...modelResult, created: false });
  await setImmediate();
  assert.deepEqual((await board.snapshot(rootRequest)).posts, []);
  result('spawn_teammate', basic, basicResult);
  result('spawn_teammate', basic, basicResult);
  result('spawn_teammate_with_model', modelArgs, { ...modelResult, created: true });
  await setImmediate();
  assert.deepEqual((await board.snapshot(rootRequest)).posts.map(p => [p.seq, p.kind, p.text, p.mentions, p.deliveries]), [
    [1, 'brief', basic.prompt, ['worker'], []], [2, 'brief', modelArgs.prompt, ['model-worker'], []],
  ]);
  assert.deepEqual([...sent, ...steered, ...warnings], []);
});

test('only owner-answer peers write; Lead and teammate progress obey CAS without completing tasks', async t => {
  const { board, ctx, worker, root, tool, interrupted, memberRows } = await mount(t);
  const patch = { ...memberRequest, title: 'Owner title', groups: [group], expectedRevision: 0 };
  const post = { ...memberRequest, message: 'Unauthorised write' };
  const interrupt = { ...memberRequest, target: 'worker' };
  const forbidden = { code: 'team-board/forbidden' };
  ctx.invocation.peer = { principal: { kind: 'guest' }, interactions: 'answer' };
  await assert.rejects(async () => board.snapshot(memberRequest), forbidden);
  await assert.rejects(async () => board.postUserMessage(post), forbidden);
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
  memberRows.get(root).find(row => row.id === worker.id).status = 'running';
  await board.interruptMember(interrupt);
  assert.deepEqual(interrupted, [['root', 'worker']]);
  assert.equal(await Promise.race([watch.next().then(frame => frame.done), delay(1000, 'missing invalidation', { ref: false })]), false);
  await watch.return();
});

test('watch projects live session and approval events, refreshes tasks, and aborts a pending read', { timeout: 2_000 }, async t => {
  const { board, worker, standalone, root, events, tasks } = await mount(t);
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
  tasks[0] = { ...tasks[0], revision: 2, status: 'completed', archived: true, archivedAt: time };
  event('plugin:agent-team/task-archive', {}, root.session);
  assert.deepEqual((await read()).tasks, []);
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
  assert.equal(worker.tools.size, 0);
  const rootFrame = await board.snapshot({ sessionId: root.id });
  assert.equal(rootFrame.activity[worker.id]?.waitingApproval ?? false, false);
});

test('cold root and exact durable member resolve the same Board without resuming an Agent', async t => {
  const { board, coldTasks, observed, released, resolved, registry } = await mount(t);
  const root = await board.snapshot(coldRoot);
  const worker = await board.snapshot(coldWorker);
  assert.equal(root.isTeam, true);
  assert.equal(root.writable, true);
  assert.equal(root.teamId, coldRoot.sessionId);
  assert.equal(root.leadSessionId, coldRoot.sessionId);
  assert.deepEqual(worker, root);
  assert.deepEqual(root.tasks, coldTasks);
  assert.deepEqual(root.members.map(({ id, status }) => [id, status]), [[coldRoot.sessionId, 'inactive'], [coldWorker.sessionId, 'inactive']]);
  assert.equal(root.activity[coldWorker.sessionId].running, false);
  assert.deepEqual(await board.snapshot(coldChild), emptySnapshot, 'a subagent projection cannot claim its own Team');
  await assert.rejects(board.postUserMessage({ ...coldChild, message: 'Do not cross the roster boundary' }), { code: 'team-board/unavailable' });
  assert.ok(observed.includes(coldWorker.sessionId));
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
  const root = attach(request.sessionId, 'lead');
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

test('non-Team sessions have no scoped tools, empty snapshots, and no write authority', { timeout: 2_000 }, async t => {
  const { board, worker, root, standalone } = await mount(t);
  assert.equal(standalone.tools.size, 0);
  assert.equal(standalone.prompts.size, 0);
  const prompt = worker.prompts.get('local:team-board');
  assert.deepEqual([prompt.required, prompt.interpolate, prompt.order], [true, false, 976]);
  const readTool = worker.tools.get('board_read');
  assert.equal(readTool.when({ agent: worker }), true);
  assert.equal(readTool.when({ agent: root }), false);
  assert.throws(() => readTool.execute({}, { agent: standalone, signal: t.signal }), /caller/i);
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
  for (const write of [() => board.postUserMessage({ ...request, message: 'no' }),
    () => board.updateOverview({ ...request, title: 'no', expectedRevision: 0 }),
    () => board.interruptMember({ ...request, target: 'worker' })]) {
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
  agent.session.header = { cwd };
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
  reopened.records.set(root.id, { header: { id: root.id }, agentTeam: {
    members: [{ id: root.id, role: 'lead', name: 'lead', phase: 'active' }, { id: worker.id, role: 'teammate', name: 'worker', phase: 'active' }], tasks: [],
  } });
  reopened.records.set(worker.id, { header: { id: worker.id, origin: 'subagent', parentSession: root.id } });
  assert.deepEqual(await reopened.board.readImage(request), expected);
  assert.deepEqual(reopened.resolved, []);
  assert.deepEqual((await reopened.board.snapshot(rootRequest)).overview.snapshots, [image]);
});

test('workspace JPEG and WebP reach both image tools while the initial watch carries only metadata', async t => {
  const { board, worker, tool } = await mount(t);
  const { cwd } = await imageWorkspace(t, worker);
  // Actual 1×1 rasters, kept inline so running the tests needs no image encoder.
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
  // Retained posts start at sequence 2 immediately before this last append.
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
