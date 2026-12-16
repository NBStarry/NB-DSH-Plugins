import assert from 'node:assert/strict';
import test from 'node:test';

const { Context } = await import('@deepseek-ai/cordis');
const { LlmRuntime, markAgentLoopRequest, isAgentLoopRequest } = await import('@deepseek-ai/dsh-llm');
const { deepFreeze } = await import('@deepseek-ai/dsh-util-values');
const { PiAiAdapter } = await import('@deepseek-ai/dsh-llm-pi-ai');
const { registerStream } = await import('../stream.js');
const { installTransport } = await import('../transport.js');

const provider = 'openai-codex';
const model = 'gpt-6.3-astra';
const route = { provider, model, reasoningEffort: 'high' };
const descriptor = {
  provider, id: model, name: model, api: 'openai-codex-responses',
  compat: { supportsMidConvoSystemMessages: true, supportsAdditionalTools: true },
  baseUrl: 'https://example.invalid', input: ['text'], reasoning: true, contextWindow: 128000,
};

function offlineAdapter(requests) {
  const piProvider = {
    id: provider,
    name: provider,
    auth: { apiKey: { resolve: () => ({ auth: {} }) } },
    getModels: () => [descriptor],
    async *streamSimple(_, context, options) {
      requests.push({ messages: context.messages, reasoning: options.reasoning, tools: context.tools });
      await fetch('https://chatgpt.com/backend-api/codex/responses', {
        method: 'POST', body: JSON.stringify({ reasoning: { effort: options.reasoning } }),
      });
      yield { type: 'done', message: {
        provider, model, api: descriptor.api, role: 'assistant', stopReason: 'stop',
        content: [{ type: 'text', text: 'ok' }], usage: { input: 1, output: 1, totalTokens: 2 },
      } };
    },
  };
  const profiles = new Map([[provider, {
    piProvider, modelErrors: new Map(), configuredMaxTokens: new Map(), streamIdleTimeoutMs: 5000,
  }]]);
  return new PiAiAdapter({ profiles: () => profiles, resolveApiKey: async () => 'offline' });
}

for (const withTools of [false, true]) {
  test('frozen prepared call reaches pi-ai with developer instructions ' +
    (withTools ? 'and a tool addition' : 'without tool history'), t => checkPrepared(t, withTools));
}

async function checkPrepared(t, withTools) {
  const ctx = new Context();
  const runtime = await ctx.plugin(LlmRuntime);
  t.after(() => runtime.dispose());
  const llm = ctx.get('llm');
  const requests = [];
  const unregister = llm.registerAdapter([provider], offlineAdapter(requests));
  t.after(unregister);

  let view = { eligible: true, enabled: true, isSubagent: false, updatedAt: 0,
    turnStartedAt: null, deadlineAt: null, lastReminderAt: null };
  const state = {
    status: id => id === 'main' ? view : undefined,
    async updateTiming(id, patch) {
      assert.equal(id, 'main');
      view = { ...view, ...patch };
      return view;
    },
  };
  const wire = [];
  const offlineFetch = t.mock.method(globalThis, 'fetch', async (_, init) => {
    wire.push(JSON.parse(init.body));
    return new Response();
  });
  let now = Date.UTC(2026, 11, 13);
  const plugin = await ctx.plugin({
    name: 'persistent-test', inject: ['llm'],
    apply(host) {
      host.effect(() => installTransport());
      registerStream(host, state, { fast: id => id === 'main', now: () => now });
    },
  });
  const observed = [];
  const off = ctx.on('llm/stream', (options, next) => {
    observed.push(isAgentLoopRequest(options));
    return next();
  });
  t.after(off);

  const baseTool = { name: 'base', description: 'base', parameters: { type: 'object' } };
  const tool = { name: 'lookup', description: 'lookup', parameters: { type: 'object' } };
  const text = (role, text) => ({ role, content: [{ type: 'text', text }] });
  let messages = [text('system', 'one'), text('system', 'two'), text('user', 'hello')];
  if (withTools) messages.push({
    id: 'update', role: 'developer', content: [{ type: 'tool-addition', toolName: tool.name }],
  });
  async function dispatch() {
    const prepared = await llm.prepareCall(route);
    const options = markAgentLoopRequest(deepFreeze({
      ...prepared.config, sessionId: 'main', messages,
      ...(withTools && {
        tools: [baseTool, tool],
        toolHistory: { tools: [baseTool], updates: [{ messageId: 'update', additions: [tool] }] },
      }),
    }));
    const chunks = await Array.fromAsync(prepared.stream(options));
    assert.deepEqual(chunks.at(-1).reason, { kind: 'stop' });
    assert.equal(options.messages, messages);
    assert.equal(options.reasoningEffort, 'high');
  }
  try {
    await dispatch();
    now += 60_000;
    messages = [...messages, text('user', 'continue')];
    await dispatch();
    now += 540_000;
    messages = [...messages, text('user', 'verify')];
    await dispatch();
  } finally {
    await plugin.dispose();
  }
  assert.equal(globalThis.fetch, offlineFetch);
  await dispatch();
  const disabled = { effort: 'disabled', summary: 'auto' };
  const combined = { reasoning: disabled, service_tier: 'priority' };
  assert.deepEqual(wire, [combined, combined, combined, { reasoning: { effort: 'high' } }]);
  assert.deepEqual(observed, [true, true, true, true]);
  assert.equal(requests.length, 4);
  for (const request of requests) {
    assert.equal(request.reasoning, 'high');
    // pi-ai normalizes the leading system messages into a single message.
    assert.equal(request.messages[0].role, 'system');
    assert.equal(request.messages[0].content, 'one\n\ntwo');
  }
  const [first, next, reminder, unloaded] = requests.map(r => r.messages.slice(1));
  const inHistoryTools = withTools && unloaded.length === 4;
  assert.deepEqual(unloaded.map(m => m.role), inHistoryTools
    ? ['user', 'system', 'user', 'user'] : ['user', 'user', 'user']);
  if (inHistoryTools) assert.deepEqual(unloaded[1].toolsAdded, [tool]);
  else if (withTools) assert.ok(requests.at(-1).tools?.some(t => t.name === tool.name));

  const fixed = first[0];
  assert.equal(fixed.role, 'system');
  const prompt = typeof fixed.content === 'string' ? fixed.content : fixed.content[0].text;
  assert.ok(prompt.startsWith('<developer_instructions><persistent_mode>'));
  assert.ok(prompt.endsWith('</persistent_mode>\n\nThe task deadline is 2026-12-14T00:00:00.000Z.</developer_instructions>'));
  assert.equal(prompt.match(/<persistent_mode>/g)?.length, 1);
  assert.doesNotMatch(prompt, /current_time_reminder/);
  const clock = time => ({
    role: 'system', timestamp: 0,
    content: typeof fixed.content === 'string'
      ? '<current_time_reminder>It is 2026-12-13 ' + time + ' UTC.</current_time_reminder>'
      : [{ type: 'text', text: '<current_time_reminder>It is 2026-12-13 ' + time + ' UTC.</current_time_reminder>' }],
  });
  assert.deepEqual(first, [fixed, ...unloaded.slice(0, -2), clock('00:00:00')]);
  assert.deepEqual(next, [fixed, ...unloaded.slice(0, -1)]);
  assert.deepEqual(reminder, [fixed, ...unloaded, clock('00:10:00')]);
}
