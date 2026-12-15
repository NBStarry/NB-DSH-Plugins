import assert from 'node:assert/strict';
import test from 'node:test';
import { createMcpHandler, TOOLS } from '../mcp-server.mjs';

const rootMethods = new Map([
  ['list_authorized_sessions', {}], ['send', { text: 'fixture' }],
  ['wait_turn', { sinceSeq: 4, timeoutMs: 200 }], ['read_recent', {}], ['cancel_turn', { clearQueue: false }],
  ['decide_approval', { approvalId: 'a', decision: 'reject' }],
  ['answer_question', { questionRequestId: 'q', answers: [] }],
]);
const target = 'existing-member', sessionId = 'authorized-lead';
const call = async (mcp, name, args) => {
  const r = (await mcp({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'dsh_' + name, arguments: args } })).result;
  return { error: r.isError, data: JSON.parse(r.content[0].text) };
};

test('tool list stays scoped; root and Team calls keep their wire shape', async () => {
  const calls = [], mcp = createMcpHandler({ rpc: (method, params) => { calls.push([method, params]); return {}; } });
  const teamTools = ['team_status', 'team_read_member', 'team_send_member', 'team_select_model'];
  assert.deepEqual(TOOLS.map(t => t.name), [...rootMethods.keys(), ...teamTools, 'list_models', 'session_model'].map(n => 'dsh_' + n));
  for (const [name, fields] of rootMethods) {
    const params = name === 'list_authorized_sessions' ? {} : { sessionId, ...fields };
    assert.equal((await call(mcp, name, params)).error, false);
    assert.deepEqual(calls.at(-1), name === 'send' ? ['send_message', { mode: 'steer', ...params }] : [name, params]);
    const tool = TOOLS.find(t => t.name === 'dsh_' + name);
    const scoped = ['wait_turn', 'cancel_turn', 'decide_approval', 'answer_question'].includes(name);
    assert.equal(Object.hasOwn(tool.inputSchema.properties, 'target'), scoped);
    if (scoped) {
      assert.ok(!tool.inputSchema.required.includes('target'));
      assert.equal((await call(mcp, name, { ...params, target })).error, false);
      assert.deepEqual(calls.at(-1), [name, { ...params, target }]);
    }
  }
  for (const name of ['team_status', 'team_read_member']) {
    const args = name === 'team_status' ? { sessionId } : { sessionId, target, sinceSeq: 10, maxMessages: 2, maxChars: 512 };
    assert.equal((await call(mcp, name, args)).error, false);
    assert.deepEqual(calls.at(-1), [name, args]);
  }
  const choice = { sessionId, target, provider: 'local', model: 'fixture', reasoningEffort: 'high' };
  assert.equal((await call(mcp, 'team_select_model', choice)).error, false);
  assert.deepEqual(calls.at(-1), ['team_select_model', choice]);
  assert.equal((await call(mcp, 'spawn_teammate', { sessionId, target })).error, true);
});

