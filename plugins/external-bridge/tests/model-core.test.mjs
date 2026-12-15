import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as nextTick } from 'node:timers/promises';
import { createBridgeCore } from '../core.js';
import { callBridgeRpc } from '../mcp-server.mjs';
import { makeHostFixture } from './host-fixture.mjs';

const sessionId = 'session-alpha', target = 'worker', memberId = 'child-session';
const old = { provider: 'p', model: 'old', reasoningEffort: 'low', serviceTier: 'default' };
const next = { provider: 'p', model: 'new', reasoningEffort: 'high', serviceTier: 'priority' };
const status = { sessionId, action: 'status' }, set = { sessionId, action: 'set', ...next };
const saved = { sessionId, selection: next, applied: true, saved: true, woke: false,
  effective: 'next-unprepared-model-step', changedGlobalDefault: false };
const secret = { apiKey: 'private-token', baseURL: 'https://private.invalid', apiKeyEnv: 'PRIVATE_KEY_NAME' };
const model = { id: 'new', name: 'New', reasoningEfforts: ['low', 'high'], contextWindow: 8192, maxTokens: 512, input: ['text', 'image'] };
const providers = [{ id: 'p', displayName: 'First', models: [model] }, { id: 'q', displayName: 'Second', models: [] }];
const invalid = { code: 'INVALID_REQUEST', statusCode: 400 }, missing = { code: 'NOT_FOUND', statusCode: 404 };
const forbidden = { code: 'FORBIDDEN', statusCode: 403 }, conflict = { code: 'CONFLICT', statusCode: 409 };
const unavailable = { code: 'UNAVAILABLE', statusCode: 503 }, unconfirmed = { code: 'UNAVAILABLE', statusCode: 502 };
const fail = async () => { throw new Error(JSON.stringify(secret)); };

function catalog(calls) {
  return {
    listProviders() { calls.push('providers'); return providers.map(({ id, displayName }) => ({ id, displayName, ...secret })); },
    async listModels(id) {
      calls.push(id);
      return providers.find(p => p.id === id).models.map(m => ({ ...m, ...secret,
        input: [...m.input, secret], reasoningEfforts: [...m.reasoningEfforts, secret] }));
    },
    async resolveModelInfo() { return { serviceTiers: ['default', 'priority'] }; },
    async resolveCallConfig(value, signal) {
      assert.ok(signal instanceof AbortSignal && !signal.aborted);
      calls.push({ ...value }); return { ...value, ...secret };
    },
  };
}

