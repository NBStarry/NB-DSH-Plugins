import { createLiveSession } from './test-runtime.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

const { Context } = await import('@deepseek-ai/cordis');
const { default: Sessions } = await import('@deepseek-ai/dsh-session-store');
const { PersistedSessionDataService } = await import('@deepseek-ai/dsh-session-data-persisted');
const { default: Projections } = await import('@deepseek-ai/dsh-session-projection');
const { createUserMessage, isAgentLoopRequest, markAgentLoopRequest } = await import('@deepseek-ai/dsh-llm');
const { createState } = await import('./state.js');
const { registerStream } = await import('./stream.js');
const { currentActivation } = await import('./transport.js');

const day = 86_400_000;
const steer = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'steer' }] });
const request = (sessionId, overrides) => markAgentLoopRequest(Object.freeze({
  provider: 'openai-codex', model: 'gpt-6.3-astra', sessionId,
  reasoningEffort: 'high', messages: Object.freeze([steer]), ...overrides,
}));

async function fixture(t, reminderIntervalMs) {
  const host = new Context();
  t.after(() => host.fiber.dispose());
  await host.plugin(Sessions);
  await host.plugin(PersistedSessionDataService);
  await host.plugin(Projections);
  const session = await createLiveSession(host);
  const other = await createLiveSession(host);
  const roots = [session, other].map(session => ({ id: session.id, session }));
  const clock = { time: 0 };
  const now = () => clock.time;
  const state = await createState({
    agents: { roots: () => roots, get: id => roots.find(a => a.id === id) },
    get: () => undefined, sessionProjections: host.sessionProjections,
  }, now);
  await state.setEnabled(session.id, true);
  const llm = { forAdapter: options => options };
  const original = llm.forAdapter;
  let stream;
  registerStream({
    llm,
    on(event, listener) {
      assert.equal(event, 'llm/stream');
      stream = listener;
    },
    effect(setup) {
      const dispose = setup();
      t.after(() => {
        dispose();
        assert.equal(llm.forAdapter, original);
      });
    },
  }, state, { now, reminderIntervalMs });
  async function send(options = request(session.id)) {
    const [output] = await Array.fromAsync(stream(options, async function* () {
      yield llm.forAdapter(options);
    }));
    return output;
  }
  return { session, other, clock, state, roots, stream, send, llm };
}

function prompt(output, index = -1) {
  const message = output.messages.at(index);
  assert.equal(message.role, 'developer');
  assert.equal(message.content[0].type, 'text');
  return message.content[0].text;
}

test('real turn projection: first match, same-turn steer, 10-min reminders, rolling 12h refresh and new turn', async t => {
  const { clock, send, session, state } = await fixture(t);
  const id = session.id;
  session.append('turn/start', { turn: 1 });
  const other = request(id, { provider: 'codex' });
  assert.equal(await send(other), other);
  assert.equal(state.status(id).turnStartedAt, null);
  const options = request(id);
  const output = await send(options);
  assert.ok(Object.isFrozen(output) && Object.isFrozen(output.messages) && isAgentLoopRequest(output));
  assert.equal(output.reasoningEffort, 'high');
  assert.deepEqual(options.messages, [steer]);
  assert.equal(output.messages[1], steer);
  const first = prompt(output, 0);
  assert.ok(first.startsWith('<developer_instructions><persistent_mode>'));
  assert.match(first, /clock_sleep.*clock_curr_time/);
  assert.ok(first.includes('</persistent_mode>\n\nThe task deadline is 1970-01-02T00:00:00.000Z.</developer_instructions>'));
  assert.doesNotMatch(first, /current_time_reminder/);
  assert.equal(prompt(output), '<current_time_reminder>It is 1970-01-01 00:00:00 UTC.</current_time_reminder>');
  session.append('user/message', steer, { surfaceOp: 'append' });
  const seq = session.seq;
  clock.time = 599_999;
  const quiet = await send();
  assert.equal(prompt(quiet, 0), first);
  assert.deepEqual(quiet.messages.slice(1), [steer]);
  assert.equal(session.seq, seq);
  clock.time++;
  assert.match(prompt(await send()), /00:10:00 UTC/);
  clock.time = day / 2 - 1;
  await send();
  assert.equal(state.status(id).deadlineAt, day);
  for (clock.time = day / 2; clock.time <= day; clock.time += day / 2) {
    const refreshed = await send();
    assert.match(prompt(refreshed), /current_time_reminder/);
    assert.ok(prompt(refreshed, 0).includes(new Date(clock.time + day).toISOString()));
    assert.equal(state.status(id).turnStartedAt, 0);
    assert.equal(state.status(id).deadlineAt, clock.time + day);
  }
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } });
  session.append('turn/start', { turn: 2 });
  clock.time = day + 1;
  assert.match(prompt(await send()), /current_time_reminder/);
  assert.equal(state.status(id).turnStartedAt, clock.time);
  assert.equal(state.status(id).deadlineAt, clock.time + day);
});

