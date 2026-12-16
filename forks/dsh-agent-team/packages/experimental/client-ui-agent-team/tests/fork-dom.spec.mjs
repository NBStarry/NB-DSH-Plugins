// Real fork browser artifact + React DOM/jsdom: verifies single-row registration, unified config card, and stylesheet lifecycle.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { join } from 'node:path';

const runtime = process.env.DSH_TEAM_TEST_RUNTIME;
if (!runtime) throw new Error('Set DSH_TEAM_TEST_RUNTIME to the prepared candidate runtime checkout (no dependency installation).');
const hostRequire = createRequire(join(runtime, 'package.json'));
const uiPkgPath = existsSync(join(runtime, 'packages/client/ui-agent-team/package.json'))
  ? join(runtime, 'packages/client/ui-agent-team/package.json')
  : join(runtime, 'packages/experimental/client-ui-agent-team/package.json');
const uiRequire = createRequire(uiPkgPath);
const { JSDOM } = hostRequire('jsdom');
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
for (const key of ['window', 'document', 'HTMLElement', 'HTMLDialogElement', 'Event', 'MouseEvent']) globalThis[key] = dom.window[key];
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const React = uiRequire('react');
const { render, fireEvent, cleanup, waitFor } = uiRequire('@testing-library/react');
const code = await readFile(new URL('../../../../dist/client.js', import.meta.url), 'utf8');
const ReactDOM = uiRequire('react-dom');
const jsxRuntime = uiRequire('react/jsx-runtime');

const CONFIG_KEY = '@local/dsh-agent-team-fork#fork-board';

function fixture({ language = 'en' } = {}) {
  let plugin, dict, translations, localeNamespace;
  const disposers = [];
  const registrations = [];
  vm.runInNewContext(code, {
    document, setTimeout, clearTimeout,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    AbortController, queueMicrotask,
    window: {
      __ModuleLoader__: {
        load(def) {
          assert.equal(def.id, '@local/dsh-agent-team-fork');
          plugin = def.factory(name => {
            if (name === 'zod') return hostRequire('zod');
            if (name === 'react') return React;
            if (name === 'react-dom') return ReactDOM;
            if (name === 'react/jsx-runtime') return jsxRuntime;
            throw new Error(`unexpected browser module: ${name}`);
          });
        },
      },
    },
  });
  plugin.apply({
    locale: {
      register(ns, locales) {
        localeNamespace = ns;
        translations = locales[language];
        dict = Object.fromEntries(Object.entries(translations)
          .filter(([key]) => key.startsWith('manage.'))
          .map(([key, value]) => [key.slice(7), value]));
        return () => {};
      },
    },
    logger: { warn() {} },
    effect: fn => { const dispose = fn(); disposers.push(dispose); return dispose; },
    sessions: { list: { getSnapshot: () => ({ byId: {}, projectionsBySession: {} }), subscribe: () => () => {} } },
    uiWorkspace: { openSession: () => {} },
    remote: {},
    slots: {
      entriesOfSlot: () => [],
      inject: (_name, fn) => fn(),
      register: (options, component) => { registrations.push({ options, component }); return () => {}; },
    },
  });
  return {
    plugin, dict, translations, localeNamespace, registrations,
    dispose: () => disposers.reverse().forEach(fn => fn?.()),
  };
}

test('single-row plugin uses local.teamBoard, registers #fork-board config, and cleans stylesheet on dispose', () => {
  const f = fixture();
  try {
    assert.deepEqual([...f.plugin.inject], ['sessions', 'uiWorkspace', 'slots', 'locale', 'remote']);
    assert.equal(f.localeNamespace, 'local.teamBoard');
    assert.equal(f.registrations.filter(entry => entry.options.name === 'conversation.session.header.actions').length, 0);
    assert.equal(f.registrations.find(entry => entry.options.id === 'agent-team'), undefined);
    assert.equal(f.registrations.find(entry => entry.options.key === '@local/dsh-agent-team-fork#fork-management'), undefined);
    const row = f.registrations.find(entry => entry.options.key === CONFIG_KEY);
    assert.ok(row);
    assert.equal(row.options.locale, 'local.teamBoard');
    assert.equal(document.querySelectorAll('style[data-dsh-plugin="@local/dsh-agent-team-fork"]').length, 1);
  } finally {
    cleanup();
    f.dispose();
  }
  assert.equal(document.querySelectorAll('style[data-dsh-plugin="@local/dsh-agent-team-fork"]').length, 0);
});

