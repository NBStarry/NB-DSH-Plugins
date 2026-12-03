import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { setImmediate, setTimeout as delay } from 'node:timers/promises';
import { FORK_TEAM_CAPABILITY } from '../../management/fork-capability.js';
import { contribution, remoteContribution, requests, snapshotSchema } from '../contract.js';
import { emptyBoard, parseMentions, appendPost, updateOverview, readPosts, createActivityTracker } from '../core.js';

const time = '2026-12-03T00:00:00.000Z';
const lead = { author: 'lead', time };
const post = { ...lead, id: 'p', kind: 'discussion', text: 'hello', mentions: [], deliveries: [] };
const group = { id: 'docs', title: 'Docs', status: 'pending', owners: ['writer'], summary: '' };

test('host and remote use identical strict snapshot/request codecs, including stream cancellation', () => {
  const ds = remoteContribution.descriptors;
  assert.equal(ds, contribution.invocations);
  assert.deepEqual(ds.map(d => d.method).sort(), ['interruptMember','postUserMessage','snapshot','updateOverview','watch']);
  for (const d of ds) {
    assert.equal(d.service, 'teamBoard');
    assert.equal(d.parameters[0].codec.create(), requests[d.method]);
    assert.equal(d.result.create(), snapshotSchema);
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