function fixture(t) {
  const calls = [], events = [], audit = [], leases = [], grants = new Set([sessionId]);
  function agent(id, lineage = {}) {
    const session = { id, header: { id, ...lineage }, snapshotEvents: () => [] };
    const a = { id, session, status: 'running', selected: { ...old },
      model: { current() { return a.selected; }, select(value) { events.push(['select', id, value]); a.selected = value; } },
      steer() { events.push('steer'); }, followup() { events.push('followup'); } };
    return a;
  }
  const lead = agent(sessionId), child = agent(memberId, { parentSession: sessionId, origin: 'subagent', delegationDepth: 1 });
  const live = new Map([[sessionId, lead], [memberId, child]]);
  const members = new Map([[lead, { role: 'lead', name: 'lead' }], [child, { role: 'teammate', name: target }]]);
  const teams = {
    rootOf(a) { return members.has(a) && live.get(a.id) === a ? lead : null; },
    namesOf(a) { return { self: members.get(a).name, ...(a !== lead && { parent: members.get(lead).name }) }; },
    async listDescendants(id) {
      assert.equal(id, sessionId);
      return [{ kind: 'child', mode: 'continuable', id: memberId, parentId: id, depth: 1,
        name: members.get(child).name, activity: live.has(memberId) ? 'running' : 'inactive' }];
    },
    async resolveName(a, name, signal) {
      signal.throwIfAborted(); assert.equal(a, lead); assert.equal(name, members.get(child).name); return memberId;
    },
    async sendMessage() { events.push('send'); },
    async selectModel(id, selection, authority, signal) {
      events.push(['native', id, selection]);
      assert.equal(authority.kind, 'ancestor'); assert.equal(authority.agent, lead);
      assert.ok(signal instanceof AbortSignal && !signal.aborted);
      return selection;
    },
  };
  const sessions = { async flush(session) { assert.equal(session, live.get(session.id).session); events.push(['flush', session.id]); return true; } };
  const services = { llm: catalog(calls), sessions, subagents: teams };
  const projection = { next: { ...old }, lastUsed: { provider: 'p', model: 'prior' } };
  const ctx = {
    get: key => services[key], agents: live, workspaceRegistry: { archivedSessionIds: [] },
    sessionQuery: {
      async listSessions() { events.push('list'); return [{ header: lead.session.header, live: false }]; },
      async observeSession(id, { signal, projectionMode }) {
        assert.ok(signal instanceof AbortSignal); const header = { ...(id === sessionId ? lead : child).session.header };
        const lease = { id, projectionMode, disposed: 0 }; leases.push(lease);
        return { header, source: 'prepared', projections: projectionMode === 'all' ? { values: { modelSelection: projection } } : undefined,
          get events() { events.push('history'); return []; },
          [Symbol.dispose]() { lease.disposed++; } };
      },
    },
    sessionController: { async resolveAgent(id) { events.push(['resolve', id]); live.set(id, lead); return { agent: lead }; } },
  };
  const store = { isEnabled: () => true, isAuthorized: id => grants.has(id), getAuthorization: () => ({}),
    getBinding: () => null, setSessionBinding() { events.push('bind'); }, recordAudit(entry) { audit.push(entry); } };
  const core = createBridgeCore(ctx, store);
  t.after(() => {
    core.close();
    assert.ok(!events.some(e => ['bind', 'send', 'steer', 'followup', 'history'].includes(e)));
    assert.ok(!events.some(e => ['select', 'flush'].includes(e[0]) && e[1] === memberId));
    assert.ok(leases.every(l => l.disposed === 1));
    assert.doesNotMatch(JSON.stringify(audit), /private-token|private\.invalid|PRIVATE_KEY_NAME/);
  });
  const rpc = (params, signal = new AbortController().signal) => core.dispatchRpc('session_model', params, signal);
  return { core, rpc, ctx, store, lead, child, live, members, teams, services, sessions, grants, leases, projection, calls, events, audit };
}

test('Unix RPC: missing model services leave other calls usable; direct context fallback does not claim a binding', async t => {
  const h = makeHostFixture(); t.after(() => h.unload());
  const post = (path, body) => h.uiCall('/api/external-bridge/' + path, 'POST', body);
  const rpc = (method, params) => callBridgeRpc(method, params, { env: { DSH_BRIDGE_ENDPOINT: h.endpointPath } });
  assert.equal((await post('toggle', { enabled: true })).status, 200);
  assert.equal((await post('sessions/authorize', { sessionId, authorized: true })).status, 200);
  await assert.rejects(rpc('list_models'), { code: 'UNAVAILABLE' });
  assert.equal((await rpc('read_recent', { sessionId })).messages[0].text, 'Ready');
  h.ctx.llm = catalog([]);
  assert.deepEqual(await rpc('list_models'), { providers });
  let selected = null;
  h.agent1.model = { current: () => selected, select: value => { selected = value; } };
  h.ctx.sessions = { async flush(session) { return session === h.agent1.session; } };
  assert.deepEqual(await rpc('session_model', { ...set, expectedSelection: null, callerConversationId: 'agy-one' }), saved);
  assert.deepEqual(selected, next);
  assert.equal((await rpc('list_authorized_sessions')).sessions[0].boundTo, null);
});

