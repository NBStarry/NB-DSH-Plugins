import assert from 'node:assert/strict';
import { test } from 'node:test';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setImmediate as nextTick, setTimeout as delay } from 'node:timers/promises';
import { inject } from '../index.js';
import { callBridgeRpc, createMcpHandler } from '../mcp-server.mjs';
import { makeHostFixture } from './host-fixture.mjs';

const base = '/api/external-bridge';
const sessionId = 'session-alpha';
const alpha = { conversationId: 'AGY-alpha', title: 'Synthetic Alpha', surface: 'ide' };
const beta = { conversationId: 'AGY-beta', title: 'Synthetic Beta', surface: 'cli' };
const view = async (f, id = sessionId) => (await f.uiCall(`${base}/session?sessionId=${id}`)).data;
const post = (f, path, body) => f.uiCall(`${base}${path}`, 'POST', body);
const rpc = (f, method, params) => callBridgeRpc(method, params, { env: { DSH_BRIDGE_ENDPOINT: f.endpointPath } });
async function wireRpc(f, method, params) {
  const { socketPath, tokenPath } = JSON.parse(await readFile(f.endpointPath, 'utf8'));
  const token = (await readFile(tokenPath, 'utf8')).trim();
  const payload = JSON.stringify({ method, params });
  return new Promise((resolve, reject) => {
    const req = http.request({ socketPath, path: '/rpc', method: 'POST', signal: AbortSignal.timeout(3000), headers: {
      'content-type': 'application/json', 'content-length': Buffer.byteLength(payload), authorization: `Bearer ${token}`,
    } }, async res => {
      try {
        const chunks = []; for await (const chunk of res) chunks.push(chunk);
        resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks)) });
      } catch (error) { reject(error); }
    });
    req.on('error', reject); req.end(payload);
  });
}
const grant = (f, data = {}) => post(f, '/sessions/authorize', { sessionId, authorized: true, ...data });
const bind = (f, peer = alpha, data = {}) => post(f, '/sessions/bind', { sessionId, ...peer, ...data });
const send = (f, replyTo, method = 'send_message', fields = {}) => rpc(f, method, {
  sessionId, text: 'synthetic task', ...(replyTo === undefined ? {} : { replyTo }), ...fields,
});
const stored = async f => JSON.parse(await readFile(join(f.root, 'storage', 'state.json'), 'utf8'));

async function fixture(t) {
  const f = makeHostFixture();
  t.after(() => f.unload());
  assert.equal((await post(f, '/toggle', { enabled: true })).status, 200);
  return f;
}

function assertBinding(value, peer) {
  assert.deepEqual({ ...value, boundAt: 0 }, { ...peer, boundAt: 0 });
  assert.ok(Number.isFinite(value.boundAt) && value.boundAt > 0);
}

function conflict(error, peer = alpha) {
  assert.equal(error.code, 'SESSION_BOUND_CONFLICT');
  if (error.boundTo) assertBinding(error.boundTo, peer);
  assert.match(error.message ?? error.error, new RegExp(peer.conversationId));
  assert.match(error.message ?? error.error, new RegExp(peer.title));
  return true;
}

test('owner status route injects Connection authentication and forwards request facts to admit', async t => {
  assert.ok(inject.includes('connection.authentication'));
  const f = await fixture(t);
  const request = new Request(`http://127.0.0.1${base}/status`, { headers: { accept: 'application/json' } });
  const admit = f.ctx.connection.admit;
  let facts;
  f.ctx.connection.admit = input => { facts = input; return admit(input); };
  const response = await f.routes.get(`${base}/status`).fetch(request);
  assert.equal(response.status, 200);
  assert.equal(facts.headers, request.headers);
  assert.equal(facts.method, request.method);
  assert.equal(facts.url, request.url);
  assert.equal(facts.signal, request.signal);
});

