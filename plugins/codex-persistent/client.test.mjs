import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const code = await readFile(new URL('./client.js', import.meta.url), 'utf8');

function createStore(initial) {
  let snapshot = initial;
  const listeners = new Set();
  return {
    getSnapshot: () => snapshot,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    set(next) {
      snapshot = next;
      for (const fn of listeners) fn();
    },
  };
}

function setup({
  sessionId = 'root-1',
  subagentAddress = undefined,
  directoryInitial = { current: { provider: 'openai-codex', model: 'gpt-6.3-astra' } },
  executeImpl,
} = {}) {
  let states = [];
  let cursor = 0;
  let refs = [];
  let refCursor = 0;
  let effects = [];
  let effectRecords = [];
  let effectCursor = 0;

  function depsChanged(prev, next) {
    if (!prev || !next || prev.length !== next.length) return true;
    return prev.some((v, idx) => !Object.is(v, next[idx]));
  }

  const React = {
    Fragment: Symbol('Fragment'),
    createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
    useState(init) {
      const i = cursor++;
      if (!(i in states)) states[i] = typeof init === 'function' ? init() : init;
      const setState = value => {
        states[i] = typeof value === 'function' ? value(states[i]) : value;
      };
      return [states[i], setState];
    },
    useRef(init) {
      const i = refCursor++;
      if (!(i in refs)) refs[i] = { current: init };
      return refs[i];
    },
    useCallback: fn => fn,
    useEffect(fn, deps) {
      const i = effectCursor++;
      effects.push({ i, fn, deps });
    },
    useSyncExternalStore: (_sub, getSnapshot) => getSnapshot(),
  };

  let plugin;
  vm.runInNewContext(code, {
    window: {
      __ModuleLoader__: {
        load(definition) {
          plugin = definition.factory(name => {
            assert.equal(name, 'react');
            return React;
          });
        },
      },
    },
    AbortController,
    Date,
    JSON,
    Error,
  });

  const locales = [];
  const registered = [];
  const commands = [];
  const disposers = [];
  const directoryStore = createStore(directoryInitial);
  let loadCalls = 0;
  const directory = {
    store: directoryStore,
    load: () => { loadCalls++; },
  };

  const ctx = {
    effect(fn) {
      const d = fn();
      disposers.push(d);
      return d;
    },
    locale: {
      current: 'zh',
      register(ns, dict) {
        locales.push({ ns, dict });
        return () => {};
      },
    },
    sessions: {
      subagentAddress: id => (typeof subagentAddress === 'function' ? subagentAddress(id) : subagentAddress),
    },
    modelDirectories: {
      directoryFor: () => directory,
    },
    remote: {
      commands: {
        execute(targetSessionId, rawInput, attachments, signal) {
          commands.push({ sessionId: targetSessionId, rawInput, attachments, signal });
          return executeImpl(targetSessionId, rawInput, attachments, signal);
        },
      },
    },
    slots: {
      inject(_name, factory) {
        const d = factory();
        disposers.push(d);
        return d;
      },
      register(options, component) {
        const entry = { options, component };
        registered.push(entry);
        return () => {
          const idx = registered.indexOf(entry);
          if (idx !== -1) registered.splice(idx, 1);
        };
      },
    },
  };

  plugin.apply(ctx);
  assert.equal(registered.length, 1);
  const slot = registered[0];

  function render({ id = sessionId, projections = {}, t = k => k, useProjection } = {}) {
    cursor = 0;
    refCursor = 0;
    effectCursor = 0;
    effects = [];
    const injected = slot.options.inject(id);
    let tree = slot.component({
      ...injected,
      useProjection: useProjection ?? (key => projections[id]?.values?.[key]),
      useSessions: selector => selector({ projectionsBySession: projections }),
      t,
    });
    while (tree && typeof tree.type === 'function') {
      tree = tree.type(tree.props);
    }
    for (const eff of effects) {
      const prev = effectRecords[eff.i];
      if (!prev || depsChanged(prev.deps, eff.deps)) {
        prev?.cleanup?.();
        const cleanup = eff.fn();
        effectRecords[eff.i] = { deps: eff.deps, cleanup: typeof cleanup === 'function' ? cleanup : undefined };
      }
    }
    return tree;
  }

  return {
    slot,
    locales,
    commands,
    directoryStore,
    render,
    loadCalls: () => loadCalls,
    dispose() {
      for (const rec of effectRecords.splice(0)) rec?.cleanup?.();
      for (const d of disposers.reverse()) d?.();
    },
  };
}

test('registers slot, locale zh/en, and cleans up on dispose', () => {
  const f = setup();
  assert.equal(f.slot.options.name, 'conversation.input.right');
  assert.equal(f.slot.options.id, 'codex-persistent');
  assert.equal(f.locales.length, 1);
  assert.equal(f.locales[0].ns, 'codex-persistent');
  assert.ok(f.locales[0].dict.zh.label);
  assert.ok(f.locales[0].dict.en.label);
  f.dispose();
});

