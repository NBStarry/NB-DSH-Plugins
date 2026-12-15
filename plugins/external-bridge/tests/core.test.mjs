import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createBridgeStore } from '../store.js';
import { createBridgeCore, MESSAGE_SOURCE_KIND } from '../core.js';

function makeHarness(options) {
  const dir = mkdtempSync(join(tmpdir(), 'eb-core-test-'));
  const store = createBridgeStore({ directory: dir });
  const liveAgents = new Map();
  const persisted = new Map();
  const archived = new Set();
  const titles = new Map();

  function makeAgent(id, { status = 'idle', origin, delegationDepth, subagentDepth, events = [] } = {}) {
    const steered = [];
    const followups = [];
    const cancels = [];
    const session = {
      id,
      header: { id, cwd: '/workspace', ...(origin ? { origin } : {}), ...(delegationDepth !== undefined ? { delegationDepth } : {}) },
      snapshotEvents: () => events,
    };
    const agent = {
      id,
      status,
      options: subagentDepth !== undefined ? { subagentDepth } : {},
      session,
      steered,
      followups,
      cancels,
      steer(msg) { steered.push(msg); agent.status = 'running'; },
      followup(msg) { followups.push(msg); agent.status = 'running'; },
      cancel(cause, opts) { cancels.push({ cause, opts }); agent.status = 'idle'; },
    };
    return agent;
  }

  const ctx = {
    agents: { get: (id) => liveAgents.get(id) },
    workspaceRegistry: { get archivedSessionIds() { return [...archived]; } },
    sessionQuery: {
      async listSessions() {
        const rows = [];
        for (const agent of liveAgents.values()) rows.push({ header: agent.session.header, live: true });
        for (const rec of persisted.values()) {
          if (!liveAgents.has(rec.header.id)) rows.push({ header: rec.header, live: false });
        }
        return rows;
      },
      async readTitle(id) { return titles.has(id) ? { title: titles.get(id) } : null; },
      async observeSession(id) {
        const rec = persisted.get(id);
        if (!rec) throw new Error('missing');
        return { header: rec.header, snapshotEvents: () => rec.events ?? [], [Symbol.dispose]() {} };
      },
    },
    sessionController: {
      async resolveAgent(id) {
        if (liveAgents.has(id)) return { agent: liveAgents.get(id) };
        const rec = persisted.get(id);
        if (!rec) return { error: 'not found' };
        const agent = makeAgent(id, { events: rec.events ?? [] });
        liveAgents.set(id, agent);
        return { agent };
      },
    },
  };

  const core = createBridgeCore(ctx, store, options);
  return {
    dir, store, core, ctx, liveAgents, persisted, archived, titles, makeAgent,
    cleanup() { core.close(); rmSync(dir, { recursive: true, force: true }); },
  };
}

test('enforces explicit authorization, hides unauthorized sessions, blocks subagents/archived, and has no create_session', async () => {
  const h = makeHarness();
  try {
    const s1 = h.makeAgent('s-1');
    const s2 = h.makeAgent('s-2');
    const sub = h.makeAgent('s-sub', { origin: 'subagent', delegationDepth: 1 });
    const arch = h.makeAgent('s-arch');
    h.liveAgents.set('s-1', s1);
    h.liveAgents.set('s-2', s2);
    h.liveAgents.set('s-sub', sub);
    h.liveAgents.set('s-arch', arch);
    h.archived.add('s-arch');
    h.titles.set('s-1', 'Main task');
    h.titles.set('s-2', 'Private chat');

    // Disabled bridge rejects everything.
    await assert.rejects(() => h.core.listAuthorizedSessions(), (err) => err.code === 'BRIDGE_DISABLED');

    await h.store.setEnabled(true);
    // Neither session authorized yet -> empty list and FORBIDDEN on send.
    assert.deepEqual(await h.core.listAuthorizedSessions(), { sessions: [], push: { enabled: false, mode: 'direct', relays: [] } });
    await assert.rejects(() => h.core.sendMessage({ sessionId: 's-1', text: 'hi' }), (err) => err.code === 'FORBIDDEN');

    // Subagent and archived sessions cannot pass eligibility inspection.
    await assert.rejects(() => h.core.inspectSessionEligibility('s-sub'), (err) => err.code === 'FORBIDDEN');
    await assert.rejects(() => h.core.inspectSessionEligibility('s-arch'), (err) => err.code === 'FORBIDDEN');

    // Authorize only s-1.
    await h.store.setSessionAuthorization('s-1', { authorized: true });
    const listed = await h.core.listAuthorizedSessions();
    assert.equal(listed.sessions.length, 1);
    assert.equal(listed.sessions[0].sessionId, 's-1');
    assert.equal(listed.sessions[0].title, 'Main task');

    // s-2 remains invisible and forbidden.
    await assert.rejects(() => h.core.sendMessage({ sessionId: 's-2', text: 'nope' }), (err) => err.code === 'FORBIDDEN');

    // No create_session method exists.
    await assert.rejects(() => h.core.dispatchRpc('create_session', {}), (err) => err.code === 'METHOD_NOT_FOUND');
  } finally {
    h.cleanup();
  }
});