test('owner UI binds only eligible authorized sessions and requires force to replace a binding', async t => {
  const f = await fixture(t);
  assert.equal((await bind(f)).status, 403);
  assert.equal((await grant(f)).status, 200);
  const admit = f.ctx.connection.admit;
  for (const admission of [{ peer: { principal: { kind: 'guest' } } }, null]) {
    f.ctx.connection.admit = () => admission;
    for (const call of [() => bind(f), () => post(f, '/sessions/unbind', { sessionId }), () => grant(f, { bindTo: alpha })]) {
      assert.ok([401, 403].includes((await call()).status));
    }
  }
  f.ctx.connection.admit = admit;
  assert.equal((await view(f)).boundTo, null);
  const bound = await bind(f);
  assert.equal(bound.status, 200);
  const row = bound.data.authorizedSessions.find(row => row.sessionId === sessionId);
  assertBinding(row.boundTo, alpha);
  assert.deepEqual((await view(f)).boundTo, row.boundTo);
  const stale = await bind(f, beta);
  assert.equal(stale.status, 409);
  conflict(stale.data);
  assertBinding((await view(f)).boundTo, alpha);
  assert.equal((await bind(f, beta, { force: true })).status, 200);
  assertBinding((await view(f)).boundTo, beta);
  assert.equal((await post(f, '/sessions/unbind', { sessionId })).status, 200);
  assert.equal((await view(f)).boundTo, null);
});

test('session_model preserves binding conflicts over Unix and MCP before model access', async t => {
  const f = await fixture(t);
  assert.equal((await grant(f, { bindTo: alpha })).status, 200);
  const before = (await view(f)).boundTo;
  assertBinding(before, alpha);
  const mcp = createMcpHandler({ rpc: (method, params) => rpc(f, method, params) });
  const args = { sessionId, action: 'set', provider: 'fixture', model: 'test', callerConversationId: beta.conversationId };
  const { result } = await mcp({ jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'dsh_session_model', arguments: args } });
  assert.equal(result.isError, true);
  const error = JSON.parse(result.content[0].text);
  assert.equal(error.code, 'SESSION_BOUND_CONFLICT');
  assert.deepEqual(error.boundTo, before);
  assert.deepEqual((await view(f)).boundTo, before);
});

test('explicit callers race for the same authorized session; only the winning address delivers', async t => {
  const f = await fixture(t);
  await assert.rejects(send(f, alpha));
  assert.equal(f.agent1.steered.length, 0);
  assert.equal((await grant(f)).status, 200);
  const attempts = await Promise.allSettled([send(f, alpha), send(f, beta)]);
  const winner = attempts.findIndex(row => row.status === 'fulfilled');
  assert.ok(winner === 0 || winner === 1);
  assert.equal(attempts.filter(row => row.status === 'fulfilled').length, 1);
  const peer = [alpha, beta][winner];
  conflict(attempts[1 - winner].reason, peer);
  assert.equal(f.agent1.steered.length, 1);
  const denied = await wireRpc(f, 'send_message', { sessionId, text: 'no reply address' });
  assert.equal(denied.status, 409);
  assertBinding(denied.body.error.boundTo, peer);
  conflict(denied.body.error, peer);
  assert.equal(f.agent1.steered.length, 1);
  await send(f, peer);
  assert.equal(f.agent1.steered.length, 2);
  assertBinding((await view(f)).boundTo, peer);
  const disk = await stored(f);
  assertBinding(disk.bindings[sessionId], peer);
  assert.doesNotMatch(JSON.stringify(disk), /synthetic task/);
  f.liveAgents.delete(sessionId);
  let resumes = 0;
  f.ctx.sessionController.resolveAgent = async () => { resumes++; assert.fail('conflict must not resume a cold session'); };
  await assert.rejects(send(f, [alpha, beta][1 - winner]), error => conflict(error, peer));
  assert.equal(resumes, 0);
});