test('list_models enumerates only requested providers and returns an explicit public field list', async t => {
  const h = fixture(t), list = params => h.core.dispatchRpc('list_models', params);
  assert.deepEqual(await list({ provider: 'p' }), { providers: [providers[0]] });
  assert.deepEqual(h.calls.splice(0), ['providers', 'p']);
  assert.deepEqual(await list(), { providers });
  assert.deepEqual(h.calls.splice(0), ['providers', 'p', 'q']);
  await assert.rejects(list({ provider: 'missing' }), missing);
  assert.deepEqual(h.calls.splice(0), ['providers']);
  for (const provider of ['', ' ', 'p\0', 'x\ny', 'p\u200b', 1, {}, null]) await assert.rejects(list({ provider }), invalid);
  await assert.rejects(list({ model: 'new' }), invalid);
  assert.deepEqual(h.calls, []);
  h.services.llm.listProviders = () => [{ id: 'q', name: 'Second', ...secret }];
  h.services.llm.listModels = async () => [{ id: 'legacy', name: 'Legacy', inputModalities: ['text'], ...secret }];
  assert.deepEqual(await list(), { providers: [{ id: 'q', displayName: 'Second', models: [
    { id: 'legacy', name: 'Legacy', input: ['text'], reasoningEfforts: [], contextWindow: null, maxTokens: null },
  ] }] });
  h.services.llm.listModels = fail;
  await rejectsPrivate(list(), unavailable);
  delete h.services.llm;
  await assert.rejects(list(), unavailable);
  Object.defineProperty(h.ctx, 'llm', { get() { throw new Error(secret.apiKey); } });
  await rejectsPrivate(list(), unavailable);
});

test('list_models resolves public model details concurrently, falling back only for the failed model', async t => {
  const h = fixture(t), llm = h.services.llm, gate = Promise.withResolvers(), seen = [];
  const fallback = { ...model, id: 'legacy' };
  llm.listModels = async () => [{ ...model, ...secret }, { ...fallback, ...secret }];
  llm.resolveModelInfo = async (provider, id, signal) => {
    seen.push([provider, id, signal]); await gate.promise;
    if (id === 'legacy') return fail();
    return { ...secret, reasoning: { efforts: [{ id: 'medium', ...secret }, { id: '' }, { id: 42 }] },
      context: { contextWindow: 32768, ...secret }, defaultMaxTokens: 2048, inputModalities: ['text', secret] };
  };
  const cancel = new AbortController();
  const result = h.core.dispatchRpc('list_models', { provider: 'p' }, cancel.signal);
  await nextTick();
  assert.deepEqual(seen.map(([p, id]) => [p, id]), [['p', 'new'], ['p', 'legacy']]);
  assert.ok(seen.every(([, , signal]) => signal instanceof AbortSignal && !signal.aborted));
  gate.resolve();
  assert.deepEqual(await result, { providers: [{ ...providers[0], models: [
    { ...model, reasoningEfforts: ['medium'], contextWindow: 32768, maxTokens: 2048, input: ['text'] }, fallback,
  ] }] });
  llm.resolveModelInfo = async () => { cancel.abort(); return fail(); };
  await assert.rejects(h.core.dispatchRpc('list_models', { provider: 'p' }, cancel.signal), { code: 'ABORTED', statusCode: 499 });
});

test('list_models isolates a failed provider only when another provider succeeds', async t => {
  const h = fixture(t), llm = h.services.llm, list = params => h.core.dispatchRpc('list_models', params);
  llm.listModels = async id => id === 'p' ? fail() : [];
  assert.deepEqual(await list(), { providers: [providers[1]] });
  await rejectsPrivate(list({ provider: 'p' }), unavailable);
  llm.listModels = fail;
  await rejectsPrivate(list(), unavailable);
  llm.listProviders = () => [];
  assert.deepEqual(await list(), { providers: [] });
});

test('set resolves model info only for the chosen model and only with an explicit tier', async t => {
  const h = fixture(t), llm = h.services.llm, selection = { provider: 'p', model: 'new' }, seen = [];
  llm.listModels = async () => [{ id: 'unrelated' }, model];
  llm.resolveModelInfo = async (provider, id) => { seen.push([provider, id]); return { serviceTiers: ['priority'] }; };
  assert.deepEqual(await h.rpc({ sessionId, action: 'set', ...selection }), { ...saved, selection });
  assert.deepEqual(seen, []);
  assert.deepEqual(await h.rpc(set), saved);
  assert.deepEqual(seen, [['p', 'new']]);
});