test('session list is shared for 30 seconds and eligibility refreshes a cached miss once', async t => {
  let now = 1000;
  const h = makeHarness({ now: () => now }); t.after(() => h.cleanup());
  const row = id => ({ header: { id, cwd: '/synthetic' }, live: false });
  let records = [row('old')], reads = 0;
  const first = Promise.withResolvers();
  h.ctx.sessionQuery.listSessions = async () => { if (++reads === 1) await first.promise; return records; };
  await h.store.setEnabled(true);
  await h.store.setSessionAuthorization('old', { authorized: true });
  const one = h.core.listAuthorizedSessions(), two = h.core.inspectSessionEligibility('old');
  first.resolve();
  assert.equal((await one).sessions[0].sessionId, 'old');
  assert.equal((await two).sessionId, 'old');
  assert.equal(reads, 1);
  now += 29_999;
  await h.core.listAuthorizedSessions();
  assert.equal(reads, 1);
  now++;
  await h.core.listAuthorizedSessions();
  assert.equal(reads, 2);
  records = [row('old'), row('new')];
  assert.equal((await h.core.inspectSessionEligibility('new')).sessionId, 'new');
  assert.equal(reads, 3);
  await assert.rejects(h.core.inspectSessionEligibility('missing'), { code: 'FORBIDDEN' });
  assert.equal(reads, 4, 'cached miss forces only one scan');
  now += 30_000;
  await assert.rejects(h.core.inspectSessionEligibility('missing'), { code: 'FORBIDDEN' });
  assert.equal(reads, 5, 'fresh scan miss is not repeated');
});

test('cold send verifies a fresh directory even when a cached listing still has the session', async t => {
  const h = makeHarness({ now: () => 1000 }); t.after(() => h.cleanup());
  const id = 'cold';
  await h.store.setEnabled(true);
  await h.store.setSessionAuthorization(id, { authorized: true });
  h.persisted.set(id, { header: { id, cwd: '/synthetic' }, events: [] });
  let reads = 0, wakes = 0;
  const original = h.ctx.sessionQuery.listSessions;
  h.ctx.sessionQuery.listSessions = (...args) => { reads++; return original(...args); };
  assert.equal((await h.core.listAuthorizedSessions()).sessions[0].sessionId, id);
  h.persisted.delete(id);
  h.ctx.sessionController.resolveAgent = async () => { wakes++; assert.fail('must not resume deleted session'); };
  await assert.rejects(h.core.sendMessage({ sessionId: id, text: 'synthetic message' }), { code: 'NOT_FOUND' });
  assert.equal(reads, 2);
  assert.equal(wakes, 0);
});

test('send defaults to steer, supports followup and idempotency, wakes cold authorized sessions, and cancels runaway turns', async () => {
  const h = makeHarness();
  try {
    await h.store.setEnabled(true);
    const s1 = h.makeAgent('s-1', { status: 'running' });
    h.liveAgents.set('s-1', s1);
    await h.store.setSessionAuthorization('s-1', { authorized: true });

    // Default mode is steer.
    const r1 = await h.core.sendMessage({ sessionId: 's-1', text: 'change direction', requestId: 'req-1' });
    assert.equal(r1.accepted, true);
    assert.equal(r1.mode, 'steer');
    assert.equal(r1.wasRunning, true);
    assert.equal(s1.steered.length, 1);
    assert.equal(s1.steered[0].source.kind, MESSAGE_SOURCE_KIND);
    assert.equal(s1.steered[0].source.mode, 'steer');

    // Idempotent retry does not double-send.
    const r1Dup = await h.core.sendMessage({ sessionId: 's-1', text: 'change direction', requestId: 'req-1' });
    assert.equal(r1Dup.deduplicated, true);
    assert.equal(s1.steered.length, 1);

    // Explicit followup mode.
    const r2 = await h.core.sendMessage({ sessionId: 's-1', text: 'after this turn', mode: 'followup' });
    assert.equal(r2.mode, 'followup');
    assert.equal(s1.followups.length, 1);

    // Cancel runaway turn defaults to clearQueue=true (keepInbox=false).
    const c1 = await h.core.cancelTurn({ sessionId: 's-1' });
    assert.equal(c1.cancelled, true);
    assert.equal(s1.cancels.length, 1);
    assert.deepEqual(s1.cancels[0], { cause: { kind: 'user' }, opts: { keepInbox: false } });

    // Cancel when already idle is a safe no-op.
    const c2 = await h.core.cancelTurn({ sessionId: 's-1' });
    assert.equal(c2.cancelled, false);
    assert.equal(c2.status, 'idle');

    // Cold persisted authorized session is woken via resolveAgent without creating a new session.
    h.persisted.set('s-cold', { header: { id: 's-cold', cwd: '/repo' }, events: [] });
    await h.store.setSessionAuthorization('s-cold', { authorized: true });
    const coldRes = await h.core.sendMessage({ sessionId: 's-cold', text: 'wake up' });
    assert.equal(coldRes.accepted, true);
    assert.equal(h.liveAgents.get('s-cold').steered.length, 1);
  } finally {
    h.cleanup();
  }
});

