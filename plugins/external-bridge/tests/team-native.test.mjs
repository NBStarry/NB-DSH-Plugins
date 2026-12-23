import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { createBridgeCore } from '../core.js';
import { createReversePush } from '../reverse-push.js';
import { createBridgeStore } from '../store.js';

// Resolve the companion LLM package from the selected source checkout or Desktop distribution.
const codecPath = process.env.DSH_SESSION_V4_CODEC;
const managerPath = process.env.DSH_SUBAGENT_MANAGER;
test('native subagent admission and V4 log bind a cold-addressed teammate turn to the exact AGY origin', { skip: !codecPath || !managerPath }, async () => {
  const [{ SubagentManager }, { createUserMessage }, { releasedV4SessionFormatCodec: codec }] = await Promise.all([
    import(pathToFileURL(managerPath).href),
    import(pathToFileURL(createRequire(pathToFileURL(managerPath)).resolve('@deepseek-ai/dsh-llm')).href),
    import(pathToFileURL(codecPath).href),
  ]);
  const lead = { id: 'test-lead', session: { id: 'test-lead', header: { id: 'test-lead' }, seq: 0 } };
  const id = 'test-child', target = 'writer', child = { id, session: { id, header: { id, origin: 'subagent', parentSession: lead.id, delegationDepth: 1 }, seq: 0 } };
  const agents = new Map([[lead.id, lead]]);
  const teams = {
    rootOf(a) { assert.equal(agents.get(a.id), a); return lead; },
    namesOf(a) { return a === lead ? { self: 'lead' } : { self: target, parent: 'lead' }; },
    async listDescendants(parentId) { return [{ kind: 'child', mode: 'continuable', depth: 1, parentId, id, name: target, activity: 'inactive', label: 'Write' }]; },
    async resolveName(a, name) { assert.equal(a, lead); assert.equal(name, target); return id; },
    sendMessage(...args) { return SubagentManager.prototype.sendMessage.call(nativeFixture, ...args); },
  };
  let observations = 0, delivered;
  const ctx = { agents, workspaceRegistry: { archivedSessionIds: [] }, get: key => key === 'subagents' ? teams : undefined,
    sessionQuery: { async observeSession(checkId) {
      assert.equal(checkId, id); observations++;
      return { source: agents.has(id) ? 'live' : 'prepared', header: child.session.header, [Symbol.dispose]() {} };
    } } };
  const directory = await mkdtemp(join(tmpdir(), 'bridge-team-native-'));
  const store = createBridgeStore({ directory });
  await store.setEnabled(true);
  await store.setSessionAuthorization(lead.id, { authorized: true });
  await store.setPushConfig({ enabled: true, mode: 'sidecar', events: { turnEnd: true }, agentapiPath: '/not-executed/agentapi' });
  const core = createBridgeCore(ctx, store, { dispatchPush: (scope, peer) => push.dispatchMeta(scope, peer) });
  const push = createReversePush(ctx, store, core);
  const nativeFixture = {
    rootOf: teams.rootOf, pathOf: () => '', resident: new Map(), assertAdmitting(a) { assert.equal(a, lead); },
    deliverToMember(parent, addressedId, content, { source, signal, delivery, authorize }) {
      authorize(); signal.throwIfAborted();
      assert.equal(parent, lead); assert.equal(addressedId, id); assert.equal(delivery, 'steer');
      assert.equal(agents.has(id), false); agents.set(id, child); core.onAgentCreated(child);
      delivered = createUserMessage({ source, content });
      return delivered.id;
    },
  };
  try {
    push.start();
    const receipt = await core.dispatchRpc('team_send_member', { sessionId: lead.id, target, text: 'synthetic task', requestId: 'synthetic-request',
      replyTo: { conversationId: 'agy-caller-1', title: 'Test origin', surface: 'ide' } });
    assert.equal(observations, 1); assert.equal(receipt.messageId, delivered.id); assert.equal(receipt.memberId, id);
    const state = async () => (await core.dispatchRpc('get_dispatch_status', { sessionId: lead.id, messageId: delivered.id })).dispatchState;
    assert.equal(receipt.dispatchState, 'queued');
    assert.deepEqual(delivered.source, { kind: 'agent-message', form: 'relay', senderSessionId: lead.id });
    assert.equal(delivered.content[0].text, 'Agent lead sent a message: ');
    assert.match(delivered.content[1].text, /^\[External bridge dispatch: [0-9a-f-]{36}\]$/);
    assert.match(delivered.content[2].text, /^\[From Antigravity: agy-caller-1\]/);
    const time = Date.now(), decoder = codec.createDecoder(codec.encodeHeader({ version: 4, id, createdAt: time, isSeeded: false, delegationDepth: 1 }, 0));
    const commit = (type, data, extra = {}) => {
      const event = { type, data, time, seq: child.session.seq++, ...extra };
      const row = JSON.parse(JSON.stringify(codec.encodeEvent(event)));
      decoder.decodeRow(row, { emitRun() {}, emitEvent(logged) {
        if (type === 'user/message') assert.deepEqual(logged.data, delivered);
        if (type === 'agent/inbox/spliced') assert.deepEqual(logged.data.inserted[0], delivered);
        push.onEvent(child.session, logged);
      } });
    };
    commit('agent/inbox/spliced', { target: 'next-step', start: 0, removed: [], inserted: [delivered] });
    commit('turn/start', { turn: 1 }); commit('turn/end', { turn: 1, reason: { kind: 'completed' } });
    assert.equal(push.status().queueLength, 0, 'inbox acceptance alone cannot select a return turn');
    assert.equal(await state(), 'queued');
    commit('turn/start', { turn: 2 }); commit('user/message', delivered, { surfaceOp: 'append' });
    assert.equal(await state(), 'running');
    commit('turn/end', { turn: 2, reason: { kind: 'completed' } });
    assert.equal(await state(), 'delivering');
    const signal = AbortSignal.timeout(3000), workerId = 'test-worker';
    const { leaseId } = await push.rpc('push_pull', { surface: 'ide', workerId }, signal); assert.ok(leaseId);
    const { job } = await push.rpc('push_watch', { leaseId, workerId }, signal);
    assert.equal(job.conversationId, 'agy-caller-1');
    const notice = JSON.parse(job.body.split('\n').at(-1));
    assert.deepEqual([notice.sessionId, notice.target, notice.requestId, notice.turn], [lead.id, target, 'synthetic-request', 2]);
    assert.doesNotMatch(job.body, /External bridge dispatch|synthetic task/);
    assert.deepEqual(push.rpc('push_ack', { workerId, leaseId, code: 'OK' }, signal), { accepted: true });
    assert.equal(await state(), 'delivered');
    assert.deepEqual(core.waitState('ide'), { conversations: [] });
  } finally { await push.stop(); core.close(); await rm(directory, { recursive: true, force: true }); }
});