test('bound Team member sends and Lead sends share one admission key', async t => {
  const f = await fixture(t);
  const lead = f.agent1;
  const member = { id: 'session-member', status: 'running', options: { subagentDepth: 1 },
    session: { id: 'session-member', header: { id: 'session-member', parentSession: sessionId, origin: 'subagent', delegationDepth: 1 } } };
  f.liveAgents.set(member.id, member);
  const sends = [];
  const child = { id: member.id, name: 'worker', kind: 'child', mode: 'continuable', parentId: lead.id, depth: 1, activity: 'running' };
  const teams = {
    rootOf(agent) { return agent === lead || agent === member ? lead : undefined; },
    namesOf(agent) { return agent === lead ? { self: 'lead' } : { self: child.name, parent: 'lead' }; },
    async listDescendants(id) { return id === lead.id ? [child] : []; },
    async resolveName(caller, target) { return caller === lead && target === child.name ? member.id : undefined; },
    async sendMessage(caller, id, content, { signal }) {
      assert.equal(id, member.id);
      signal.throwIfAborted();
      sends.push({ caller, target: child.name, content });
      return 'synthetic-inbox';
    },
  };
  f.ctx.get = key => key === 'subagents' ? teams : undefined;
  assert.equal((await grant(f)).status, 200);
  const teamSend = peer => send(f, peer, 'team_send_member', { target: 'worker' });
  const receipt = await teamSend(alpha);
  assert.equal(receipt.memberId, member.id);
  assert.equal(receipt.messageId, 'synthetic-inbox');
  assert.equal(sends.length, 1);
  assert.deepEqual(sends.map(({ caller, target }) => [caller.id, target]), [[sessionId, 'worker']]);
  await assert.rejects(teamSend(beta), conflict);
  await assert.rejects(send(f, beta), conflict);
  await assert.rejects(teamSend(undefined), conflict);
  assert.equal(sends.length, 1);
  assert.deepEqual(lead.steered, []);
  await send(f, alpha);
  assert.equal(lead.steered.length, 1);
  assertBinding((await view(f)).boundTo, alpha);
  assert.deepEqual(Object.keys((await stored(f)).bindings), [sessionId]);
});

test('authorization-plus-binding is atomic, reloads, and cascades on revoke-all or archive', async t => {
  const first = await fixture(t);
  const malformed = await grant(first, { bindTo: { conversationId: 'not valid' } });
  assert.equal(malformed.status, 400);
  assert.equal((await view(first)).authorized, false);
  assert.equal((await grant(first, { bindTo: alpha })).status, 200);
  const persisted = (await view(first)).boundTo;
  assertBinding(persisted, alpha);
  await first.unload({ keepRoot: true });
  const f = makeHostFixture({ root: first.root });
  t.after(() => f.unload());
  assert.deepEqual((await view(f)).boundTo, persisted);
  assert.equal((await grant(f, { authorized: false })).status, 200);
  assert.equal((await view(f)).boundTo, null);
  assert.equal((await stored(f)).bindings?.[sessionId], undefined);
  assert.equal((await grant(f, { bindTo: alpha })).status, 200);
  assert.equal((await post(f, '/sessions/revoke-all', {})).status, 200);
  assert.equal((await stored(f)).bindings?.[sessionId], undefined);
  assert.equal((await grant(f, { bindTo: alpha })).status, 200);
  f.ctx.workspaceRegistry.archivedSessionIds.push(sessionId);
  for (const fn of f.listeners.get('domain/changed')) await fn({ domain: 'workspace', table: '', operation: 'put', value: { archivedSessionIds: [sessionId] } });
  for (let i = 0; i < 60 && (await stored(f)).bindings?.[sessionId]; i++) await delay(10);
  assert.equal((await stored(f)).bindings?.[sessionId], undefined);
  assert.equal((await view(f)).boundTo, null);
});

const getStatus = f => f.uiCall(base + '/status');
const titleOf = (result, id = sessionId) => result.data.authorizedSessions.find(row => row.sessionId === id)?.title;
const titleEvent = (f, title) => {
  const event = { type: 'session/title', seq: f.agent1.session.seq, time: Date.now(), data: { title } };
  for (const fn of f.listeners.get('session/event')) fn(f.agent1.session, event);
};

test('status reads session titles concurrently and caches successes until a title event', async t => {
  const f = await fixture(t);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const otherId = 'session-beta';
  f.liveAgents.set(otherId, { ...f.agent1, id: otherId, session: { ...f.agent1.session, id: otherId, header: { id: otherId, cwd: '/repo' } } });
  f.ctx.sessionQuery.readTitle = async () => { throw new Error('not yet available'); };
  assert.equal((await grant(f)).status, 200);
  assert.equal((await grant(f, { sessionId: otherId })).status, 200);
  const gate = Promise.withResolvers(), reads = [];
  f.ctx.sessionQuery.readTitle = async (id, signal) => {
    assert.ok(signal instanceof AbortSignal);
    reads.push(id);
    await gate.promise;
    return { title: 'First title for ' + id };
  };
  const pending = getStatus(f);
  await nextTick();
  try { assert.deepEqual([...reads].sort(), [sessionId, otherId]); }
  finally { gate.resolve(); await pending; }
  assert.equal(titleOf(await pending), 'First title for ' + sessionId);
  f.ctx.sessionQuery.readTitle = async id => { reads.push(id); return { title: 'New title for ' + id }; };
  now += 10 * 60_000;
  assert.equal(titleOf(await getStatus(f)), 'First title for ' + sessionId);
  titleEvent(f, 'Event title');
  assert.equal(titleOf(await getStatus(f)), 'Event title');
  assert.equal(reads.length, 2);
});