test('replyTo is optional, validates only an existing address, and scopes idempotency by DSH and AGY IDs', async () => {
  const h = makeHarness();
  try {
    await h.store.setEnabled(true);
    const s = h.makeAgent('s-1'); h.liveAgents.set(s.id, s);
    await h.store.setSessionAuthorization(s.id, { authorized: true });
    const base = { sessionId: s.id, text: 'original task', requestId: 'same-key' };
    for (const replyTo of [null, [], {}, { conversationId: 'x\n' }, { conversationId: '-x' }, { conversationId: 'z'.repeat(129) },
      { conversationId: 'x', title: 12 }, { conversationId: 'x', title: 'z'.repeat(121) },
      { conversationId: 'x', surface: 'desktop' }, { conversationId: 'x', agentapiPath: '/not-allowed' }]) {
      await assert.rejects(() => h.core.sendMessage({ ...base, replyTo }), { code: 'INVALID_REQUEST' });
    }
    assert.equal(s.steered.length, 0);
    const a = { ...base, replyTo: { conversationId: 'caller:A', title: 'Lab\u0000control\u202e', surface: 'ide' } };
    const pair = await Promise.all([h.core.sendMessage(a), h.core.sendMessage(a)]);
    assert.equal(pair.filter(result => result.deduplicated).length, 1);
    assert.equal(pair[0].messageId, pair[1].messageId);
    assert.equal(s.steered.length, 1);
    assert.deepEqual(s.steered[0].source, { kind: MESSAGE_SOURCE_KIND, mode: 'steer', requestId: 'same-key',
      senderConversationId: 'caller:A', senderTitle: 'Lab control', senderSurface: 'ide' });
    assert.match(s.steered[0].content[0].text, /^\[From Antigravity: caller:A\]\n\noriginal task$/);
    const other = { ...base, replyTo: { conversationId: 'caller:B' }, mode: 'followup' };
    await assert.rejects(h.core.sendMessage(other), { code: 'SESSION_BOUND_CONFLICT' });
    await assert.rejects(h.core.sendMessage(base), { code: 'SESSION_BOUND_CONFLICT' });
    assert.equal(s.steered.length, 1);
    assert.equal(s.followups.length, 0);
    const second = h.makeAgent('s-2'), unbound = h.makeAgent('s-3');
    for (const agent of [second, unbound]) {
      h.liveAgents.set(agent.id, agent);
      await h.store.setSessionAuthorization(agent.id, { authorized: true });
    }
    const b = await h.core.sendMessage({ ...other, sessionId: second.id });
    const legacy = await h.core.sendMessage({ ...base, sessionId: unbound.id });
    assert.equal(new Set([pair[0].messageId, b.messageId, legacy.messageId]).size, 3);
    assert.equal(second.followups[0].source.senderConversationId, 'caller:B');
    assert.equal(unbound.steered[0].source.senderConversationId, undefined);
    assert.equal(unbound.steered[0].content[0].text, base.text);
  } finally { h.cleanup(); }
});

test('approval waterfall races Desktop UI and MCP, aborts UI when MCP decides, and works when UI is unavailable', async () => {
  const h = makeHarness();
  try {
    await h.store.setEnabled(true);
    const s1 = h.makeAgent('s-1', { status: 'running' });
    h.liveAgents.set('s-1', s1);
    await h.store.setSessionAuthorization('s-1', { authorized: true, allowApproval: true });

    // Case 1: MCP approves first -> cancels UI signal and returns allowed-once.
    let capturedUiSignal = null;
    const req1 = { agent: s1, toolName: 'bash', callId: 'c1', reason: 'run tests', signal: new AbortController().signal };
    const approvalPromise1 = h.core.handleApprovalRequest(req1, () => {
      capturedUiSignal = req1.signal;
      return new Promise(() => {}); // UI never clicks
    });
    const pending1 = (await h.core.listAuthorizedSessions()).sessions[0].pendingApprovals;
    assert.equal(pending1.length, 1);
    assert.equal(pending1[0].toolName, 'bash');
    assert.equal(capturedUiSignal.aborted, false);

    const decision = h.core.decideApproval({ sessionId: 's-1', approvalId: pending1[0].approvalId, decision: 'allow' });
    assert.equal(decision.outcome, 'allowed-once');
    assert.equal(await approvalPromise1, 'allowed-once');
    assert.equal(capturedUiSignal.aborted, true);

    // Case 2: No Desktop UI connected (next returns 'unavailable' immediately) -> stays open for MCP reject.
    const req2 = { agent: s1, toolName: 'bash', callId: 'c2', reason: 'rm -rf', signal: new AbortController().signal };
    const approvalPromise2 = h.core.handleApprovalRequest(req2, () => Promise.resolve('unavailable'));
    await new Promise((r) => setTimeout(r, 15));
    const pending2 = (await h.core.listAuthorizedSessions()).sessions[0].pendingApprovals;
    assert.equal(pending2.length, 1);
    h.core.decideApproval({ sessionId: 's-1', approvalId: pending2[0].approvalId, decision: 'reject' });
    assert.equal(await approvalPromise2, 'rejected');

    // Case 3: Unauthorized session bypasses bridge completely.
    const s2 = h.makeAgent('s-2', { status: 'running' });
    h.liveAgents.set('s-2', s2);
    const req3 = { agent: s2, toolName: 'bash', reason: 'test' };
    const out3 = await h.core.handleApprovalRequest(req3, () => Promise.resolve('allowed-once'));
    assert.equal(out3, 'allowed-once');
    assert.equal(h.core.pendingSummary().approvals.length, 0);
  } finally {
    h.cleanup();
  }
});