test('unified #fork-board config card toggles switches and updates mode while preserving custom prompts', async () => {
  const f = fixture();
  try {
    const row = f.registrations.find(entry => entry.options.key === CONFIG_KEY);
    const summary = render(React.createElement(row.component, { view: 'summary', t: key => f.translations[key] }));
    assert.ok(summary.getByText(f.dict.policySummary));
    summary.unmount();

    const writes = [];
    const form = {
      state: {
        status: 'ready', writable: true, revision: 7,
        value: {
          unifiedBoardMessaging: true, managementEnabled: true,
          mode: 'balanced', coordinatorPrompt: 'custom-coordinator', balancedPrompt: 'custom-balanced', memberPrompt: 'custom-member',
        },
      },
      mutate: async (...args) => { writes.push(args); return true; },
    };
    const view = render(React.createElement(row.component, { view: 'page', form, t: key => f.translations[key] }));
    const defaultSwitch = view.getByRole('switch', { name: /^Enable Agent Teamwork by default for new sessions/ });
    assert.equal(view.getAllByRole('switch')[0], defaultSwitch);
    assert.equal(defaultSwitch.checked, true);
    const unifiedSwitch = view.getByRole('switch', { name: new RegExp(f.dict.unifiedBoardMessaging) });
    const managementSwitch = view.getByRole('switch', { name: new RegExp(f.dict.managementEnabled) });
    assert.equal(unifiedSwitch.checked, true);
    assert.equal(managementSwitch.checked, true);

    fireEvent.click(defaultSwitch);
    fireEvent.click(unifiedSwitch);
    fireEvent.change(view.getByLabelText(f.dict.policyMode), { target: { value: 'coordinator' } });
    fireEvent.click(view.getByRole('button', { name: f.dict.save }));
    await waitFor(() => assert.equal(writes.length, 1));
    assert.deepEqual(JSON.parse(JSON.stringify(writes[0])), [[
      { op: 'set', path: ['defaultTeamEnabled'], value: false },
      { op: 'set', path: ['unifiedBoardMessaging'], value: false },
      { op: 'set', path: ['mode'], value: 'coordinator' },
    ], 7]);
    assert.ok(view.getByText(f.dict.policySaved));

    fireEvent.click(managementSwitch);
    assert.ok(view.getByText(f.dict.managementDisabledNote));
    assert.equal(view.getByLabelText(f.dict.policyMode).disabled, true);
    fireEvent.click(view.getByRole('button', { name: f.dict.save }));
    await waitFor(() => assert.equal(writes.length, 2));
    assert.deepEqual(JSON.parse(JSON.stringify(writes[1])), [[
      { op: 'set', path: ['managementEnabled'], value: false },
    ], 7]);
  } finally {
    cleanup();
    f.dispose();
  }
});

test('unified config card handles revision conflicts, reset of all 7 keys, and zh translations', async () => {
  const f = fixture({ language: 'zh' });
  try {
    const row = f.registrations.find(entry => entry.options.key === CONFIG_KEY);
    const writes = [];
    const baseValue = {
      defaultTeamEnabled: false, unifiedBoardMessaging: true, managementEnabled: true,
      mode: 'coordinator', coordinatorPrompt: 'p1', balancedPrompt: 'p2', memberPrompt: 'p3',
    };
    const makeForm = (revision, writable = true) => ({
      state: { status: 'ready', writable, revision, value: baseValue },
      mutate: async (...args) => { writes.push(args); return true; },
    });
    const view = render(React.createElement(row.component, { view: 'page', form: makeForm(3), t: key => f.translations[key] }));
    assert.equal(view.getByRole('switch', { name: /^新建会话默认开启团队/ }).checked, false);
    fireEvent.change(view.getByLabelText(f.dict.policyMode), { target: { value: 'balanced' } });
    view.rerender(React.createElement(row.component, { view: 'page', form: makeForm(4), t: key => f.translations[key] }));
    assert.ok(view.getByRole('alert').textContent.includes(f.dict.policyConflict));
    assert.equal(view.getByRole('button', { name: f.dict.save }).disabled, true);
    fireEvent.click(view.getByRole('button', { name: f.dict.policyDiscard }));
    assert.equal(view.queryByRole('alert'), null);
    fireEvent.click(view.getByRole('button', { name: f.dict.policyReset }));
    await waitFor(() => assert.equal(writes.length, 1));
    assert.deepEqual(JSON.parse(JSON.stringify(writes[0])), [
      [
        { op: 'unset', path: ['defaultTeamEnabled'] },
        { op: 'unset', path: ['unifiedBoardMessaging'] },
        { op: 'unset', path: ['managementEnabled'] },
        { op: 'unset', path: ['mode'] },
        { op: 'unset', path: ['coordinatorPrompt'] },
        { op: 'unset', path: ['balancedPrompt'] },
        { op: 'unset', path: ['memberPrompt'] },
      ],
      4,
    ]);
    view.rerender(React.createElement(row.component, { view: 'page', form: { state: { status: 'loading' } }, t: key => f.translations[key] }));
    assert.ok(view.getByText(f.dict.policyUnavailable));
  } finally {
    cleanup();
    f.dispose();
  }
});