const statusRequest = (f, signal) => f.routes.get(base + '/status').fetch(new Request('http://127.0.0.1' + base + '/status', { signal }));

const snapshots = (ids, title) => ids.map(sessionId => ({ sessionId, status: 'fulfilled', value: { title } }));

test('concurrent status reads share a batch and recheck titles, bindings and authorization after I/O', async t => {
  const f = await fixture(t);
  const other = 'session-other', cold = 'cold-cached', missing = 'cold-missing';
  f.liveAgents.set(other, { ...f.agent1, id: other, session: { ...f.agent1.session, id: other, header: { id: other } } });
  f.ctx.sessionQuery.listSessions = async () => [cold, missing].map(id => ({ header: { id }, live: false }));
  f.ctx.sessionQuery.readTitle = async () => { throw new Error('not ready'); };
  for (const id of [sessionId, other, cold, missing]) assert.equal((await grant(f, { sessionId: id })).status, 200);
  f.ctx.sessionProjections = { getProjectionsFromCache: header => header.id === cold ? { values: { title: 'Cold title' } } : undefined };
  const held = Promise.withResolvers(), batches = [];
  f.ctx.sessionQuery.readTitleSnapshots = async ids => { batches.push([...ids]); return snapshots(ids, await held.promise); };
  const replies = [getStatus(f), getStatus(f)];
  await nextTick();
  try {
    assert.deepEqual(batches, [[sessionId, other, missing]]);
    assert.equal((await bind(f)).status, 200);
    assert.equal((await grant(f, { sessionId: other, authorized: false })).status, 200);
    titleEvent(f, 'New title');
  } finally { held.resolve({ title: 'Snapshot title' }); }
  for (const reply of await Promise.all(replies)) {
    assert.deepEqual(reply.data.authorizedSessions.map(row => [row.sessionId, row.title]), [
      [sessionId, 'New title'], [cold, 'Cold title'], [missing, 'Snapshot title'],
    ]);
    assertBinding(reply.data.authorizedSessions[0].boundTo, alpha);
  }
  assert.equal(titleOf(await getStatus(f)), 'New title');
  assert.equal(batches.length, 1);
});

for (const batch of [false, true]) for (const cancelBoth of [false, true]) test(
  `two status readers share ${batch ? 'batch' : 'single'} title I/O, aborting only when all abandon it (${cancelBoth ? 'both' : 'one'})`, async t => {
  const f = await fixture(t);
  f.ctx.sessionQuery.readTitle = async () => { throw new Error('initial failure'); };
  await grant(f);
  const held = Promise.withResolvers(), reads = [];
  if (batch) f.ctx.sessionQuery.readTitleSnapshots = async (ids, signal) => { reads.push(signal); return snapshots(ids, await held.promise); };
  else f.ctx.sessionQuery.readTitle = (_id, signal) => { reads.push(signal); return held.promise; };
  const a = new AbortController(), b = new AbortController();
  const first = statusRequest(f, a.signal), second = statusRequest(f, b.signal);
  await nextTick();
  try {
    assert.equal(reads.length, 1);
    a.abort(); await nextTick();
    assert.equal(reads[0].aborted, false);
    if (cancelBoth) {
      // Resolving the provider queues its commit; abort must remove the last reader synchronously.
      held.resolve({ title: 'Must not cache' });
      b.abort();
    }
    assert.equal(reads[0].aborted, cancelBoth);
  } finally { held.resolve({ title: 'Shared result' }); }
  await first;
  const reply = await second;
  if (!cancelBoth) assert.equal(titleOf({ data: await reply.json() }), 'Shared result');
  delete f.ctx.sessionQuery.readTitleSnapshots;
  f.ctx.sessionQuery.readTitle = async () => ({ title: 'After both cancelled' });
  assert.equal(titleOf(await getStatus(f)), cancelBoth ? 'After both cancelled' : 'Shared result');
});