test('visible only on eligible root session using openai-codex / gpt-6.3-astra', () => {
  const f = setup();
  const rootProj = {
    'root-1': { values: { codexPersistent: { enabled: false, eligible: true, isSubagent: false } } },
  };
  const visible = f.render({ projections: rootProj });
  assert.equal(visible.type, 'button');
  assert.equal(visible.props['aria-pressed'], false);
  assert.equal(visible.props['data-active'], 'false');

  f.directoryStore.set({ current: { provider: 'openai-codex', model: 'gpt-6.2-astra' } });
  assert.equal(f.render({ projections: rootProj }), null);

  f.directoryStore.set({ current: null });
  const fallbackProj = {
    'root-1': {
      values: {
        codexPersistent: { enabled: true, eligible: true, isSubagent: false, deadlineAt: Date.UTC(2026, 11, 14, 0, 0) },
        modelSelection: { next: { provider: 'openai-codex', model: 'gpt-6.3-astra' } },
      },
    },
  };
  const active = f.render({ projections: fallbackProj });
  assert.equal(active.type, 'button');
  assert.equal(active.props['aria-pressed'], true);
  assert.equal(active.props['data-active'], 'true');
  assert.match(active.props.title, /2026-12-14 00:00 UTC/);

  assert.equal(f.render({
    projections: { 'root-1': { values: { codexPersistent: { enabled: true, eligible: false, isSubagent: true } } } },
  }), null);
  // Null subagent projection (absent subagent metadata in live DSH) must keep toggle visible.
  assert.equal(f.render({
    projections: { 'root-1': { values: { codexPersistent: { enabled: true, eligible: true, isSubagent: false }, subagent: null, modelSelection: { next: { provider: 'openai-codex', model: 'gpt-6.3-astra' } } } } },
  })?.type, 'button');
  assert.equal(f.render({
    projections: { 'root-1': { values: { codexPersistent: { enabled: false, eligible: true, isSubagent: false }, subagent: {} } } },
  }), null);
  f.dispose();

  const sub = setup({ subagentAddress: () => ({ parent: 'root-1' }) });
  assert.equal(sub.render({ projections: rootProj }), null);
  sub.dispose();
});

test('one-click toggle invokes explicit /persistent JSON on/off without modal and guards busy/race/errors', async () => {
  let resolver;
  const f = setup({
    executeImpl: (_id, rawInput) => {
      const action = JSON.parse(rawInput.replace('/persistent ', '')).action;
      if (action === 'on') {
        return new Promise(resolve => { resolver = resolve; });
      }
      return Promise.resolve({
        ok: true,
        value: { result: { kind: 'success', text: JSON.stringify({ ok: true, state: { enabled: false, eligible: true, isSubagent: false } }) } },
      });
    },
  });

  const projOff = {
    'root-1': { values: { codexPersistent: { enabled: false, eligible: true, isSubagent: false } } },
  };
  const btn = f.render({ projections: projOff });
  const clickPromise = btn.props.onClick();
  assert.equal(f.commands.length, 1);
  assert.equal(f.commands[0].rawInput, '/persistent {"action":"on"}');

  // Re-render while in flight: button stays disabled & ignores duplicate clicks.
  const busyBtn = f.render({ projections: projOff });
  assert.equal(busyBtn.props.disabled, true);
  assert.equal(busyBtn.props['aria-busy'], true);
  await busyBtn.props.onClick();
  assert.equal(f.commands.length, 1);

  resolver({
    ok: true,
    value: { result: { kind: 'success', text: JSON.stringify({ ok: true, state: { enabled: true, eligible: true, isSubagent: false, deadlineAt: null } }) } },
  });
  await clickPromise;

  const afterOn = f.render({});
  assert.equal(afterOn.props['aria-pressed'], true);
  assert.equal(afterOn.props.disabled, false);

  await afterOn.props.onClick();
  assert.equal(f.commands.at(-1).rawInput, '/persistent {"action":"off"}');
  const afterOff = f.render({});
  assert.equal(afterOff.props['aria-pressed'], false);
  f.dispose();
});

test('ignores late status/toggle response after sessionId change and handles non-blocking errors', async () => {
  const gates = new Map();
  const f = setup({
    executeImpl: id => new Promise(resolve => { gates.set(id, resolve); }),
  });

  // Projection absent -> triggers status probe for root-1.
  f.render({ id: 'root-1', projections: {} });
  assert.equal(f.commands.length, 1);
  assert.equal(f.commands[0].rawInput, '/persistent {"action":"status"}');

  // Switch to root-2 before root-1 status resolves; late root-1 response must not leak.
  f.render({ id: 'root-2', projections: {} });
  gates.get('root-1')({
    ok: true,
    value: { result: { kind: 'success', text: JSON.stringify({ ok: true, state: { enabled: true, eligible: true, isSubagent: false } }) } },
  });
  await Promise.resolve();
  await Promise.resolve();

  const btn2 = f.render({ id: 'root-2', projections: {} });
  assert.equal(btn2.props['aria-pressed'], false);
  f.dispose();

  const errFixture = setup({
    executeImpl: async () => ({ ok: true, value: { result: { kind: 'error', text: 'Subagent denied' } } }),
  });
  const errBtn = errFixture.render({
    projections: { 'root-1': { values: { codexPersistent: { enabled: false, eligible: true, isSubagent: false } } } },
  });
  await errBtn.props.onClick();
  const afterErr = errFixture.render({
    projections: { 'root-1': { values: { codexPersistent: { enabled: false, eligible: true, isSubagent: false } } } },
  });
  assert.equal(afterErr.props['data-error'], 'true');
  assert.equal(afterErr.props['aria-pressed'], false);
  assert.match(afterErr.props.title, /Subagent denied/);
  errFixture.dispose();
});