test('interactive questions waterfall validates answers, and waitTurn wakes on turn/end or revocation', async () => {
  const h = makeHarness();
  try {
    await h.store.setEnabled(true);
    const events = [
      { seq: 1, type: 'user/message', time: 100, data: { content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } } },
      { seq: 2, type: 'assistant/message', time: 200, data: { turn: 1, message: { content: [{ type: 'text', text: 'working on it' }] } } },
    ];
    const s1 = h.makeAgent('s-1', { status: 'running', events });
    h.liveAgents.set('s-1', s1);
    await h.store.setSessionAuthorization('s-1', { authorized: true, allowApproval: true });

    // Question race with MCP answering.
    const qReq = {
      agent: s1,
      questions: [{ id: 'q1', header: 'Plan', question: 'Approve plan?', options: [{ label: 'Approve' }, { label: 'Reject' }] }],
      signal: new AbortController().signal,
    };
    const qPromise = h.core.handleQuestionRequest(qReq, () => new Promise(() => {}));
    const pendingQ = (await h.core.listAuthorizedSessions()).sessions[0].pendingQuestions;
    assert.equal(pendingQ.length, 1);

    // Invalid option rejected.
    assert.throws(() => h.core.answerQuestion({
      sessionId: 's-1', questionRequestId: pendingQ[0].questionRequestId, answers: [{ id: 'q1', selected: ['Bogus'] }],
    }), (err) => err.code === 'INVALID_REQUEST');

    // Valid answer resolves.
    h.core.answerQuestion({
      sessionId: 's-1', questionRequestId: pendingQ[0].questionRequestId, answers: [{ id: 'q1', selected: ['Approve'] }],
    });
    assert.deepEqual(await qPromise, { answers: [{ id: 'q1', selected: ['Approve'] }] });

    // waitTurn wakes on turn/end.
    const waiting = h.core.waitTurn({ sessionId: 's-1', sinceSeq: 2, timeoutMs: 5000 });
    events.push({ seq: 3, type: 'turn/end', time: 300, data: { turn: 1, reason: { kind: 'completed' } } });
    s1.status = 'idle';
    h.core.onSessionEvent(s1.session, events[2]);
    const waited = await waiting;
    assert.equal(waited.event, 'turn_end');
    assert.equal(waited.turnEnd.kind, 'completed');

    // readRecent returns bounded messages.
    const recent = await h.core.readRecent({ sessionId: 's-1' });
    assert.equal(recent.messages.length, 2);
    assert.equal(recent.lastTurnEnd.kind, 'completed');

    // Revoking authorization aborts active waiter immediately.
    s1.status = 'running';
    const waiting2 = h.core.waitTurn({ sessionId: 's-1', sinceSeq: 3, timeoutMs: 5000 });
    await h.store.setSessionAuthorization('s-1', { authorized: false });
    h.core.onSessionRevoked('s-1');
    await assert.rejects(() => waiting2, (err) => err.code === 'FORBIDDEN');
  } finally {
    h.cleanup();
  }
});

test('cold reads use observation events and never report a missing event stream as empty', async () => {
  const h = makeHarness();
  try {
    const sessionId = 'cold'; let disposed = 0;
    h.persisted.set(sessionId, { header: { id: sessionId } });
    await h.store.setEnabled(true); await h.store.setSessionAuthorization(sessionId, { authorized: true });
    const obs = { header: { id: sessionId }, events: [{ seq: 3, type: 'user/message', time: 1,
      data: { role: 'user', content: [{ type: 'text', text: 'cold fixture' }] } }], [Symbol.dispose]() { disposed++; } };
    h.ctx.sessionQuery.observeSession = async () => obs;
    assert.equal((await h.core.readRecent({ sessionId })).messages[0].text, 'cold fixture');
    delete obs.events;
    await assert.rejects(h.core.readRecent({ sessionId }), { code: 'UNAVAILABLE', statusCode: 502 });
    assert.equal(disposed, 2);
  } finally { h.cleanup(); }
});

test('listAuthorizedSessions uses zero-IO title projections and batches cache misses via readTitleSnapshots', async () => {
  const h = makeHarness();
  try {
    await h.store.setEnabled(true);
    const live = h.makeAgent('live-1');
    h.liveAgents.set('live-1', live);
    h.persisted.set('cold-cached', { header: { id: 'cold-cached', cwd: '/tmp' } });
    h.persisted.set('cold-miss-1', { header: { id: 'cold-miss-1', cwd: '/tmp' } });
    h.persisted.set('cold-miss-2', { header: { id: 'cold-miss-2', cwd: '/tmp' } });
    for (const id of ['live-1', 'cold-cached', 'cold-miss-1', 'cold-miss-2']) {
      await h.store.setSessionAuthorization(id, { authorized: true });
    }
    let singleReads = 0;
    const batchCalls = [];
    h.ctx.sessionProjections = {
      getProjections(session, keys) {
        assert.deepEqual(keys, ['title']);
        if (session.id === 'live-1') return { values: { title: 'Live Title' } };
        return undefined;
      },
      getProjectionsFromCache(header, keys, opts) {
        assert.deepEqual(keys, ['title']);
        assert.equal(opts?.acceptLowerFormatVersion, true);
        if (header.id === 'cold-cached') return { values: { title: 'Cached Cold Title' } };
        return undefined;
      },
    };
    h.ctx.sessionQuery.readTitle = async () => { singleReads++; return { title: 'Slow Single' }; };
    h.ctx.sessionQuery.readTitleSnapshots = async (ids) => {
      batchCalls.push([...ids]);
      return ids.map(id => id === 'cold-miss-1'
        ? { sessionId: id, status: 'fulfilled', value: { title: { title: 'Batched Title 1' } } }
        : { sessionId: id, status: 'rejected', reason: new Error('unreadable') });
    };

    const res = await h.core.listAuthorizedSessions();
    const byId = new Map(res.sessions.map(s => [s.sessionId, s.title]));
    assert.equal(byId.get('live-1'), 'Live Title');
    assert.equal(byId.get('cold-cached'), 'Cached Cold Title');
    assert.equal(byId.get('cold-miss-1'), 'Batched Title 1');
    assert.equal(byId.get('cold-miss-2'), null);
    assert.equal(singleReads, 0);
    assert.deepEqual(batchCalls, [['cold-miss-1', 'cold-miss-2']]);
  } finally { h.cleanup(); }
});