test('failed title reads are not cached and a cancelled read cannot populate the cache', async t => {
  const f = await fixture(t);
  const entered = Promise.withResolvers(), held = Promise.withResolvers();
  let reads = 0;
  f.ctx.sessionQuery.readTitle = async (_id, signal) => {
    if (++reads === 1) throw new Error('synthetic read failed');
    if (reads === 2) { entered.resolve(signal); return held.promise; }
    return { title: 'Recovered' };
  };
  assert.equal(titleOf(await grant(f)), null);
  const abort = new AbortController();
  const request = new Request('http://127.0.0.1' + base + '/status', { signal: abort.signal });
  const pending = f.routes.get(base + '/status').fetch(request);
  const signal = await entered.promise;
  try {
    assert.equal(signal.aborted, false);
    abort.abort();
    assert.equal(signal.aborted, true);
  } finally { held.resolve({ title: 'Cancelled title' }); }
  await pending;
  assert.equal(titleOf(await getStatus(f)), 'Recovered');
  assert.equal(reads, 3);
});

for (const change of ['revoke', 'revoke-all', 'archive']) test('title cache invalidation prevents an old status refill: ' + change, async t => {
  const f = await fixture(t);
  f.ctx.sessionQuery.readTitle = async () => { throw new Error('initial read failed'); };
  assert.equal(titleOf(await grant(f)), null);
  const held = Promise.withResolvers();
  const entered = Promise.withResolvers();
  f.ctx.sessionQuery.readTitle = (_id, signal) => { entered.resolve(signal); return held.promise; };
  const stale = getStatus(f);
  await entered.promise;
  try {
    if (change === 'archive') {
      f.ctx.workspaceRegistry.archivedSessionIds = [sessionId];
      for (const fn of f.listeners.get('domain/changed')) await fn({ domain: 'workspace', table: '', operation: 'put', value: { archivedSessionIds: [sessionId] } });
    } else if (change === 'revoke-all') assert.equal((await post(f, '/sessions/revoke-all', {})).status, 200);
    else assert.equal((await grant(f, { authorized: false })).status, 200);
  } finally { held.resolve({ title: 'Stale pending title' }); }
  const staleStatus = await stale;
  assert.equal(titleOf(staleStatus), change === 'archive' ? null : undefined);
  if (change === 'archive') {
    assert.equal(staleStatus.data.authorizedSessions.find(row => row.sessionId === sessionId).boundTo, null);
    f.ctx.workspaceRegistry.archivedSessionIds = [];
    for (const fn of f.listeners.get('domain/changed')) await fn({ domain: 'workspace', table: '', operation: 'put', value: { archivedSessionIds: [] } });
  }
  f.ctx.sessionQuery.readTitle = async () => ({ title: 'Fresh after invalidation' });
  assert.equal(titleOf(await grant(f)), 'Fresh after invalidation');
});

test('a committed title event wins over older UI or MCP reads', async t => {
  const f = await fixture(t);
  f.ctx.sessionQuery.readTitle = async () => { throw new Error('initial failure'); };
  await grant(f);
  const held = Promise.withResolvers(), started = Promise.withResolvers();
  let reads = 0;
  f.ctx.sessionQuery.readTitle = () => { reads++; started.resolve(); return held.promise; };
  const mcpListed = rpc(f, 'list_authorized_sessions');
  await started.promise;
  const ui = getStatus(f);
  await nextTick();
  try { assert.equal(reads, 1); titleEvent(f, 'Committed new title'); }
  finally { held.resolve({ title: 'Old I/O title' }); }
  assert.equal((await mcpListed).sessions[0].title, 'Committed new title');
  assert.equal(titleOf(await ui), 'Committed new title');
  assert.equal(titleOf(await getStatus(f)), 'Committed new title');
  assert.equal(reads, 1);
});

