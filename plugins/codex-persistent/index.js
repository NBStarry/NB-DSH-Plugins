import { setTimeout as delay } from 'node:timers/promises';
import { createState, isEligibleRootAgent } from './state.js';
import { registerStream, formattedUtc, isCodexRoute } from './stream.js';
import { installTransport } from './transport.js';

export const inject = ['agents', 'sessionProjections', 'commands', 'tools', 'llm'];

const actions = ['status', 'on', 'off'];
const rootOnly = 'Codex Persistent requires a live root session.';
const routeOnly = 'Requires the openai-codex / gpt-6.3-astra route.';
const output = { schema: {}, render: (_, value) => [{ type: 'text', text: JSON.stringify(value) }] };

function parseCommand(raw) {
  const input = raw.trim();
  if (input.startsWith('{')) {
    const request = JSON.parse(input);
    if (Object.keys(request).length !== 1) throw new Error('Expected only {"action":...}.');
    return { action: request.action, json: true };
  }
  const words = input.split(/\s+/);
  return { action: words.filter(w => w !== '--json').join(' ') || 'status', json: words.includes('--json') };
}

async function clockSleep(ctx, sleep, shutdown, { seconds, reason }, { agent, signal }) {
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > 86400) throw new Error('seconds must be a number from 0 to 86400.');
  if (reason !== undefined && typeof reason !== 'string') throw new Error('reason must be a string.');
  if (signal.aborted || agent.inbox?.nextStep?.length) return { interrupted: true };

  // DSH steer queues next-step input without aborting the current turn.
  const wake = new AbortController();
  const until = AbortSignal.any([signal, wake.signal, shutdown]);
  const off = ctx.on('session/event', (session, event) => {
    if (session === agent.session && event.type === 'agent/inbox/spliced'
      && event.data.target === 'next-step' && event.data.inserted.length) wake.abort();
  });
  try {
    await sleep(seconds * 1000, until);
  } catch (error) {
    if (!until.aborted) throw error;
  } finally {
    off();
  }
  return { interrupted: until.aborted };
}

export async function apply(ctx, {
  now = Date.now, sleep = (ms, signal) => delay(ms, undefined, { signal }), reminderIntervalMs,
} = {}) {
  const state = await createState(ctx, now);
  ctx.provide('codexPersistent', { status: state.status, setEnabled: state.setEnabled });
  ctx.effect(() => installTransport());
  registerStream(ctx, state, { now, reminderIntervalMs });

  const root = agent => isEligibleRootAgent(ctx, agent);
  const target = agent => isCodexRoute(agent?.model?.current?.() ?? {});
  async function operate(agent, action) {
    if (!root(agent)) throw new Error(rootOnly);
    if (!actions.includes(action) && action !== 'toggle') throw new Error('Expected status, on, off or toggle.');
    const current = state.status(agent.id);
    if (!current.eligible) throw new Error(rootOnly);
    if (action === 'status') return current;
    const enabled = action === 'toggle' ? !current.enabled : action === 'on';
    const result = await state.setEnabled(agent.id, enabled);
    if (!result.eligible || result.enabled !== enabled) throw new Error('Could not update Codex Persistent.');
    return result;
  }

  ctx.effect(() => ctx.commands.register({
    name: 'persistent', description: 'Show or change Codex Persistent for this session.',
    input: { hint: '[status|on|off|toggle] [--json]' }, recordInput: false,
    async handler({ agent, rawInput }) {
      try {
        const { action, json } = parseCommand(rawInput);
        const result = await operate(agent, action);
        const text = json ? JSON.stringify({ ok: true, state: result }) : 'Codex Persistent: ' + (result.enabled ? 'on' : 'off');
        return { kind: 'success', text };
      } catch (error) {
        return { kind: 'error', text: error.message };
      }
    },
  }));

  function denial(name, agent, args) {
    if (!root(agent)) return rootOnly;
    if (name === 'codex_persistent') return args?.action === 'on' && !target(agent) ? routeOnly : undefined;
    if (!target(agent)) return routeOnly;
    if (!state.status(agent.id).enabled) return 'Codex Persistent is off.';
  }
  const defs = new Map();
  function register(definition, run) {
    const { name } = definition;
    defs.set(name, {
      ...definition, host: 'independent', output,
      async execute(args, exec) {
        const error = denial(name, exec.agent, args);
        if (error) throw new Error(error);
        return run(args, exec);
      },
    });
  }
  ctx.effect(() => ctx.tools.guard(exec => defs.has(exec.name) ? denial(exec.name, exec.agent, exec.arguments) : undefined));
  register({
    name: 'codex_persistent',
    description: 'Check or change persistent mode in this root session. Only openai-codex / gpt-6.3-astra can turn it on.',
    parameters: { type: 'object', properties: { action: { type: 'string', enum: actions } }, required: ['action'], additionalProperties: false },
  }, ({ action }, { agent }) => {
    if (!actions.includes(action)) throw new Error('Expected status, on or off.');
    return operate(agent, action);
  });
  register({
    name: 'clock_curr_time', description: 'Read the current host time in UTC.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    isConcurrencySafe: () => true,
  }, () => {
    const unixMs = now();
    return { unixMs, isoUtc: new Date(unixMs).toISOString(), formattedUtc: formattedUtc(unixMs) };
  });
  const shutdown = new AbortController();
  ctx.effect(() => () => shutdown.abort());
  register({
    name: 'clock_sleep', description: 'Wait locally without polling. New steering input or cancellation interrupts the wait.',
    parameters: {
      type: 'object', additionalProperties: false, required: ['seconds'],
      properties: { seconds: { type: 'number', minimum: 0, maximum: 86400 }, reason: { type: 'string' } },
    },
  }, (args, exec) => clockSleep(ctx, sleep, shutdown.signal, args, exec));
  ctx.effect(() => ctx.tools.include({
    get(name, scope) {
      const tool = defs.get(name);
      if (!tool) return undefined;
      return scope === undefined || !denial(name, scope) ? tool : undefined;
    },
    getAll(scope) {
      if (scope === undefined) return [...defs.values()];
      return [...defs.values()].filter(tool => !denial(tool.name, scope));
    },
  }));
}