test('an unadvertised service tier never reaches a root or native member, even for a tier-only change', async t => {
  const h = fixture(t);
  const selection = { provider: 'p', model: 'new', reasoningEffort: 'high' };
  h.lead.selected = h.child.selected = selection;
  // rc.2 has no tier in the durable model selection; a route may still echo the input.
  for (const info of [async () => ({}), undefined]) {
    h.services.llm.resolveModelInfo = info;
    await assert.rejects(h.rpc(set), invalid);
    await assert.rejects(h.rpc({ ...set, target }), invalid);
  }
  assert.deepEqual(h.events, []);
  assert.deepEqual(await h.rpc({ sessionId, target, action: 'set', ...selection }), { ...saved, selection, memberId, target });
  assert.deepEqual(h.events, [['native', memberId, selection]]);
});

async function rejectsPrivate(promise, expected) {
  await assert.rejects(promise, err => {
    assert.equal(err.code, expected.code); assert.equal(err.statusCode, expected.statusCode);
    assert.doesNotMatch(err.message + JSON.stringify(err), /private-token|private\.invalid|PRIVATE_KEY_NAME/);
    return true;
  });
}

test('strict discriminated requests reject extra, malformed and partial selection fields before any effects', async t => {
  const h = fixture(t);
  for (const input of [[], {}, { action: 'status' }, { ...status, action: 'apply' }, { ...status, target: 'Bad Target' },
    { ...status, callerConversationId: 'bad id' }, { ...status, sessionId: 'root\nname' }, { ...status, extra: true },
    { ...status, provider: 'p' }, { ...status, model: 'm' }, { ...status, wake: false }, { ...status, expectedSelection: null },
    { ...status, serviceTier: 'priority' }, { ...status, reasoningEffort: 'high' }, { ...set, wake: 'true' },
    { ...set, provider: '' }, { ...set, model: 'x\0x' }, { ...set, serviceTier: 'fast' }, { ...set, reasoningEffort: 2 },
    { ...set, replyTo: {} }, { ...set, target: {} }, { ...set, callerConversationId: '' },
    { ...set, target, authority: 'user' }, { ...set, target, memberId },
    { sessionId, action: 'set', provider: 'p' }, { sessionId, action: 'set', model: 'new' },
  ]) await assert.rejects(h.rpc(input), invalid, JSON.stringify(input));
  for (const expectedSelection of [[], false, { model: 'old' }, { provider: 'p' }, { ...old, extra: 1 },
    { ...old, model: '' }, { ...old, reasoningEffort: null }, { ...old, serviceTier: 'fast' },
  ]) await assert.rejects(h.rpc({ ...set, expectedSelection }), invalid);
  assert.deepEqual([h.events, h.calls, h.leases], [[], [], []]);
});

test('root authorization, archive, subagent and team boundaries apply to both actions', async t => {
  const h = fixture(t), archived = h.ctx.workspaceRegistry.archivedSessionIds;
  for (const input of [status, set]) {
    h.grants.clear();
    for (const params of [input, { ...input, target }]) await assert.rejects(h.rpc(params), forbidden);
    h.grants.add(sessionId); h.grants.add(memberId);
    await assert.rejects(h.rpc({ ...input, sessionId: memberId }), forbidden);
    await assert.rejects(h.rpc({ ...input, target: 'unknown' }), missing);
    archived.push(sessionId); await assert.rejects(h.rpc(input), forbidden); archived.pop();
    archived.push(memberId); await assert.rejects(h.rpc({ ...input, target }), forbidden); archived.pop();
  }
  assert.deepEqual([h.events, h.leases], [[], []]);
});

test('caller mismatch reports the exact binding before validation or wake; omission or a match never rebinds', async t => {
  const h = fixture(t), boundTo = Object.freeze({ conversationId: 'agy-one', surface: 'cli', title: 'One', boundAt: 123 });
  h.store.getBinding = () => boundTo;
  h.live.delete(memberId);
  for (const params of [set, { ...set, target, wake: true }]) {
    await assert.rejects(h.rpc({ ...params, callerConversationId: 'agy-two' }), { code: 'SESSION_BOUND_CONFLICT', statusCode: 409, boundTo });
  }
  assert.deepEqual([h.calls, h.events, h.leases], [[], [], []]);
  assert.deepEqual((await h.rpc({ ...status, callerConversationId: 'agy-two' })).selection, old);
  assert.deepEqual(await h.rpc(set), saved);
  assert.deepEqual((await h.rpc({ ...status, target, callerConversationId: 'agy-two' })).selection, old);
  assert.deepEqual(await h.rpc({ ...set, callerConversationId: 'agy-one' }), saved);
  assert.deepEqual(await h.rpc({ ...set, target, wake: true, callerConversationId: 'agy-one' }), { ...saved, target, memberId, woke: true });
  assert.ok(!h.events.includes('bind'));
  const changed = { ...boundTo, conversationId: 'agy-two' };
  h.services.llm.resolveCallConfig = async () => { h.store.getBinding = () => changed; };
  await assert.rejects(h.rpc({ ...set, target, wake: true, callerConversationId: 'agy-one' }),
    { code: 'SESSION_BOUND_CONFLICT', statusCode: 409, boundTo: changed });
  assert.equal(h.events.filter(e => e[0] === 'native').length, 1);
});