test('only authorize true reads its target title; other POST replies project cached data', async t => {
  const f = await fixture(t);
  const other = 'session-other';
  f.liveAgents.set(other, { ...f.agent1, id: other, session: { ...f.agent1.session, id: other, header: { id: other, cwd: '/repo' } } });
  const reads = [];
  f.ctx.sessionQuery.readTitle = async id => {
    reads.push(id);
    if (id === sessionId) throw new Error('initial failure');
    return { title: 'Other title' };
  };
  assert.equal(titleOf(await grant(f)), null);
  const authorized = await grant(f, { sessionId: other });
  assert.equal(titleOf(authorized, other), 'Other title');
  assert.equal(titleOf(authorized), null);
  for (const reply of [await bind(f), await post(f, '/sessions/unbind', { sessionId }), await post(f, '/sessions/push', { sessionId, mode: 'off' })]) {
    assert.equal(reply.status, 200);
    assert.equal(titleOf(reply), null);
    assert.equal(titleOf(reply, other), 'Other title');
  }
  assert.equal((await grant(f, { authorized: false })).status, 200);
  assert.equal((await post(f, '/sessions/revoke-all', {})).status, 200);
  assert.deepEqual(reads, [sessionId, other]);
});

test('cold session without a title reuses a successful empty result', async t => {
  const f = await fixture(t);
  f.liveAgents.delete(sessionId);
  f.ctx.sessionQuery.listSessions = async () => [{ header: f.agent1.session.header, live: false }];
  let reads = 0;
  f.ctx.sessionQuery.readTitle = async () => { reads++; return undefined; };
  assert.equal(titleOf(await grant(f)), null);
  assert.equal(titleOf(await getStatus(f)), null);
  assert.equal((await rpc(f, 'list_authorized_sessions')).sessions[0].title, null);
  assert.equal(reads, 1);
  f.liveAgents.set(sessionId, f.agent1);
  for (const fn of f.listeners.get('agent/created')) fn({ agent: f.agent1 });
  f.ctx.sessionQuery.readTitle = async () => ({ title: 'Live after creation' });
  assert.equal(titleOf(await getStatus(f)), 'Live after creation');
});

test('authorized workspaces expose only normalized project labels and retain archived rows', async t => {
  const f = await fixture(t);
  const records = [
    [sessionId, '/SYNTHETIC-CWD/title-fallback'],
    ['path-project', '/SYNTHETIC-CWD/ignored'],
    ['live-project', '/SYNTHETIC-CWD/live-repo/'],
    ['archived-project', '/SYNTHETIC-CWD/archive'],
    ['no-project', '/'],
  ];
  for (const [id, cwd] of records) {
    f.liveAgents.set(id, { ...f.agent1, id, session: { ...f.agent1.session, id, header: { id, cwd } } });
    assert.equal((await grant(f, { sessionId: id })).status, 200);
  }
  f.ctx.workspaceRegistry.list = () => [
    { id: 'titled', title: '  Explicit label  ', path: '/SYNTHETIC-WORKSPACE/ignored', sessionIds: [sessionId] },
    { id: 'without-title', title: '   ', path: '/SYNTHETIC-WORKSPACE/path-repo/', sessionIds: ['path-project'] },
    { id: 'archive', title: 'Archived label', path: '/SYNTHETIC-WORKSPACE/archived', sessionIds: ['archived-project'] },
  ];
  f.ctx.workspaceRegistry.archivedSessionIds = ['archived-project'];
  const reply = await getStatus(f);
  assert.equal(reply.status, 200);
  const labels = reply.data.authorizedSessions.map(({ sessionId, project, archived }) => [sessionId, project, archived]);
  assert.deepEqual(labels, [[sessionId, 'Explicit label', false], ['path-project', 'path-repo', false], ['live-project', 'live-repo', false],
    ['archived-project', null, true], ['no-project', null, false]]);
  assert.doesNotMatch(JSON.stringify(reply.data.authorizedSessions), /SYNTHETIC-(WORKSPACE|CWD)/);
});