test('model schemas separate read-only status from set and require a complete or null CAS selection', async () => {
  const mcp = createMcpHandler({ rpc: () => assert.fail('tools/list must not dispatch') });
  const { tools } = (await mcp({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).result;
  const list = tools.find(t => t.name === 'dsh_list_models').inputSchema;
  assert.equal(list.additionalProperties, false);
  assert.deepEqual(Object.keys(list.properties), ['provider']);
  assert.deepEqual(list.required ?? [], []);
  const provider = new RegExp(list.properties.provider.pattern, 'u');
  assert.ok(provider.test('test-provider'));
  for (const bad of ['', ' ', 'test\n', 'a\u0000b']) assert.equal(provider.test(bad), false);

  const schema = tools.find(t => t.name === 'dsh_session_model').inputSchema;
  const { action, wake, serviceTier, expectedSelection } = schema.properties;
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(schema.required, ['sessionId', 'action']);
  assert.deepEqual(action.enum, ['status', 'set']);
  assert.equal(schema.if.properties.action.const, 'set');
  assert.deepEqual(schema.then.required, ['provider', 'model']);
  assert.equal(schema.else.additionalProperties, false);
  assert.deepEqual(Object.keys(schema.else.properties).sort(), ['action', 'callerConversationId', 'sessionId', 'target']);
  assert.equal(wake.type, 'boolean');
  assert.deepEqual(serviceTier.enum, ['default', 'priority']);
  assert.deepEqual(expectedSelection.type, ['object', 'null']);
  assert.equal(expectedSelection.additionalProperties, false);
  assert.deepEqual(expectedSelection.required, ['provider', 'model']);
  assert.deepEqual(Object.keys(expectedSelection.properties).sort(), ['model', 'provider', 'reasoningEffort', 'serviceTier']);
});

test('model tools forward provider filters, session scope and explicit CAS values unchanged', async () => {
  const calls = [], mcp = createMcpHandler({ rpc(method, params) {
    calls.push([method, params]);
    return method === 'list_models' ? { providers: [] } : { sessionId, selection: null };
  } });
  const provider = 'fixture', model = 'test', callerConversationId = 'AGY-1';
  const expectedSelection = { provider, model: 'old', reasoningEffort: 'low', serviceTier: 'default' };
  const requests = [
    ['list_models', {}], ['list_models', { provider }],
    ['session_model', { sessionId, action: 'status' }],
    ['session_model', { sessionId, target, action: 'status', callerConversationId }],
    ['session_model', { sessionId, action: 'set', provider, model, expectedSelection: null }],
    ['session_model', { sessionId, target, action: 'set', provider, model, reasoningEffort: 'high',
      serviceTier: 'priority', wake: true, expectedSelection, callerConversationId }],
  ];
  for (const [name, args] of requests) {
    const data = name === 'list_models' ? { providers: [] } : { sessionId, selection: null };
    assert.deepEqual(await call(mcp, name, structuredClone(args)), { error: false, data });
  }
  assert.deepEqual(calls, requests);
});

test('team_send_member waits on the same target and accepted message only when requested', async () => {
  const calls = [], sent = { accepted: true, beforeSeq: 12, messageId: 'accepted-message' };
  const mcp = createMcpHandler({ rpc(method, params) {
    calls.push([method, params]);
    return method === 'team_send_member' ? sent : { event: 'approval_pending' };
  } });
  const args = { sessionId, target, text: 'fixture task', requestId: 'fixture-id', replyTo: { conversationId: 'origin-1', surface: 'ide' } };
  assert.deepEqual(await call(mcp, 'team_send_member', args), { error: false, data: sent });
  assert.deepEqual(calls, [['team_send_member', { mode: 'steer', ...args }]]);
  const receipt = await call(mcp, 'team_send_member', { mode: 'followup', ...args, waitMs: 250 });
  assert.deepEqual(calls.slice(1), [
    ['team_send_member', { mode: 'followup', ...args }],
    ['wait_turn', { sessionId, target, messageId: 'accepted-message', sinceSeq: 12, timeoutMs: 250 }],
  ]);
  assert.equal(receipt.data.wait.event, 'approval_pending');
  const schema = TOOLS.find(t => t.name === 'dsh_team_send_member').inputSchema;
  assert.deepEqual(schema.required, ['sessionId', 'target', 'text']);
  assert.equal(schema.additionalProperties, false);
  assert.equal(schema.properties.replyTo.properties.conversationId.pattern, '^[A-Za-z0-9][A-Za-z0-9._:-]*$');
  const pattern = new RegExp(schema.properties.target.pattern);
  for (const invalid of ['Member', 'm\n', '-m', 'm--x', 'm/x']) assert.equal(pattern.test(invalid), false);
  const unavailable = createMcpHandler({ rpc() { throw Object.assign(new Error('Agent Teams is not enabled'), { code: 'TEAM_UNAVAILABLE' }); } });
  assert.deepEqual(await call(unavailable, 'team_status', { sessionId }), { error: true, data: { error: 'Agent Teams is not enabled', code: 'TEAM_UNAVAILABLE' } });
});