test('missing services and invalid model routes fail closed before selection; host errors are private', async t => {
  const h = fixture(t), { llm } = h.services;
  delete h.services.llm; await assert.rejects(h.rpc(set), unavailable); h.services.llm = llm;
  delete h.services.sessions; await assert.rejects(h.rpc(set), unavailable); h.services.sessions = h.sessions;
  await assert.rejects(h.rpc({ ...set, provider: 'other' }), missing);
  await assert.rejects(h.rpc({ ...set, model: 'absent' }), missing);
  llm.resolveModelInfo = async () => ({});
  await assert.rejects(h.rpc(set), invalid);
  delete llm.resolveModelInfo;
  llm.resolveCallConfig = fail;
  await rejectsPrivate(h.rpc(set), invalid);
  await rejectsPrivate(h.rpc({ ...set, target }), invalid);
  assert.deepEqual(h.events, []);
});

test('implicit route options stay unset even if call configuration supplies defaults', async t => {
  const h = fixture(t), selection = { provider: 'p', model: 'new' };
  h.services.llm.resolveCallConfig = async () => ({ ...next, ...secret });
  assert.deepEqual(await h.rpc({ sessionId, action: 'set', ...selection }), { ...saved, selection });
  assert.deepEqual(h.lead.selected, selection);
});

for (const member of [false, true]) {
  const address = member ? { target } : {}, identity = member ? { target, memberId } : {};
  const id = member ? memberId : sessionId, name = member ? 'member' : 'root';
  test(name + ' status reads only current() or the cold projection and never wakes implicitly', async t => {
    const h = fixture(t), input = { ...status, ...address };
    const agent = h.live.get(id); agent.selected = { ...next, ...secret };
    delete h.services.llm; delete h.services.sessions;
    assert.deepEqual(await h.rpc(input), { sessionId, ...identity, live: true, status: 'running',
      selection: next, lastUsed: null, pending: false, requiresWake: false });
    h.services.sessionProjections = { snapshot: () => ({ values: { modelSelection: { next, lastUsed: { ...old, ...secret } } } }) };
    assert.deepEqual(await h.rpc(input), { sessionId, ...identity, live: true, status: 'running',
      selection: next, lastUsed: old, pending: true, requiresWake: false });
    assert.deepEqual(h.leases, []);
    h.live.delete(id);
    assert.deepEqual(await h.rpc(input), { sessionId, ...identity, live: false, status: 'persisted',
      selection: old, lastUsed: h.projection.lastUsed, pending: true, requiresWake: true });
    assert.deepEqual(h.leases.map(l => [l.id, l.projectionMode, l.disposed]), member
      ? [[id, 'none', 1], [id, 'all', 1]] : [[id, 'all', 1]]);
    assert.deepEqual([h.calls, h.events, h.audit], [[], [], []]);
    h.services.llm = catalog(h.calls); h.services.sessions = h.sessions;
    delete h.projection.next;
    await assert.rejects(h.rpc({ ...set, ...address }), { code: member ? 'MEMBER_COLD' : 'SESSION_COLD', statusCode: 409 });
    assert.deepEqual(h.events, member ? [] : ['list']);
  });

  test(name + ' live set validates the exact selection and persists only via the intended service', async t => {
    const h = fixture(t);
    if (member) delete h.services.sessions;
    h.services.llm.resolveModelInfo = async (provider, model, signal) => {
      assert.ok(signal instanceof AbortSignal); h.calls.push([provider, model]); return { serviceTiers: ['default', 'priority'] };
    };
    assert.deepEqual(await h.rpc({ ...set, ...address, expectedSelection: old, wake: true }), { ...saved, ...identity });
    assert.deepEqual(h.calls, ['providers', 'p', next, ['p', 'new']]);
    assert.deepEqual(h.events, member ? [['native', id, next]] : [['select', id, next], ['flush', id]]);
    assert.equal(h.audit.length, 1);
    assert.equal(h.audit[0].action, 'session_model_set'); assert.equal(h.audit[0].sessionId, sessionId); assert.equal(h.audit[0].ok, true);
  });
}

