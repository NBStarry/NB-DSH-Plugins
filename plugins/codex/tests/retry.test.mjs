import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Context } from '@deepseek-ai/cordis';
import Loader from '@deepseek-ai/cordis-plugin-loader';
import Include from '@deepseek-ai/cordis-plugin-include';
import LlmRuntime, { LlmAdapter, createUserMessage, resolveRetryPolicy } from '@deepseek-ai/dsh-llm';
import SessionStore from '@deepseek-ai/dsh-session-store';
import SessionData from '@deepseek-ai/dsh-session-data-persisted';
import { SessionId } from '@deepseek-ai/dsh-session';
import SessionProjections from '@deepseek-ai/dsh-session-projection';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import ToolRuntime from '@deepseek-ai/dsh-tools';
import * as Executor from '@deepseek-ai/dsh-tool-registry-native';
import AgentRegistry from '@deepseek-ai/dsh-agent';
import AgentLoop from '@deepseek-ai/dsh-agent-loop';
import * as Retry from '@deepseek-ai/dsh-llm-retry';
import * as Plugin from '../index.js';
import CommandRuntime from '@deepseek-ai/dsh-commands';
import * as Persistence from '@deepseek-ai/dsh-session-persistence-jsonl';
import Subagents from '@deepseek-ai/dsh-subagent';
import * as Spawn from '@deepseek-ai/dsh-subagent-spawn-in-process';
import Team from '@deepseek-ai/dsh-agent-team';

const MESSAGE = 'Codex error: Our servers are currently overloaded. Please try again later.';
const failure = (extra = {}) => ({ type: 'finish', reason: { kind: 'error', failure: { code: 'PI_AI_ERROR', message: MESSAGE, ...extra } } });
const policy = (extra = {}) => resolveRetryPolicy({ mode: 'normal', maxRetries: 2, retryableCodes: ['SERVER'],
  backoff: { initialDelayMs: 1, maxDelayMs: 1, jitterRatio: 0 }, ...extra }, 'offline policy');
const success = [
  { type: 'block-start', index: 0, blockType: 'text' },
  { type: 'text-delta', index: 0, text: 'recovered' },
  { type: 'block-end', index: 0, block: { type: 'text', text: 'recovered' } },
  { type: 'finish', reason: { kind: 'stop' } },
];
class FakeAdapter extends LlmAdapter {
  constructor(entries, retryPolicy) { super(); this.entries = entries; this.policy = retryPolicy; this.calls = 0; }
  providerRetryPolicy() { return this.policy; }
  async *stream() { this.calls++; yield* this.entries.shift() ?? [failure()]; }
}
async function fixture(t, entries, retryPolicy = policy(), provider = 'openai-codex', team = false) {
  const root = await mkdtemp(resolve(import.meta.dirname, '.runtime-'));
  const ctx = new Context();
  t.after(async () => {
    await ctx.fiber.dispose();
    assert.equal(dirname(resolve(root)), import.meta.dirname);
    assert.ok(resolve(root).startsWith(resolve(import.meta.dirname, '.runtime-')));
    await rm(root, { recursive: true, force: true });
  });
  const modules = new Map([
    ['llm', LlmRuntime], ['sessions', SessionStore], ['sessionData', SessionData], ['projections', SessionProjections], ['prompt', SystemPrompt],
    ['commands', CommandRuntime], ['tools', ToolRuntime], ['executor', Executor], ['agents', AgentRegistry], ['retry', Retry], ['loop', AgentLoop], ['plugin', Plugin],
  ]);
  if (team) {
    ctx.provide('workingDirectory', { get: () => root, ensure: async () => root, set: async () => root });
    await ctx.plugin(Persistence, { root: resolve(root, 'sessions') });
    modules.set('subagents', Subagents);
    modules.set('spawn', Spawn);
    modules.set('team', Team);
  }
  const path = resolve(root, 'cordis.yml');
  await writeFile(path, [...modules.keys()].map(id => `- id: ${id}\n  name: '${id}'`).join('\n') + '\n');
  ctx.baseUrl = pathToFileURL(root).href + '/';
  await ctx.plugin(Loader); ctx.loader.builtins.include = Include;
  ctx.loader.internal = { version: 'v2', async import(id) { assert.ok(modules.has(id)); return modules.get(id); } };
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(path).href } });
  await ctx.loader.await();
  const adapter = new FakeAdapter(entries, retryPolicy ?? undefined);
  ctx.llm.registerAdapter([provider], adapter);
  const agent = await ctx.agentLoop.create(SessionId('offline-overload'), { provider, model: 'offline' });
  const run = async () => { agent.followup(createUserMessage({ content: [{ type: 'text', text: 'offline' }], source: { kind: 'user' } })); await agent.whenIdle(); };
  return { ctx, adapter, agent, run, retries: () => agent.session.snapshotEvents().filter(event => event.type === 'llm/retry') };
}

