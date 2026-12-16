import { symbols } from '@deepseek-ai/cordis';
import { createDeveloperMessage, isAgentLoopRequest, markAgentLoopRequest } from '@deepseek-ai/dsh-llm';
import { currentActivation, scopedStream } from './transport.js';

const HALF_DAY = 12 * 60 * 60 * 1000;
const MODE = `<persistent_mode>
Work autonomously within the user's scope and permissions until the task is complete and verified, or clearly blocked. If blocked, explain what is needed to proceed. Do not wait out the budget after finishing.
Prefer clock_sleep for waits and clock_curr_time for time checks instead of polling. Respond promptly to user steer and respect interruptions or cancellation.
</persistent_mode>`;

export function isCodexRoute({ provider, model }) {
  return provider === 'openai-codex' && model === 'gpt-6.3-astra';
}

export function formattedUtc(unixMs) {
  return new Date(unixMs).toISOString().slice(0, 19).replace('T', ' ') + ' UTC';
}

function developer(text) {
  return createDeveloperMessage({ source: { kind: 'codex-persistent' }, content: [{ type: 'text', text }] });
}

// Insert after tool-history projection so the adapter keeps these developer messages.
function injectAfterProjection(llm, pending) {
  const instance = llm[symbols.original] ?? llm;
  const own = Object.getOwnPropertyDescriptor(instance, 'forAdapter');
  const original = instance.forAdapter;
  if (typeof original !== 'function') throw new Error('Missing DSH llm.forAdapter');
  function wrapped(...args) {
    const options = original.apply(this, args);
    const active = currentActivation();
    const prompt = pending.get(active);
    if (!prompt || options.sessionId !== prompt.id || !isCodexRoute(options) || !active().persistent) return options;
    const messages = [...options.messages];
    let start = 0;
    while (messages[start]?.role === 'system') start++;
    messages.splice(start, 0, prompt.prefix);
    if (prompt.reminder) messages.push(prompt.reminder);
    const copy = { ...options, messages };
    if (Object.isFrozen(options)) {
      Object.freeze(messages);
      Object.freeze(copy);
    }
    return isAgentLoopRequest(options) ? markAgentLoopRequest(copy) : copy;
  }
  instance.forAdapter = wrapped;
  return () => {
    if (instance.forAdapter !== wrapped) return;
    if (own) Object.defineProperty(instance, 'forAdapter', own);
    else delete instance.forAdapter;
  };
}

const OVERLOAD = 'Codex error: Our servers are currently overloaded. Please try again later.';
const WEBSOCKET = new Set(['WebSocket error', 'Codex error: WebSocket error']);

// Only change the error category. The native policy decides whether and when to retry.
function classify(chunk) {
  const failure = chunk.reason.kind === 'error' && chunk.reason.failure;
  if (failure?.code !== 'PI_AI_ERROR') return chunk;
  let code;
  if (failure.message === OVERLOAD && (failure.status === undefined || failure.status === 503)) code = 'SERVER';
  else if (WEBSOCKET.has(failure.message) && failure.status === undefined) code = 'TRANSPORT';
  else return chunk;
  return { ...chunk, reason: { ...chunk.reason, failure: { ...failure, code } } };
}

export function registerStream(ctx, state, {
  fast = () => false, retry = () => true, now = Date.now, reminderIntervalMs = 600_000,
} = {}) {
  if (!Number.isSafeInteger(reminderIntervalMs) || reminderIntervalMs < 1) {
    throw new RangeError('reminderIntervalMs must be a positive safe integer');
  }
  function matches(options) {
    if (!options.sessionId || !isCodexRoute(options)) return false;
    const view = state.status(options.sessionId);
    return view?.eligible === true && view.enabled === true && !view.isSubagent;
  }
  const pending = new WeakMap();
  let disposed = false;
  ctx.effect(() => {
    const restore = injectAfterProjection(ctx.llm, pending);
    return () => { disposed = true; restore(); };
  });
  ctx.on('llm/stream', (options, next) => {
    if (options.provider !== 'openai-codex') return scopedStream(false, next);
    const id = options.sessionId;
    const active = () => ({
      fast: !disposed && !!id && fast(id),
      persistent: !disposed && matches(options),
    });
    const stream = scopedStream(active, async () => {
      if (currentActivation() !== active || !active().persistent) return next();
      const view = state.status(id);
      const time = now();
      // The session projection clears timing on turn/start, not on same-turn steer.
      const start = view.turnStartedAt == null;
      const refresh = start || view.deadlineAt == null || time >= view.deadlineAt - HALF_DAY;
      const remind = refresh || view.lastReminderAt == null || time - view.lastReminderAt >= reminderIntervalMs;
      let deadlineAt = view.deadlineAt;
      if (remind) {
        const updated = await state.updateTiming(id, {
          turnStartedAt: start ? time : view.turnStartedAt,
          deadlineAt: refresh ? time + 2 * HALF_DAY : deadlineAt,
          lastReminderAt: time,
        });
        if (!active().persistent || !updated.enabled) return next();
        deadlineAt = updated.deadlineAt;
      }
      const deadline = new Date(deadlineAt).toISOString();
      pending.set(active, {
        id,
        prefix: developer('<developer_instructions>' + MODE + '\n\nThe task deadline is ' + deadline + '.</developer_instructions>'),
        reminder: remind ? developer('<current_time_reminder>It is ' + formattedUtc(time) + '.</current_time_reminder>') : null,
      });
      return next();
    });
    return results(stream, options);
  });

  async function* results(stream, options) {
    for await (const chunk of stream) {
      yield chunk.type === 'finish' && !disposed && !options.signal?.aborted && retry() ? classify(chunk) : chunk;
    }
  }
}
