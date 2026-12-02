import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { createBridgeCore } from '../core.js';
import { createReversePush } from '../reverse-push.js';

// Electron-as-Node reads the installed app.asar. No Host, model, CLI or real session is started.
const codecPath = process.env.DSH_SESSION_V4_CODEC;
test('released Team admission and V4 log bind a cold-addressed teammate turn to the exact AGY origin', { skip: !codecPath }, async () => {
  const packages = dirname(dirname(dirname(codecPath)));
  const [{ TeamService }, { createUserMessage }, { releasedV4SessionFormatCodec: codec }] = await Promise.all([
    ...['dsh-experimental-agent-team', 'dsh-llm'].map(name => import(pathToFileURL(join(packages, name, 'lib/index.js')).href)),
    import(pathToFileURL(codecPath).href),
  ]);
  const lead = { id: 'test-lead', session: { id: 'test-lead', header: { id: 'test-lead' }, seq: 0 } };
  const id = 'test-child', target = 'writer', child = { id, session: { id, header: { id, origin: 'subagent', parentSession: lead.id, delegationDepth: 1 }, seq: 0 } };
  const agents = new Map([[lead.id, lead]]), leadMembership = { root: lead, id: lead.id, role: 'lead', name: 'lead' };
  const teams = {
    tryMembership(a) { return a === lead ? leadMembership : a === agents.get(id) && a === child ? { ...leadMembership, role: 'teammate', name: target } : undefined; },
    listMembers() { return [{ id: lead.id, role: 'lead', name: 'lead', status: 'inactive' }, { id, role: 'teammate', name: target, status: 'inactive' }]; },
    sendMessage(caller, request) { return TeamService.prototype.sendAdmitted.call(nativeFixture, caller, request); },
  };
  let observations = 0, delivered;
  const ctx = { agents, workspaceRegistry: { archivedSessionIds: [] }, get: key => key === 'agentTeams' ? teams : undefined,
    sessionQuery: { async observeSession(checkId) {
      assert.equal(checkId, id); observations++;
      return { source: agents.has(id) ? 'live' : 'prepared', header: child.session.header, [Symbol.dispose]() {} };
    } } };
  const directory = await mkdtemp(join(tmpdir(), 'bridge-team-native-'));
  const store = { directory, isEnabled: () => true, isAuthorized: value => value === lead.id, getAuthorization: value => value === lead.id ? { allowApproval: true, push: { mode: 'inherit' } } : null,
    authorizedSessionIds: () => [lead.id], recordAudit() {}, getPushConfig: () => ({ enabled: true, mode: 'sidecar', events: { turnEnd: true }, agentapiPath: '/not-executed/agentapi' }) };
  const core = createBridgeCore(ctx, store), push = createReversePush(ctx, store, core);
  const nativeFixture = {
    roster: { membership: a => teams.tryMembership(a) }, journal: { state: () => ({ members: [{ id, name: target, phase: 'active' }] }) },
    activity: { notify() {} }, config: { maxMessageBytes: 65536 }, ctx: { subagents: {
      // Capture the actual native service's request at its child-manager boundary; only residency and submission are simulated.
      [Symbol.for('dsh.subagent.deliverPrompt')](parent, addressedId, content, source, signal, delivery) {
        assert.equal(parent, lead); assert.equal(addressedId, id); assert.equal(delivery, 'steer'); signal.throwIfAborted();
        assert.equal(agents.has(id), false); agents.set(id, child); core.onAgentCreated(child);
        delivered = createUserMessage({ source, content });
        return delivered.id;
      },
    } },
  };
  try {
    push.start();
    const receipt = await core.dispatchRpc('team_send_member', { sessionId: lead.id, target, text: 'synthetic task', requestId: 'synthetic-request',
      replyTo: { conversationId: 'agy-caller-1', title: 'Test origin', surface: 'ide' } });
    assert.equal(observations, 1); assert.equal(receipt.messageId, delivered.id); assert.equal(receipt.memberId, id);
    assert.deepEqual(delivered.source, { kind: 'agent-message', form: 'relay', senderSessionId: lead.id });
    assert.equal(delivered.content[0].text, 'Team message from lead:');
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
    commit('turn/start', { turn: 2 }); commit('user/message', delivered, { surfaceOp: 'append' });
    commit('turn/end', { turn: 2, reason: { kind: 'completed' } });
    const signal = AbortSignal.timeout(3000), workerId = 'test-worker';
    const { leaseId } = await push.rpc('push_pull', { surface: 'ide', workerId }, signal); assert.ok(leaseId);
    const { job } = await push.rpc('push_watch', { leaseId, workerId }, signal);
    assert.equal(job.conversationId, 'agy-caller-1');
    const notice = JSON.parse(job.body.split('\n').at(-1));
    assert.deepEqual([notice.sessionId, notice.target, notice.requestId, notice.turn], [lead.id, target, 'synthetic-request', 2]);
    assert.doesNotMatch(job.body, /External bridge dispatch|synthetic task/);
    assert.deepEqual(push.rpc('push_ack', { workerId, leaseId, code: 'OK' }, signal), { accepted: true });
  } finally { await push.stop(); core.close(); await rm(directory, { recursive: true, force: true }); }
});