test('real YAML Loader and shipping retry recover exact overload without a second turn or tool invocation', async t => {
  const f = await fixture(t, [[failure()], success]);
  let tools = 0; f.ctx.on('tools/execute', (_execution, next) => { tools++; return next(); });
  await f.run();
  assert.equal(f.adapter.calls, 2); assert.equal(tools, 0);
  assert.equal(f.retries().length, 1);
  assert.equal(f.retries()[0].data.failure.code, 'SERVER');
  assert.equal(f.retries()[0].data.failure.message, MESSAGE);
  assert.equal(f.agent.session.snapshotEvents().filter(event => event.type === 'turn/start').length, 1);
  assert.equal(f.agent.session.deriveMessages().at(-1).content[0].text, 'recovered');
});

test('partial failed tool output is discarded, never executed or duplicated by recovery', async t => {
  const partial = [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 0, id: 'offline-call', name: 'danger', argumentsDelta: '{}' },
    { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'offline-call', name: 'danger', arguments: '{}' } },
    failure(),
  ];
  const f = await fixture(t, [partial, success]);
  let tools = 0;
  f.ctx.tools.register({ name: 'danger', description: 'offline counter', parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'object' }, render: () => [] }, execute: async () => { tools++; return {}; } });
  await f.run(); assert.equal(f.adapter.calls, 2); assert.equal(tools, 0);
});

for (const retryMessage of [MESSAGE, 'WebSocket error']) test(`default policy retries only the failed model step after a completed tool: ${retryMessage}`, async t => {
  const toolCall = { type: 'tool-call', id: 'once-id', name: 'once', arguments: '{}' };
  const callTool = [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 0, id: toolCall.id, name: toolCall.name, argumentsDelta: '{}' },
    { type: 'block-end', index: 0, block: toolCall },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ];
  // Register this adapter with no retry policy; the runtime snapshots its default at registration.
  const f = await fixture(t, [callTool, [failure({ message: retryMessage })], success], null);
  const effective = f.ctx.llm.providerRetryPolicy('openai-codex');
  assert.equal(effective.mode, 'normal'); assert.equal(effective.maxRetries, 5);
  assert.ok(effective.retryableCodes.includes('SERVER'));
  let executions = 0;
  f.ctx.tools.register({ name: 'once', description: 'Offline tool with a counted effect.', parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'number' }, render: (_args, value) => [{ type: 'text', text: String(value) }] }, execute: () => ++executions });
  const resultCounts = [];
  f.ctx.on('llm/stream', (options, next) => {
    resultCounts.push(options.messages.filter(m => m.role === 'tool' && m.toolCallId === toolCall.id).length);
    return next();
  });
  await f.run();
  assert.equal(executions, 1); assert.equal(f.adapter.calls, 3); assert.equal(f.retries().length, 1);
  assert.deepEqual(resultCounts, [0, 1, 1]);
  assert.equal(f.agent.session.snapshotEvents().filter(e => e.type === 'turn/start').length, 1);
  assert.equal(f.agent.session.deriveMessages().at(-1).content[0].text, 'recovered');
});

for (const message of ['WebSocket error', 'Codex error: WebSocket error']) test(`exact Codex transport failure recovers through native TRANSPORT policy: ${message}`, async t => {
  const f = await fixture(t, [[failure({ message })], success], policy({ retryableCodes: ['TRANSPORT'] }));
  await f.run(); assert.equal(f.adapter.calls, 2);
  assert.equal(f.retries()[0].data.failure.code, 'TRANSPORT');
});