// Mirrors dsh-api-remotes (AsyncIterable queue) + dsh-api-gateway (deferred signal read,
// projectRemoteEventRequest validation, and synchronous cancelRemoteEvent/finishRemoteEvent).
function makeDeferredRemoteGateway(clients = ['desktop-1', 'web-2']) {
  const buffer = [];
  const pending = new Map();
  const delivered = [];
  const cancelled = [];
  const timeline = [];
  let waiter = null;
  let closed = false;
  let nextId = 1;
  let drainWaiters = [];

  const notifyDrain = () => {
    if (buffer.length > 0) return;
    for (const resolve of drainWaiters.splice(0)) resolve();
  };

  async function* iterate() {
    while (!closed || buffer.length > 0) {
      if (buffer.length === 0) {
        notifyDrain();
        await new Promise((resolve) => { waiter = resolve; });
        waiter = null;
        continue;
      }
      yield buffer.shift();
    }
    notifyDrain();
  }

  const consumer = (async () => {
    for await (const dispatch of iterate()) {
      const req = dispatch.request;
      const proto = Object.getPrototypeOf(req);
      assert.ok(proto === Object.prototype || proto === null, 'request must remain a plain record');
      assert.equal(Object.getOwnPropertySymbols(req).length, 0, 'must not add symbol properties');
      const signal = req.signal;
      assert.ok(signal === undefined || signal instanceof AbortSignal, 'request.signal must be undefined or AbortSignal');
      for (const key of Object.getOwnPropertyNames(req)) {
        if (key === 'agent' || key === 'signal') continue;
        assert.equal(Object.getOwnPropertyDescriptor(req, key).enumerable, true, `key ${key} must stay enumerable`);
        assert.doesNotThrow(() => JSON.stringify(req[key]), `key ${key} must stay JSON-serializable`);
      }

      const id = `ev-${nextId++}`;
      const entry = { id, dispatch, signal, clients: [], onAbort: null };
      const finish = (pushCancel) => {
        if (pending.get(id) !== entry) return false;
        pending.delete(id);
        if (entry.onAbort) signal.removeEventListener('abort', entry.onAbort);
        if (pushCancel) {
          for (const client of entry.clients) {
            cancelled.push({ client, eventId: id });
            timeline.push(`cancel:${client}:${id}`);
          }
        }
        return true;
      };
      const abort = () => {
        const reason = signal?.reason ?? new Error('aborted');
        if (!finish(true)) return;
        dispatch.reject(reason);
      };
      pending.set(id, entry);
      if (signal) {
        entry.onAbort = abort;
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) {
          abort();
          continue;
        }
      }
      entry.clients = [...clients];
      for (const client of entry.clients) {
        delivered.push({ client, eventId: id });
        timeline.push(`deliver:${client}:${id}`);
      }
    }
  })();

  return {
    pending,
    delivered,
    cancelled,
    timeline,
    forward(request) {
      // Never read request.signal synchronously here (mirrors dsh-api-remotes forwardWaterfall).
      return new Promise((resolve, reject) => {
        buffer.push({ request, resolve, reject });
        waiter?.();
      });
    },
    async waitConsumed() {
      await Promise.resolve();
      if (buffer.length > 0) {
        await new Promise((resolve) => drainWaiters.push(resolve));
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
    answerFromClient(eventId, value) {
      const entry = pending.get(eventId);
      assert.ok(entry, `pending event ${eventId} missing`);
      pending.delete(eventId);
      if (entry.onAbort) entry.signal.removeEventListener('abort', entry.onAbort);
      entry.dispatch.resolve(value);
    },
    async close() {
      closed = true;
      waiter?.();
      await consumer;
    },
  };
}

test('deferred gateway receives cancel before waterfall settles for approval and question requests', async () => {
  const h = makeHarness();
  const gw = makeDeferredRemoteGateway(['desktop-1', 'web-2']);
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  try {
    await h.store.setEnabled(true);
    const s1 = h.makeAgent('s-1', { status: 'running' });
    h.liveAgents.set('s-1', s1);
    await h.store.setSessionAuthorization('s-1', { authorized: true, allowApproval: true });

    // 1. Approval: async gateway read -> MCP allow synchronously cancels all clients before resolution.
    const ac1 = new AbortController();
    const req1 = { agent: s1, toolName: 'bash', callId: 'c1', reason: 'run tests', signal: ac1.signal };
    const p1 = h.core.handleApprovalRequest(req1, () => gw.forward(req1)).then((out) => {
      gw.timeline.push('approval:resolved');
      return out;
    });
    assert.notEqual(req1.signal, ac1.signal, 'combined signal must remain installed until downstream settles');
    await gw.waitConsumed();
    assert.equal(gw.pending.size, 1);
    assert.equal(gw.delivered.length, 2);

    const [{ approvalId: id1 }] = h.core.pendingSummary().approvals;
    h.core.decideApproval({ sessionId: 's-1', approvalId: id1, decision: 'allow' });
    // Cancel frames and pending cleanup occur synchronously inside decideApproval before p1 resolves.
    assert.equal(gw.pending.size, 0);
    assert.deepEqual(gw.cancelled, [
      { client: 'desktop-1', eventId: 'ev-1' },
      { client: 'web-2', eventId: 'ev-1' },
    ]);
    assert.equal(await p1, 'allowed-once');
    assert.equal(ac1.signal.aborted, false);
    assert.deepEqual(gw.timeline.slice(-3), ['cancel:desktop-1:ev-1', 'cancel:web-2:ev-1', 'approval:resolved']);
    await gw.waitConsumed();
    assert.equal(req1.signal, ac1.signal);
    assert.deepEqual(Object.getOwnPropertyDescriptor(req1, 'signal'), {
      value: ac1.signal, writable: true, enumerable: true, configurable: true,
    });
    assert.equal(getEventListeners(ac1.signal, 'abort').length, 0);

    // 2. Approval same-tick race: MCP decides BEFORE gateway pops from async queue -> zero deliveries.
    const ac2 = new AbortController();
    const req2 = { agent: s1, toolName: 'bash', callId: 'c2', reason: 'fast', signal: ac2.signal };
    const deliveredBefore = gw.delivered.length;
    const p2 = h.core.handleApprovalRequest(req2, () => gw.forward(req2));
    const [{ approvalId: id2 }] = h.core.pendingSummary().approvals;
    h.core.decideApproval({ sessionId: 's-1', approvalId: id2, decision: 'reject' });
    assert.equal(await p2, 'rejected');
    await gw.waitConsumed();
    assert.equal(gw.delivered.length, deliveredBefore, 'same-tick decided approval must never deliver to clients');
    assert.equal(gw.pending.size, 0);
    assert.equal(req2.signal, ac2.signal);
    assert.equal(ac2.signal.aborted, false);

    // 3. Untimed user-questions/request with intent.kind === 'approval' (e.g. CUA blocking prompt).
    const ac3 = new AbortController();
    const qReq1 = {
      agent: s1,
      intent: { kind: 'approval' },
      questions: [{ id: 'q1', header: 'App', question: 'Allow app launch?', options: [{ label: 'Allow' }, { label: 'Deny' }] }],
      signal: ac3.signal,
    };
    const qp1 = h.core.handleQuestionRequest(qReq1, () => gw.forward(qReq1)).then((res) => {
      gw.timeline.push('question-approval:resolved');
      return res;
    });
    await gw.waitConsumed();
    assert.equal(gw.pending.size, 1);
    const [{ questionRequestId: qid1 }] = h.core.pendingSummary().questions;
    // Invalid answer must not abort Desktop UI popup.
    assert.throws(() => h.core.answerQuestion({
      sessionId: 's-1', questionRequestId: qid1, answers: [{ id: 'q1', selected: ['Invalid'] }],
    }), { code: 'INVALID_REQUEST' });
    assert.equal(gw.pending.size, 1);

    h.core.answerQuestion({ sessionId: 's-1', questionRequestId: qid1, answers: [{ id: 'q1', selected: ['Allow'] }] });
    assert.equal(gw.pending.size, 0);
    assert.deepEqual(await qp1, { answers: [{ id: 'q1', selected: ['Allow'] }] });
    assert.deepEqual(gw.timeline.slice(-3), ['cancel:desktop-1:ev-3', 'cancel:web-2:ev-3', 'question-approval:resolved']);
    await gw.waitConsumed();
    assert.equal(qReq1.signal, ac3.signal);
    assert.equal(getEventListeners(ac3.signal, 'abort').length, 0);

    // 4. Continued question with wait: { callId } (timeout: -1): cancel queued strictly before resolution.
    const ac4 = new AbortController();
    const qReq2 = {
      agent: s1,
      wait: { callId: 'call-42' },
      questions: [{ id: 'q2', question: 'Continue?', options: [{ label: 'Yes' }] }],
      signal: ac4.signal,
    };
    const qp2 = h.core.handleQuestionRequest(qReq2, () => gw.forward(qReq2)).then((res) => {
      gw.timeline.push('tool/result');
      return res;
    });
    await gw.waitConsumed();
    const [{ questionRequestId: qid2 }] = h.core.pendingSummary().questions;
    h.core.answerQuestion({ sessionId: 's-1', questionRequestId: qid2, answers: [{ id: 'q2', selected: ['Yes'] }] });
    assert.deepEqual(await qp2, { answers: [{ id: 'q2', selected: ['Yes'] }] });
    assert.deepEqual(gw.timeline.slice(-3), ['cancel:desktop-1:ev-4', 'cancel:web-2:ev-4', 'tool/result']);
    await gw.waitConsumed();
    assert.equal(qReq2.signal, ac4.signal);

    // 5. Question same-tick race: answered before gateway pops -> zero deliveries, signal restored.
    const ac5 = new AbortController();
    const qReq3 = {
      agent: s1,
      questions: [{ id: 'q3', question: 'Fast?', options: [{ label: 'OK' }] }],
      signal: ac5.signal,
    };
    const deliveredBeforeQ = gw.delivered.length;
    const qp3 = h.core.handleQuestionRequest(qReq3, () => gw.forward(qReq3));
    const [{ questionRequestId: qid3 }] = h.core.pendingSummary().questions;
    h.core.answerQuestion({ sessionId: 's-1', questionRequestId: qid3, answers: [{ id: 'q3', selected: ['OK'] }] });
    assert.deepEqual(await qp3, { answers: [{ id: 'q3', selected: ['OK'] }] });
    await gw.waitConsumed();
    assert.equal(gw.delivered.length, deliveredBeforeQ);
    assert.equal(qReq3.signal, ac5.signal);

    assert.deepEqual(unhandled, []);
  } finally {
    process.off('unhandledRejection', onUnhandled);
    await gw.close();
    h.cleanup();
  }
});

test('signal swap preserves descriptors, handles frozen/sealed/non-writable requests, UI wins, abort wins, and detachExternal', async () => {
  const h = makeHarness();
  const gw = makeDeferredRemoteGateway(['desktop-1']);
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  try {
    await h.store.setEnabled(true);
    const s1 = h.makeAgent('s-1', { status: 'running' });
    h.liveAgents.set('s-1', s1);
    await h.store.setSessionAuthorization('s-1', { authorized: true, allowApproval: true });

    // Absent own signal -> uses uiCancel.signal directly and deletes own key after settle.
    const noSig = { agent: s1, toolName: 'bash', reason: 'no signal' };
    const pNoSig = h.core.handleApprovalRequest(noSig, () => gw.forward(noSig));
    assert.equal(noSig.signal instanceof AbortSignal, true);
    await gw.waitConsumed();
    h.core.decideApproval({ sessionId: 's-1', approvalId: h.core.pendingSummary().approvals[0].approvalId, decision: 'allow' });
    assert.equal(await pNoSig, 'allowed-once');
    await gw.waitConsumed();
    assert.equal(Object.hasOwn(noSig, 'signal'), false);

    // Explicit own { signal: undefined } -> preserved as own key after settle.
    const undefSig = { agent: s1, toolName: 'bash', reason: 'undef', signal: undefined };
    const pUndef = h.core.handleApprovalRequest(undefSig, () => gw.forward(undefSig));
    await gw.waitConsumed();
    h.core.decideApproval({ sessionId: 's-1', approvalId: h.core.pendingSummary().approvals[0].approvalId, decision: 'allow' });
    assert.equal(await pUndef, 'allowed-once');
    await gw.waitConsumed();
    assert.equal(Object.hasOwn(undefSig, 'signal'), true);
    assert.equal(undefSig.signal, undefined);

    // Non-enumerable writable descriptor -> restored verbatim.
    const origNonEnum = new AbortController().signal;
    const nonEnumReq = { agent: s1, toolName: 'bash', reason: 'desc' };
    Object.defineProperty(nonEnumReq, 'signal', { value: origNonEnum, writable: true, enumerable: false, configurable: true });
    const pNonEnum = h.core.handleApprovalRequest(nonEnumReq, () => gw.forward(nonEnumReq));
    await gw.waitConsumed();
    h.core.decideApproval({ sessionId: 's-1', approvalId: h.core.pendingSummary().approvals[0].approvalId, decision: 'allow' });
    assert.equal(await pNonEnum, 'allowed-once');
    await gw.waitConsumed();
    assert.deepEqual(Object.getOwnPropertyDescriptor(nonEnumReq, 'signal'), {
      value: origNonEnum, writable: true, enumerable: false, configurable: true,
    });

    // Null-prototype request and sealed request with own writable signal.
    const nullOrig = new AbortController().signal;
    const nullReq = Object.assign(Object.create(null), { agent: s1, toolName: 'bash', reason: 'null proto', signal: nullOrig });
    const pNull = h.core.handleApprovalRequest(nullReq, () => gw.forward(nullReq));
    await gw.waitConsumed();
    h.core.decideApproval({ sessionId: 's-1', approvalId: h.core.pendingSummary().approvals[0].approvalId, decision: 'allow' });
    assert.equal(await pNull, 'allowed-once');
    await gw.waitConsumed();
    assert.equal(nullReq.signal, nullOrig);

    const sealOrig = new AbortController().signal;
    const sealedWithSig = Object.seal({ agent: s1, toolName: 'bash', reason: 'sealed', signal: sealOrig });
    const pSealed = h.core.handleApprovalRequest(sealedWithSig, () => gw.forward(sealedWithSig));
    await gw.waitConsumed();
    h.core.decideApproval({ sessionId: 's-1', approvalId: h.core.pendingSummary().approvals[0].approvalId, decision: 'allow' });
    assert.equal(await pSealed, 'allowed-once');
    await gw.waitConsumed();
    assert.equal(sealedWithSig.signal, sealOrig);

    // Frozen, sealed-without-signal, and non-writable signal requests never throw.
    const nonWritable = { agent: s1, toolName: 'bash', reason: 'ro' };
    const roSig = new AbortController().signal;
    Object.defineProperty(nonWritable, 'signal', { value: roSig, writable: false, configurable: true });
    for (const req of [
      Object.freeze({ agent: s1, toolName: 'bash', reason: 'frozen', signal: new AbortController().signal }),
      Object.freeze({ agent: s1, toolName: 'bash', reason: 'frozen-nosig' }),
      Object.seal({ agent: s1, toolName: 'bash', reason: 'sealed-nosig' }),
      nonWritable,
    ]) {
      const p = h.core.handleApprovalRequest(req, () => new Promise(() => {}));
      h.core.decideApproval({ sessionId: 's-1', approvalId: h.core.pendingSummary().approvals[0].approvalId, decision: 'allow' });
      assert.equal(await p, 'allowed-once');
    }
    assert.equal(nonWritable.signal, roSig);

    // Synchronous return and synchronous throw from next() restore signal immediately without unhandled rejections.
    const syncOrig = new AbortController().signal;
    const syncReq = { agent: s1, toolName: 'bash', reason: 'sync', signal: syncOrig };
    const pSync = h.core.handleApprovalRequest(syncReq, () => 'allowed-once');
    assert.equal(syncReq.signal, syncOrig);
    assert.equal(await pSync, 'allowed-once');

    const throwOrig = new AbortController().signal;
    const throwReq = { agent: s1, toolName: 'bash', reason: 'throw', signal: throwOrig };
    const pThrow = h.core.handleApprovalRequest(throwReq, () => { throw new Error('boom'); });
    assert.equal(throwReq.signal, throwOrig);
    h.core.decideApproval({ sessionId: 's-1', approvalId: h.core.pendingSummary().approvals[0].approvalId, decision: 'reject' });
    assert.equal(await pThrow, 'rejected');

    // UI-wins: restores signal immediately, emits zero cancel frames, removes origSignal listener.
    const uiAc = new AbortController();
    const uiReq = { agent: s1, toolName: 'bash', reason: 'ui wins', signal: uiAc.signal };
    const cancelsBeforeUi = gw.cancelled.length;
    const pUi = h.core.handleApprovalRequest(uiReq, () => gw.forward(uiReq));
    await gw.waitConsumed();
    const [uiEventId] = gw.pending.keys();
    gw.answerFromClient(uiEventId, 'allowed-once');
    assert.equal(await pUi, 'allowed-once');
    assert.equal(uiReq.signal, uiAc.signal);
    assert.equal(gw.cancelled.length, cancelsBeforeUi);
    assert.equal(getEventListeners(uiAc.signal, 'abort').length, 0);

    // origSignal abort-wins propagates to gateway and restores signal for both approval and question.
    const abAc = new AbortController();
    const abReq = { agent: s1, toolName: 'bash', reason: 'abort', signal: abAc.signal };
    const pAb = h.core.handleApprovalRequest(abReq, () => gw.forward(abReq));
    await gw.waitConsumed();
    abAc.abort(new Error('turn cancelled'));
    assert.equal(await pAb, 'cancelled');
    assert.equal(gw.pending.size, 0);
    await gw.waitConsumed();
    assert.equal(abReq.signal, abAc.signal);

    const qAbAc = new AbortController();
    const qAbReq = { agent: s1, questions: [{ id: 'q', question: 'Q?', options: [{ label: 'Y' }] }], signal: qAbAc.signal };
    const pqAb = h.core.handleQuestionRequest(qAbReq, () => gw.forward(qAbReq));
    await gw.waitConsumed();
    qAbAc.abort(new Error('turn cancelled'));
    await assert.rejects(() => pqAb, { name: 'AbortError' });
    assert.equal(gw.pending.size, 0);
    await gw.waitConsumed();
    assert.equal(qAbReq.signal, qAbAc.signal);

    // Disabling allowApproval while Desktop UI popup is live keeps popup alive until human answers.
    const detAc = new AbortController();
    const detReq = { agent: s1, toolName: 'bash', reason: 'detach', signal: detAc.signal };
    const cancelsBeforeDetach = gw.cancelled.length;
    const pDet = h.core.handleApprovalRequest(detReq, () => gw.forward(detReq));
    await gw.waitConsumed();
    const [detEventId] = gw.pending.keys();
    await h.store.setSessionAuthorization('s-1', { authorized: true, allowApproval: false });
    h.core.onApprovalDisabled('s-1');
    assert.equal(h.core.pendingSummary().approvals.length, 0);
    assert.equal(gw.pending.size, 1);
    assert.equal(gw.cancelled.length, cancelsBeforeDetach);
    gw.answerFromClient(detEventId, 'rejected');
    assert.equal(await pDet, 'rejected');
    assert.equal(detReq.signal, detAc.signal);
    assert.equal(getEventListeners(detAc.signal, 'abort').length, 0);

    await gw.waitConsumed();
    assert.deepEqual(unhandled, []);
  } finally {
    process.off('unhandledRejection', onUnhandled);
    await gw.close();
    h.cleanup();
  }
});