test('cold observation rechecks lineage and authorization and always releases rejected leases', async t => {
  const h = fixture(t); h.live.delete(memberId);
  const query = h.ctx.sessionQuery, observe = query.observeSession;
  query.observeSession = async (id, opts) => {
    const lease = await observe(id, opts);
    if (opts.projectionMode === 'all') lease.header.parentSession = 'foreign';
    return lease;
  };
  await assert.rejects(h.rpc({ ...status, target }), forbidden);
  h.live.delete(sessionId); query.observeSession = observe;
  delete h.projection.next;
  await assert.rejects(h.rpc(status), unavailable);
  h.projection.next = old;
  query.observeSession = async (...args) => { const lease = await observe(...args); h.grants.clear(); return lease; };
  await assert.rejects(h.rpc(status), forbidden);
  assert.ok(h.leases.length >= 4); assert.deepEqual(h.events, []);
});

test('CAS compares the whole selection, including null, and rechecks after async validation', async t => {
  const h = fixture(t);
  for (const expectedSelection of [null, { ...old, reasoningEffort: 'high' }, { ...old, serviceTier: 'priority' }]) {
    await assert.rejects(h.rpc({ ...set, expectedSelection }), conflict);
  }
  h.services.llm.resolveCallConfig = async () => { h.lead.selected = next; };
  await assert.rejects(h.rpc({ ...set, expectedSelection: old }), conflict);
  const cancel = new AbortController();
  h.services.llm.resolveCallConfig = async () => cancel.abort();
  await assert.rejects(h.rpc(set, cancel.signal), { code: 'ABORTED', statusCode: 499 });
  h.services.llm.resolveCallConfig = async () => { h.members.get(h.child).name = 'changed'; };
  await assert.rejects(h.rpc({ ...set, target }), forbidden);
  assert.deepEqual(h.events, []);
});

test('concurrent sets serialize through flush; the losing stale CAS cannot select or audit success', async t => {
  const h = fixture(t), gate = Promise.withResolvers();
  h.sessions.flush = async () => { h.events.push('flushing'); return gate.promise; };
  let settled = 0;
  const attempt = () => h.rpc({ ...set, expectedSelection: old }).finally(() => settled++);
  const first = attempt(), second = assert.rejects(attempt(), conflict);
  await nextTick();
  assert.equal(settled, 0); assert.deepEqual(h.events, [['select', sessionId, next], 'flushing']);
  assert.ok(!h.audit.some(a => a.ok));
  gate.resolve(true); assert.deepEqual(await first, saved); await second;
  assert.deepEqual(h.events, [['select', sessionId, next], 'flushing']);
  assert.equal(h.audit.filter(a => a.ok).length, 1);
});

test('cold root without CAS restores an ordinary persisted session even without model projections', async t => {
  const h = fixture(t); h.live.delete(sessionId); delete h.ctx.sessionQuery.observeSession;
  const input = { ...set, wake: true };
  h.lead.session.header.origin = 'subagent';
  await assert.rejects(h.rpc(input), forbidden);
  assert.deepEqual(h.events.splice(0), ['list']);
  delete h.lead.session.header.origin;
  assert.deepEqual(await h.rpc(input), { ...saved, woke: true });
  assert.deepEqual(h.events, ['list', ['resolve', sessionId], ['select', sessionId, next], ['flush', sessionId]]);
});

