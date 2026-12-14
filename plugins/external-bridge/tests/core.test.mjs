import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createBridgeStore } from '../store.js';
import { createBridgeCore, MESSAGE_SOURCE_KIND } from '../core.js';

function makeHarness() {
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

  const core = createBridgeCore(ctx, store);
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
    const b = await h.core.sendMessage({ ...base, replyTo: { conversationId: 'caller:B' }, mode: 'followup' });
    const legacy = await h.core.sendMessage(base);
    assert.equal(new Set([pair[0].messageId, b.messageId, legacy.messageId]).size, 3);
    assert.equal(s.followups[0].source.senderConversationId, 'caller:B');
    assert.equal(s.steered[1].source.senderConversationId, undefined);
    assert.equal(s.steered[1].content[0].text, base.text);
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
