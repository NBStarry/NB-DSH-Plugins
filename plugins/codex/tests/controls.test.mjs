import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { act, createElement, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { apply } from '../controls.js';

const dom = new JSDOM('<!doctype html><body></body>');
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
after(() => dom.window.close());

const astra = { provider: 'openai-codex', model: 'gpt-6.3-astra' };
const other = { ...astra, model: 'gpt-6.2-astra' };
const off = { codexFast: { enabled: null }, codexPersistent: { enabled: false, eligible: true } };

function store(value) {
  const listeners = new Set();
  return {
    get: () => value,
    getSnapshot: () => value,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    set(next) {
      value = next;
      for (const fn of listeners) fn();
    },
    listeners,
  };
}

function success(enabled) {
  const result = { kind: 'success', text: JSON.stringify({ ok: true, state: { enabled } }) };
  return { ok: true, value: { result } };
}

function setup(t, { config, execute = () => success(true), model = astra } = {}) {
  const container = document.createElement('div');
  const root = createRoot(container);
  const directory = store({ current: model });
  const commands = [];
  const disposers = [];
  let slot, locales;
  let loads = 0;
  apply({
    effect: fn => disposers.push(fn()),
    locale: {
      register(ns, dict) {
        locales = { ns, dict };
        return () => { locales = null; };
      },
    },
    slots: {
      inject(name, fn) {
        assert.equal(name, 'conversation.input.right');
        disposers.push(fn());
      },
      register(options, component) {
        slot = { options, component };
        return () => { slot = null; };
      },
    },
    sessions: {
      subagentAddress: id => id === 'member' ? { mode: 'continuable' } : undefined,
    },
    modelDirectories: {
      directoryFor(id) {
        if (id === 'unbound') throw new Error('No binding');
        return { store: directory, load: async () => { loads++; } };
      },
    },
    remote: { commands: {
      execute(id, line, attachments, signal) {
        assert.deepEqual(attachments, []);
        commands.push({ id, line, signal });
        return execute(line);
      },
    } },
  }, config);
  assert.equal(slot.options.locale, locales.ns);
  t.after(async () => {
    await act(() => root.unmount());
    for (const dispose of disposers.reverse()) dispose();
    assert.equal(slot, null);
    assert.equal(locales, null);
    assert.equal(directory.listeners.size, 0);
    assert.equal(config?.fastInheritSubagents?.listeners?.size ?? 0, 0);
  });

  const injected = new Map();
  const translations = Object.fromEntries(Object.entries(locales.dict).map(([lang, dict]) => [lang, key => dict[key]]));
  async function render(values = off, { id = 'root', lang = 'zh', cached = {} } = {}) {
    if (!injected.has(id)) injected.set(id, slot.options.inject(id));
    const { hooks, ...props } = injected.get(id);
    for (const [name, source] of Object.entries(hooks)) {
      props[`use${name[0].toUpperCase()}${name.slice(1)}`] = select =>
        select(useSyncExternalStore(source.subscribe, source.getSnapshot));
    }
    await act(() => root.render(createElement(slot.component, {
      ...props, sessionId: id, t: translations[lang],
      useProjection: key => values[key],
      useSessions: select => select({ projectionsBySession: { [id]: { values: cached } } }),
    })));
  }
  return {
    render, commands, directory, container, loads: () => loads,
    fast: () => container.querySelector('[data-testid="codex-fast-toggle"]'),
    persistent: () => container.querySelector('[data-testid="codex-persistent-toggle"]'),
  };
}

test('root Codex model controls follow the directory, session projection and UTC deadline', async t => {
  const f = setup(t);
  await f.render();
  assert.equal(f.fast().textContent, 'Fast');
  assert.equal(f.persistent().textContent, '持续');
  assert.equal(f.fast().getAttribute('aria-pressed'), 'false');
  assert.equal(f.fast().getAttribute('aria-label'), f.fast().title);
  assert.equal(f.fast().querySelector('svg').getAttribute('aria-hidden'), 'true');
  assert.match(f.fast().title, /优先处理.*额外用量.*子代理会继承/);
  assert.match(f.container.querySelector('style').textContent, /max-width:640px/);
  assert.equal(f.commands.length, 0);
  assert.equal(f.loads(), 1);
  await act(() => f.directory.set({ current: other }));
  assert.ok(f.fast());
  assert.equal(f.persistent(), null);
  await act(() => f.directory.set({ current: { ...astra, provider: 'openai' } }));
  assert.equal(f.fast(), null);
  assert.equal(f.persistent(), null);
  await act(() => f.directory.set({ current: null }));
  const cached = {
    modelSelection: { next: astra }, codexFast: { enabled: true },
    codexPersistent: { enabled: true, deadlineAt: Date.UTC(2026, 11, 14) },
  };
  await f.render({}, { cached, lang: 'en', id: 'unbound' });
  assert.equal(f.fast().dataset.active, 'true');
  assert.match(f.persistent().title, /2026-12-14 00:00 UTC/);
  assert.equal(f.persistent().textContent, 'Persistent');
});

test('team lead stays eligible; addressed members, projected children and ineligible sessions stay hidden', async t => {
  const f = setup(t);
  await f.render({}, { id: 'member' });
  assert.equal(f.loads(), 0);
  for (const values of [{ subagent: {} }, { codexPersistent: { isSubagent: true } }, { codexPersistent: { eligible: false } }]) {
    await f.render(values);
    assert.equal(f.fast(), null);
    assert.equal(f.persistent(), null);
  }
  assert.equal(f.commands.length, 0);
  await f.render({ ...off, subagent: null, agentTeam: { enabled: true } });
  assert.ok(f.fast());
  assert.ok(f.persistent());
});

test('Fast tooltip tracks synced inheritance without remount and defaults to enabled', async t => {
  const ref = store(undefined);
  const f = setup(t, { config: { fastInheritSubagents: ref } });
  await f.render(off, { lang: 'en' });
  const button = f.fast();
  assert.match(button.title, /priority processing.*Additional usage.*Subagents inherit/);
  await act(() => ref.set(false));
  assert.match(button.title, /Subagents do not inherit/);
  await f.render();
  assert.match(button.title, /子代理不会继承/);
  await act(() => ref.set(true));
  assert.match(button.title, /子代理会继承/);
  assert.equal(f.loads(), 1);
});

test('explicit independent commands, busy guard, projection-driven off and retry after errors', async t => {
  const gate = Promise.withResolvers();
  const results = [gate.promise, success(true), success(false), success(false),
    { ok: true, value: { result: { kind: 'error', text: 'Subagent denied' } } },
    success(null), success(true)];
  const f = setup(t, { execute: () => results.shift() });
  await f.render();
  await act(() => { f.fast().click(); f.fast().click(); });
  assert.equal(f.fast().disabled, true);
  assert.equal(f.fast().getAttribute('aria-busy'), 'true');
  assert.equal(f.persistent().disabled, false);
  await act(() => f.persistent().click());
  await act(() => gate.resolve(success(true)));
  assert.equal(f.fast().disabled, false);
  await f.render({ codexFast: { enabled: true }, codexPersistent: { enabled: true } });
  await act(() => { f.fast().click(); f.persistent().click(); });
  assert.deepEqual(f.commands.map(c => c.line), [
    '/fast on --json', '/persistent {"action":"on"}', '/fast off --json', '/persistent {"action":"off"}',
  ]);
  await f.render();
  await act(() => { f.fast().click(); f.persistent().click(); });
  assert.match(f.fast().title, /Subagent denied/);
  assert.match(f.persistent().title, /返回格式无效/);
  assert.equal(f.fast().dataset.error, 'true');
  await act(() => f.fast().click());
  assert.equal(f.fast().dataset.error, 'false');
});

test('missing projections probe status; stale reads and writes cannot cross clicks or session switches', async t => {
  const gates = Array.from({ length: 4 }, () => Promise.withResolvers());
  let index = 0;
  const f = setup(t, { execute: () => gates[index++].promise });
  await f.render({});
  assert.deepEqual(f.commands.map(c => c.line), ['/fast status --json', '/persistent {"action":"status"}']);
  await act(() => f.fast().click());
  assert.equal(f.commands[0].signal.aborted, true);
  await act(() => gates[2].resolve(success(true)));
  await act(() => gates[0].resolve(success(null)));
  assert.equal(f.fast().dataset.active, 'true');
  await act(() => f.fast().click());
  assert.equal(f.commands[3].line, '/fast off --json');
  await f.render(off, { id: 'next' });
  assert.equal(f.commands[1].signal.aborted, true);
  assert.equal(f.commands[3].signal.aborted, true);
  await act(() => { gates[1].resolve(success(true)); gates[3].resolve(success(false)); });
  assert.equal(f.persistent().dataset.active, 'false');
  assert.equal(f.fast().disabled, false);
});

test('settings stage edits, fence concurrent writes and restore current values after rejection', async t => {
  const { registerSettings } = await import('../settings.js');
  let definition, Page;
  registerSettings({
    effect: fn => fn(), locale: { register() {} },
    slots: { inject: (_, fn) => fn(), register(options, component) { definition = options; Page = component; } },
  });
  assert.equal(definition.key, '@nbstarry/dsh-codex#nbstarry-codex');
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  t.after(async () => { await act(() => root.unmount()); container.remove(); });
  const value = { fastDefaultForNewSessions: true, fastInheritSubagents: true, overloadRetry: true, accountsFirstSnapshotTimeoutMs: 10000 };
  const calls = [];
  const paint = (revision, writable = true) => act(() => root.render(createElement(Page, { t: k => k, view: 'page',
    form: { state: { value, revision, writable }, async mutate(ops, at) { calls.push({ ops, at }); return false; } },
  })));
  await paint(2);
  const boxes = container.querySelectorAll('[type=checkbox]');
  assert.equal(boxes.length, 3);
  const save = container.querySelector('[type=submit]');
  assert.equal(save.disabled, true);
  await act(() => boxes[0].click());
  assert.equal(calls.length, 0);
  await paint(3);
  await act(() => save.click());
  assert.deepEqual(calls, [{ ops: [{ op: 'set', path: ['fastDefaultForNewSessions'], value: false }], at: 2 }]);
  assert.equal(container.querySelector('[role=status]').textContent, 'error');
  await act(() => container.querySelector('[type=button]').click());
  assert.equal(boxes[0].checked, true);
  await paint(4, false);
  assert.equal(boxes[1].disabled, true);
});