test('cold root wake requires persistence, rechecks grant and CAS on resume, and never sends or binds', async t => {
  const input = { ...set, wake: true, expectedSelection: old, callerConversationId: 'agy-one' };
  const h = fixture(t); h.live.delete(sessionId);
  const list = h.ctx.sessionQuery.listSessions;
  h.ctx.sessionQuery.listSessions = async () => [];
  await assert.rejects(h.rpc(input), missing);
  h.ctx.sessionQuery.listSessions = async () => [{ header: h.lead.session.header, live: false, persisted: false }];
  await assert.rejects(h.rpc(input), missing);
  assert.deepEqual(h.events, []);
  h.ctx.sessionQuery.listSessions = list;
  assert.deepEqual(await h.rpc(input), { ...saved, woke: true });
  assert.deepEqual(h.events, ['list', ['resolve', sessionId], ['select', sessionId, next], ['flush', sessionId]]);
  for (const revoke of [true, false]) {
    const g = fixture(t); g.live.delete(sessionId);
    const resume = g.ctx.sessionController.resolveAgent;
    g.ctx.sessionController.resolveAgent = async id => {
      const result = await resume(id);
      if (revoke) g.grants.clear(); else g.lead.selected = next;
      return result;
    };
    await assert.rejects(g.rpc(input), revoke ? forbidden : conflict);
    assert.deepEqual(g.events, ['list', ['resolve', sessionId]]);
  }
});

test('coded host errors from catalog access and cold observation disposal stay private', async t => {
  const h = fixture(t);
  const raise = code => { throw Object.assign(new Error(secret.apiKey), { code, statusCode: 403 }); };
  Object.defineProperty(h.services.llm, 'listModels', { get: () => raise('FORBIDDEN') });
  await rejectsPrivate(h.core.dispatchRpc('list_models'), unavailable);
  await rejectsPrivate(h.rpc(set), unavailable);
  const { observeSession } = h.ctx.sessionQuery;
  h.ctx.sessionQuery.observeSession = async (...args) => {
    const lease = await observeSession(...args);
    const dispose = lease[Symbol.dispose].bind(lease);
    lease[Symbol.dispose] = () => { dispose(); raise('EIO'); };
    return lease;
  };
  h.live.delete(memberId); await rejectsPrivate(h.rpc({ ...status, target }), unavailable);
  h.live.delete(sessionId); await rejectsPrivate(h.rpc(status), unavailable);
  assert.deepEqual(h.leases.map(l => [l.id, l.projectionMode]), [[memberId, 'none'], [sessionId, 'all']]);
  assert.deepEqual(h.events, []);
});

const wake = { ...set, target, expectedSelection: old, wake: true };
const memberSaved = { ...saved, woke: true, memberId, target };
test('cold member: null projection matches explicit null, not an inferred agent default', async t => {
  for (const explicit of [true, false]) {
    const h = fixture(t); h.live.delete(memberId); delete h.services.sessions;
    h.projection.next = h.projection.lastUsed = null;
    const input = { ...set, target, wake: true };
    await assert.rejects(h.rpc(wake), conflict);
    assert.deepEqual([h.calls, h.events], [[], []]);
    assert.deepEqual(await h.rpc(explicit ? { ...input, expectedSelection: null } : input), memberSaved);
    assert.deepEqual(h.events, [['native', memberId, next]]);
  }
});

test('live and cold member CAS reject an external selection change during model validation', async t => {
  for (const cold of [false, true]) {
    const h = fixture(t);
    if (cold) h.live.delete(memberId);
    h.services.llm.resolveCallConfig = async () => {
      if (cold) h.projection.next = next; else h.child.selected = next;
    };
    await assert.rejects(h.rpc(wake), conflict);
    assert.deepEqual(h.events, []);
    assert.ok(!h.audit.some(a => a.ok));
  }
});

test('cold member: native maintenance survives temporary disposal and serializes stale CAS without a message', async t => {
  const h = fixture(t), gate = Promise.withResolvers(); h.live.delete(memberId);
  const select = h.teams.selectModel;
  h.teams.selectModel = async (id, selection, authority, signal) => {
    const result = await select(id, selection, authority, signal);
    h.core.onAgentCreated(h.child);
    h.live.set(id, h.child);
    await gate.promise;
    h.projection.next = result;
    h.live.delete(id); h.core.onAgentDisposed(h.child);
    assert.equal(signal.aborted, false);
    return result;
  };
  let settled = 0;
  const attempt = () => h.rpc(wake).finally(() => settled++);
  const first = attempt(), second = assert.rejects(attempt(), conflict);
  await nextTick();
  assert.equal(settled, 0); assert.deepEqual(h.events, [['native', memberId, next]]);
  assert.deepEqual(h.audit, []);
  gate.resolve();
  assert.deepEqual(await first, memberSaved); await second;
  assert.deepEqual(h.events, [['native', memberId, next]]);
  assert.equal(h.audit.filter(a => a.ok).length, 1);
  assert.equal(h.live.has(memberId), false);
});