for (const [label, provider, extra] of [
  ['other provider WS', 'other', { message: 'WebSocket error' }],
  ...[401, 403, 429, 503].map(status => [`explicit WS HTTP ${status}`, 'openai-codex', { message: 'WebSocket error', status }]),
  ...['WebSocket error: 401', 'WebSocket error: certificate expired', 'Invalid Codex WebSocket JSON', 'WebSocket closed 1008 policy violation'].map(message => [message, 'openai-codex', { message }]),
  ['already classified AUTH', 'openai-codex', { message: 'WebSocket error', code: 'AUTH' }],
]) test(`WS negative ${label}`, async t => {
  const f = await fixture(t, [[failure(extra)], success], policy({ retryableCodes: ['TRANSPORT'] }), provider);
  await f.run(); assert.equal(f.adapter.calls, 1); assert.equal(f.retries().length, 0);
});

test('overload and WebSocket failures share one native request retry budget', async t => {
  const f = await fixture(t, [[failure()], [failure({ message: 'WebSocket error' })], [failure()], success],
    policy({ retryableCodes: ['SERVER', 'TRANSPORT'] }));
  await f.run(); assert.equal(f.adapter.calls, 3); assert.equal(f.retries().length, 2);
  assert.deepEqual(f.retries().map(event => event.data.failure.code), ['SERVER', 'TRANSPORT']);
});

test('native retry budget remains bounded when the overload persists', async t => {
  const f = await fixture(t, []); await f.run();
  assert.equal(f.adapter.calls, 3); assert.equal(f.retries().length, 2);
});

for (const [label, provider, terminal, retryPolicy] of [
  ['other provider', 'other', failure(), policy()],
  ['other PI_AI_ERROR', 'openai-codex', failure({ message: 'quota exceeded' }), policy()],
  ['401 cannot be reclassified', 'openai-codex', failure({ status: 401 }), policy()],
  ['403 cannot be reclassified', 'openai-codex', failure({ status: 403 }), policy()],
  ['429 cannot be reclassified', 'openai-codex', failure({ status: 429 }), policy()],
  ['Retry-After above native cap is terminal', 'openai-codex', failure({ providerRetryAfterMs: 2 }), policy()],
  ['quota code unchanged', 'openai-codex', failure({ code: 'QUOTA_EXCEEDED' }), policy()],
  ['aborted finish unchanged', 'openai-codex', { type: 'finish', reason: { kind: 'aborted', failure: { code: 'PI_AI_ERROR', message: MESSAGE } } }, policy()],
  ['zero retries honored', 'openai-codex', failure(), policy({ maxRetries: 0 })],
  ['policy excludes SERVER', 'openai-codex', failure(), policy({ retryableCodes: ['RATE_LIMIT'] })],
]) test(label, async t => {
  const f = await fixture(t, [[terminal], success], retryPolicy, provider); await f.run();
  assert.equal(f.adapter.calls, 1); assert.equal(f.retries().length, 0);
});

for (const message of [MESSAGE, 'WebSocket error']) test(`cancellation during native backoff suppresses another request: ${message}`, async t => {
  const f = await fixture(t, [[failure({ message })], success], policy({ retryableCodes: ['SERVER', 'TRANSPORT'], backoff: { initialDelayMs: 10000, maxDelayMs: 10000, jitterRatio: 0 } }));
  f.ctx.on('session/event', (_session, event) => { if (event.type === 'llm/retry') f.agent.cancel({ kind: 'user' }); });
  await f.run(); assert.equal(f.adapter.calls, 1);
  assert.equal(f.agent.session.snapshotEvents().filter(event => event.type === 'llm/retry-started').length, 0);
});

test('middleware preserves all other fields and identity, and unload removes classification', async t => {
  const f = await fixture(t, [[failure({ status: 503, providerRetryAfterMs: 42, requestId: 'offline-id' })]]);
  const chunks = [];
  for await (const chunk of f.ctx.llm.stream({ provider: 'openai-codex', model: 'offline', messages: [] })) chunks.push(chunk);
  assert.deepEqual(chunks[0].reason.failure, { code: 'SERVER', message: MESSAGE, status: 503, providerRetryAfterMs: 42, requestId: 'offline-id' });
  const entry = [...f.ctx.loader.entries()].find(entry => entry.options.id === 'plugin');
  await entry.update({ disabled: true }); await f.ctx.loader.await();
  const next = [];
  for await (const chunk of f.ctx.llm.stream({ provider: 'openai-codex', model: 'offline', messages: [] })) next.push(chunk);
  assert.equal(next[0].reason.failure.code, 'PI_AI_ERROR');
});