test('private sync validates projectName and preserves it across newer binding and peer metadata', async t => {
  const f = await fixture(t);
  await grant(f);
  const candidate = { id: alpha.conversationId, title: 'Older candidate', surface: alpha.surface, updateTime: 1, projectName: 'Fixture project' };
  for (const fields of [{ projectName: {} }, { projectName: null }, { projectName: '  ' }, { projectName: '/SYNTHETIC-PATH' },
    { path: '/SYNTHETIC-PATH' }, { permissionGrants: ['SYNTHETIC-GRANT'] }]) {
    const rejection = await wireRpc(f, 'agy_conversations_sync', { conversations: [{ ...candidate, ...fields }] });
    assert.equal(rejection.status, 400);
    assert.doesNotMatch(JSON.stringify(rejection.body), /SYNTHETIC-(PATH|GRANT)/);
  }
  const diagnostic = { id: 'long-name', surface: 'ide', projectName: 'Release '.repeat(20) + 'eyJ' + 'abc'.repeat(40) + '.fixture.signature' };
  const upload = await wireRpc(f, 'agy_conversations_sync', { conversations: [candidate, diagnostic] });
  assert.equal(upload.status, 200);
  const safeName = (await getStatus(f)).data.agyConversations.find(row => row.id === diagnostic.id).projectName;
  assert.ok(safeName.length <= 120);
  assert.match(safeName, /^Release /);
  assert.doesNotMatch(safeName, /eyJ|fixture\.signature/);
  assert.equal((await bind(f, alpha)).status, 200);
  const assertProject = async () => {
    const data = (await getStatus(f)).data;
    const matches = data.agyConversations.filter(row => row.id === alpha.conversationId);
    assert.equal(matches.length, 1);
    assert.equal(matches[0].projectName, candidate.projectName);
    assert.equal(matches[0].title, alpha.title);
    assert.deepEqual((await view(f)).agyConversations, data.agyConversations);
  };
  await assertProject();
  await send(f, alpha);
  const incoming = f.agent1.steered.at(-1);
  for (const [type, data] of [['turn/start', { turn: 2 }], ['user/message', incoming]]) {
    const event = { type, data, seq: f.agent1.session.seq, time: Date.now(), surfaceOp: 'append' };
    f.events.push(event);
    for (const listener of f.listeners.get('session/event')) listener(f.agent1.session, event);
  }
  const data = (await getStatus(f)).data;
  assert.ok(data.authorizedSessions[0].recentPeers.some(row => row.conversationId === alpha.conversationId));
  await assertProject();
});

test('private sync admits only bounded candidate metadata and has no MCP entry', async t => {
  const f = await fixture(t);
  assert.equal((await grant(f, { bindTo: alpha })).status, 200);
  const candidate = { id: beta.conversationId, title: beta.title, surface: beta.surface, runState: 'running', updateTime: 1780000000000 };
  const hidden = 'SYNTHETIC_NOT_A_CREDENTIAL';
  let invalid;
  try {
    invalid = await rpc(f, 'agy_conversations_sync', { conversations: [{ ...candidate, body: hidden, token: hidden }] });
  } catch (error) {
    assert.doesNotMatch(String(error.message), new RegExp(hidden));
  }
  assert.doesNotMatch(JSON.stringify(invalid ?? {}), new RegExp(hidden));
  await rpc(f, 'agy_conversations_sync', { conversations: [candidate, { ...candidate }, ...Array.from({ length: 80 }, (_, i) => ({ ...candidate, id: `AGY-extra-${i}`, updateTime: i + 1 }))] });
  const status = (await f.uiCall(`${base}/status`)).data;
  assert.ok(status.agyConversations.length <= 61, 'limit synced records, allowing the separate bound record');
  assert.equal(new Set(status.agyConversations.map(row => row.id)).size, status.agyConversations.length);
  assert.ok(status.agyConversations.some(row => row.id === alpha.conversationId));
  assert.deepEqual(status.agyConversations.find(row => row.id === candidate.id), { ...candidate, projectName: null });
  assert.deepEqual((await view(f)).agyConversations, status.agyConversations);
  assert.doesNotMatch(JSON.stringify([status, await stored(f)]), new RegExp(hidden));
  assert.doesNotMatch(JSON.stringify(await stored(f)), /AGY-extra-/);
  const mcp = createMcpHandler({ rpc: () => assert.fail('private RPC must not dispatch through MCP') });
  const listing = await mcp({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.ok(!listing.result.tools.some(tool => tool.name === 'agy_conversations_sync'));
  const denied = await mcp({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'agy_conversations_sync', arguments: { conversations: [candidate] } } });
  assert.ok(denied.error || denied.result?.isError);
});