test('member becoming cold before the native receipt is still confirmed by the authorized roster', async t => {
  const h = fixture(t), select = h.teams.selectModel;
  h.teams.selectModel = async (...args) => {
    const result = await select(...args);
    h.live.delete(memberId); h.core.onAgentDisposed(h.child);
    return result;
  };
  assert.deepEqual(await h.rpc({ ...set, target }), { ...saved, memberId, target });
  assert.deepEqual(h.events, [['native', memberId, next]]);
});

test('native member selection: Lead disposal and revocation abort persistence without a success audit', async t => {
  for (const revoke of [false, true]) {
    const h = fixture(t); h.live.delete(memberId);
    let aborted;
    h.teams.selectModel = async (id, selection, authority, signal) => {
      if (revoke) { h.grants.clear(); h.core.onSessionRevoked(sessionId); }
      else h.core.onAgentDisposed(h.lead);
      aborted = signal.aborted;
      return selection;
    };
    await assert.rejects(h.rpc(wake), unconfirmed);
    assert.equal(aborted, true);
    assert.deepEqual(h.audit.map(a => [a.action, a.sessionId, a.ok]), [['session_model_set', sessionId, false]]);
  }
});

test('a binding switch cancels in-flight native maintenance only for an incompatible named caller', async t => {
  for (const callerConversationId of ['agy-one', undefined]) {
    const h = fixture(t); h.live.delete(memberId);
    let binding = { conversationId: 'agy-one' };
    h.store.getBinding = () => binding;
    let cancelled;
    h.teams.selectModel = async (_id, selection, _authority, signal) => {
      binding = { conversationId: 'agy-two' };
      h.core.cancelIncompatibleTeamSends(sessionId, binding);
      cancelled = signal.aborted;
      return selection;
    };
    if (callerConversationId) await assert.rejects(h.rpc({ ...wake, callerConversationId }), unconfirmed);
    else assert.deepEqual(await h.rpc(wake), memberSaved);
    assert.equal(cancelled, Boolean(callerConversationId));
    assert.deepEqual(h.audit.map(a => a.ok), [!callerConversationId]);
  }
});

test('native member selection: wrong receipt and service errors stay private and are audited once', async t => {
  for (const [code, error] of [[null, unconfirmed], ['PERSISTENCE_UNCONFIRMED', unconfirmed],
    ['UNAUTHORIZED', forbidden], ['UNKNOWN_MODEL', invalid], ['EIO', { code: 'TEAM_UNAVAILABLE', statusCode: 503 }]]) {
    const h = fixture(t); h.live.delete(memberId);
    h.teams.selectModel = async () => {
      h.events.push('attempt');
      if (!code) return { ...next, ...secret, serviceTier: 'default' };
      throw Object.assign(new Error(secret.apiKey), { code });
    };
    await rejectsPrivate(h.rpc(wake), error);
    assert.deepEqual(h.events, ['attempt']);
    assert.deepEqual(h.audit.map(a => [a.action, a.sessionId, a.ok]), [['session_model_set', sessionId, false]]);
  }
});

test('live set does not claim success after select throws, drops a tier or cannot persist', async t => {
  for (const failure of ['append', 'tier', 'flush']) {
    const h = fixture(t);
    if (failure === 'append') h.lead.model.select = () => { throw new Error(secret.apiKey); };
    if (failure === 'tier') h.lead.model.select = ({ serviceTier, ...partial }) => { h.lead.selected = partial; };
    if (failure === 'flush') h.sessions.flush = fail;
    await rejectsPrivate(h.rpc(set), unconfirmed);
    assert.ok(!h.audit.some(a => a.ok));
  }
});