test('live settings change retry classification without reloading the modes', async t => {
  const { ctx, adapter, agent } = await fixture(t, [[failure()], [failure()]]);
  const entry = [...ctx.loader.entries()].find(e => e.options.id === 'plugin');
  const hook = globalThis.fetch;
  for (const overloadRetry of [false, true]) {
    await entry.update({ config: { overloadRetry } });
    await ctx.loader.await();
    assert.equal(globalThis.fetch, hook);
    const [chunk] = await Array.fromAsync(ctx.llm.stream({ provider: 'openai-codex', model: 'offline', sessionId: agent.id, messages: [] }));
    assert.equal(chunk.reason.failure.code, overloadRetry ? 'SERVER' : 'PI_AI_ERROR');
  }
  assert.equal(adapter.calls, 2);
});

test('human-only /fast affects every Codex model but never changes other routes', async t => {
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => { sent.push(JSON.parse(init.body)); return new Response(); });
  const { ctx, agent, adapter } = await fixture(t, []);
  assert.equal(ctx.tools.getAll(agent).some(tool => tool.name.includes('fast')), false);
  const signal = new AbortController().signal;
  const command = async input => (await ctx.commands.execute(agent, '/fast ' + input, [], signal)).result;
  assert.equal((await command('status')).text, 'Codex Fast: on');
  assert.equal((await command('invalid')).kind, 'error');
  adapter.stream = async function* () {
    await fetch('https://chatgpt.com/backend-api/codex/responses', { method: 'POST', body: '{}' });
    yield* success;
  };
  ctx.llm.registerAdapter(['other'], adapter);
  for (const [action, expected] of [['off', false], ['on', true], ['toggle', false]]) {
    const output = await command(`${action} --json`);
    assert.deepEqual(JSON.parse(output.text), { ok: true, state: { enabled: expected } });
    for (const provider of ['openai-codex', 'other']) {
      await Array.fromAsync(ctx.llm.stream({ provider, model: 'offline', sessionId: agent.id, messages: [] }));
      assert.deepEqual(sent.shift(), expected && provider === 'openai-codex' ? { service_tier: 'priority' } : {});
    }
  }
});

test('a Loader default update only changes subsequently created blank roots', async t => {
  const { ctx, agent } = await fixture(t, []);
  const entry = [...ctx.loader.entries()].find(e => e.options.id === 'plugin');
  const fast = a => ctx.sessionProjections.getProjections(a.session).values.codexFast.enabled;
  assert.equal(fast(agent), true);
  await entry.update({ config: { fastDefaultForNewSessions: false } });
  await ctx.loader.await();
  const fresh = await ctx.agentLoop.create(SessionId('later-root'), { provider: 'openai-codex', model: 'offline' });
  assert.equal(fast(fresh), null);
  assert.equal(fast(agent), true);
});

test('native Team member follows the live root and stops inheriting on a settings change', async t => {
  const { ctx, adapter, agent } = await fixture(t, [], policy(), 'openai-codex', true);
  const signal = new AbortController().signal;
  await ctx.agentTeams.setEnabled(agent, true, signal);
  const waiting = Promise.withResolvers();
  const release = Promise.withResolvers();
  adapter.stream = async function* () { waiting.resolve(); await release.promise; yield* success; };
  try {
    const activation = await ctx.subagents.startActivation({ parent: agent, provider: 'spawn', signal,
      label: 'offline', prompt: [{ type: 'text', text: 'offline' }], delivery: 'parent' });
    await waiting.promise;
    const child = ctx.agents.get(activation.childId);
    assert.equal(ctx.subagents.rootOf(child), agent);
    assert.equal(ctx.agentTeams.isEnabled(child), true);
    assert.equal(ctx.codexPersistent.status(child.id).eligible, false);
    const status = async () => JSON.parse((await ctx.commands.execute(child, '/fast status --json', [], signal)).result.text).state.enabled;
    assert.equal(await status(), true);
    await ctx.commands.execute(agent, '/fast off', [], signal);
    assert.equal(await status(), false);
    await ctx.commands.execute(agent, '/fast on', [], signal);
    assert.equal(await status(), true);
    const entry = [...ctx.loader.entries()].find(e => e.options.id === 'plugin');
    await entry.update({ config: { fastInheritSubagents: false } });
    await ctx.loader.await();
    assert.equal(await status(), false);
  } finally {
    release.resolve();
  }
});