test('a stable prefix follows all leading systems as history grows; only reminders add a suffix', async t => {
  const { send, clock, session } = await fixture(t);
  const systems = ['a', 'b'].map(id => Object.freeze({ role: 'system', id }));
  const assistant = Object.freeze({ role: 'assistant' });
  const step = (...history) => send(request(session.id, { messages: Object.freeze([...systems, ...history]) }));
  const initial = await step();
  const prefix = prompt(initial, 2);
  assert.ok(prefix.endsWith('</developer_instructions>'));
  assert.doesNotMatch(prefix, /current_time_reminder/);
  assert.deepEqual(initial.messages.slice(0, 2), systems);
  assert.equal(initial.messages.length, 4);
  assert.match(prompt(initial), /^<current_time_reminder>/);
  clock.time++;
  const quiet = await step(steer);
  assert.equal(prompt(quiet, 2), prefix);
  assert.deepEqual(quiet.messages, [...systems, quiet.messages[2], steer]);
  clock.time = 600_000;
  const later = await step(steer, assistant);
  assert.equal(prompt(later, 2), prefix);
  assert.deepEqual(later.messages.slice(0, -1), [...systems, later.messages[2], steer, assistant]);
  assert.equal(prompt(later), '<current_time_reminder>It is 1970-01-01 00:10:00 UTC.</current_time_reminder>');
  assert.ok(Object.isFrozen(later.messages) && later.messages.every(Object.isFrozen));
});

test('strict route, live root eligibility, independent overlapping clocks and nested inactive streams', async t => {
  const { clock, send, session, other, state, roots, stream, llm } = await fixture(t, 100);
  const main = request(session.id);
  const second = request(other.id);
  for (const outside of [second, request(), request('missing'), request(session.id, { model: 'gpt-6.3-astra-2' })]) {
    assert.equal(await send(outside), outside);
  }
  await state.setEnabled(other.id, true);
  roots[1].options = { subagentDepth: 1 };
  assert.equal(await send(second), second);
  roots[1].options.subagentDepth = 0;
  const outer = stream(main, async function* () {
    yield llm.forAdapter(main);
    assert.equal((await send(request())).messages.length, 1);
    assert.equal(llm.forAdapter(second), second);
    yield llm.forAdapter(main);
    yield llm.forAdapter(main);
  });
  assert.match(prompt((await outer.next()).value), /00:00:00 UTC/);
  clock.time = 1000;
  assert.match(prompt(await send(second)), /00:00:01 UTC/);
  assert.match(prompt((await outer.next()).value), /00:00:00 UTC/);
  assert.equal(state.status(session.id).deadlineAt, day);
  assert.equal(state.status(other.id).deadlineAt, day + 1000);
  clock.time += 100;
  assert.match(prompt(await send(second)), /current_time_reminder/);
  await state.setEnabled(session.id, false);
  assert.equal((await outer.next()).value, main);
  await outer.return();
  assert.equal(currentActivation(), undefined);
  assert.equal(llm.forAdapter(main), main);
});

test('early return and downstream failure never change caller options or leak scope', async t => {
  const { session, stream, llm } = await fixture(t);
  const options = { ...request(session.id) };
  const original = options.messages;
  const partial = stream(options, async function* () { yield llm.forAdapter(options); });
  assert.notEqual((await partial.next()).value.messages, original);
  await partial.return();
  await assert.rejects(Array.fromAsync(stream(options, () => { throw new Error('stop'); })), /stop/);
  assert.equal(currentActivation(), undefined);
  assert.equal(llm.forAdapter(options), options);
  assert.equal(options.messages, original);
});
