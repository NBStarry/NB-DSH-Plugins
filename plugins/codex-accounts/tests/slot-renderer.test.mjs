/**
 * Real-renderer regression for the Models footer Codex account card.
 *
 * Loads a packaged Client artifact's actual bytes and renders `AccountsCard`
 * through the project's real `bindSnapshotSelector` hook — the same binding the
 * shipped slot renderer uses — in an isolated jsdom React tree. Controls:
 *
 *   red:   the official pre-fix TGZ's lib/client.js must fail under the real
 *          hook (it calls the selector hook without a selector);
 *   green: the fixed lib/client.js must render both states correctly:
 *          no native snapshot keeps the card visible and unavailable without
 *          an account form, while a synthetic legacy snapshot shows the add
 *          button and the saved account selected.
 *
 * No server, profile, credential, network, or installation is involved.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';

const RENDERER = process.env.DSH_RENDERER_ROOT;
const PLUGIN = process.env.DSH_CODEX_PLUGIN;
const OLD_LIB = process.env.DSH_CODEX_OLD_LIB;
const OUT = process.env.DSH_RENDERER_OUT;
for (const [name, value] of Object.entries({
  DSH_RENDERER_ROOT: RENDERER, DSH_CODEX_PLUGIN: PLUGIN, DSH_CODEX_OLD_LIB: OLD_LIB,
})) {
  if (!value) throw new Error(`${name} is required`);
}
/** Frozen artifact identities this regression is pinned to. */
const FIXED_LIB_SHA256 = 'b4384a8a163f9d741bac707f1be08cd114621691c5f01f584f9810b6f6410e3c';
const OLD_TGZ_LIB_SHA256 = '35ec798483aa7b78482ca8016f7252a9c9b35dc88e62cec5d6c4a2cb255bf84a';

const reactRequire = createRequire(join(RENDERER, 'packages/client/ui-renderer/package.json'));
const rootRequire = createRequire(join(RENDERER, 'package.json'));
const React = reactRequire('react');
const ReactDOMClient = reactRequire('react-dom/client');
const { JSDOM } = rootRequire('jsdom');
const act = React.act ?? reactRequire('react-dom/test-utils').act;
const { bindSnapshotSelector } = await import(pathToFileURL(join(RENDERER,
  'packages/client/ui-renderer/src/client/bind.ts')).href);
const sha256 = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const evidence = [];
const note = line => { evidence.push(line); console.log(line); };

// Own jsdom process only. Node 24 exposes a read-only global `navigator`, so it
// is defined explicitly rather than assigned.
const dom = new JSDOM('<!doctype html><html><body></body></html>');
globalThis.window = dom.window;
globalThis.document = dom.window.document;
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
globalThis.HTMLElement = dom.window.HTMLElement;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

/** One observable state cell; the real selector hook subscribes to these. */
function cell(value) {
  let current = value;
  const listeners = new Set();
  return {
    getSnapshot: () => current,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    publish(next) { current = next; for (const listener of [...listeners]) listener(); },
  };
}

/** Minimal Cordis seat: installs the synthetic adapter and captures the slot registration. */
function createSeat() {
  const accounts = cell(null);
  const availability = cell('loading');
  const dictionaries = {};
  let registration;
  let component;
  const cleanups = [];
  const adapter = {
    snapshot: accounts, availability,
    load: async () => ({}), beginLogin: async () => ({}), selectAccount: async () => ({}),
    answer: async () => ({}), cancel: async () => ({}),
  };
  const ctx = {
    codexAccountsUi: adapter,
    // Both packaged artifacts mount their adapter module first and the card
    // module second; only the card declares the 'slots' inject this seat serves.
    plugin: async (plugin) => {
      if (plugin === null || typeof plugin !== 'object' || typeof plugin.apply !== 'function') return;
      if (!Array.isArray(plugin.inject) || !plugin.inject.includes('slots')) return;
      await plugin.apply(ctx);
    },
    effect: effect => { const off = effect(); if (typeof off === 'function') cleanups.push(off); },
    on: () => () => {},
    get: () => undefined,
    locale: { register: (ns, messages) => { dictionaries[ns] = messages; return () => { delete dictionaries[ns]; }; } },
    slots: {
      inject: (name, registerSlot) => {
        if (name !== 'settings.models.footer') throw new Error(`unexpected slot ${name}`);
        const off = registerSlot();
        if (typeof off === 'function') cleanups.push(off);
      },
      register: (options, render) => { registration = options; component = render; return () => {}; },
    },
  };
  return {
    ctx, dictionaries, accounts, availability,
    publish(snapshot, status) { accounts.publish(snapshot); availability.publish(status); },
    get registration() { return registration; },
    get component() { return component; },
    dispose() { for (const off of cleanups.splice(0)) { try { off(); } catch { /* seat cleanup only */ } } },
  };
}

/** Load a packaged Client artifact's actual bytes through its module-loader banner. */
function loadPackaged(bytesPath) {
  const label = sha256(bytesPath).slice(0, 12);
  let exported;
  const previous = globalThis.window;
  globalThis.window = { __ModuleLoader__: { load: ({ factory }) => {
    exported = factory(specifier => {
      if (specifier === 'react') return React;
      if (specifier === '@deepseek-ai/cordis') return { Service: class {}, default: class {} };
      throw new Error(`unexpected packaged require ${specifier}`);
    });
  } } };
  try {
    vm.runInThisContext(readFileSync(bytesPath, 'utf8'), { filename: `${label}.js` });
  } finally {
    globalThis.window = previous;
  }
  if (exported === undefined) throw new Error(`packaged artifact did not register: ${label}`);
  return exported;
}

const legacySnapshot = {
  revision: 'revision-legacy', activeRef: 'legacy', writable: true,
  accounts: [{ ref: 'legacy', label: 'Existing login', maskedAccountId: null, status: 'ready' }],
};

/** Mount one packaged card artifact with real selector hooks and a jsdom seat. */
async function seat(bytesPath) {
  const module = loadPackaged(bytesPath);
  const seatCtx = createSeat();
  await module.apply(seatCtx.ctx, { firstSnapshotTimeoutMs: 10_000 });
  assert.equal(seatCtx.registration?.name, 'settings.models.footer');
  assert.equal(seatCtx.registration.id, 'nbstarry-codex-accounts');
  const face = seatCtx.registration.inject();
  const dictionaries = seatCtx.dictionaries[seatCtx.registration.locale];
  const t = (key, values) => {
    const message = dictionaries?.en?.[key];
    if (typeof message !== 'string') throw new Error(`missing locale key ${key}`);
    return message.replace(/\{(\w+)\}/g, (_, name) => values?.[name] ?? '');
  };
  const container = document.createElement('div');
  document.body.append(container);
  const root = ReactDOMClient.createRoot(container);
  const props = { ...face, t,
    useAccounts: bindSnapshotSelector(face.hooks.accounts),
    useAvailability: bindSnapshotSelector(face.hooks.availability) };
  delete props.hooks;
  let lastError;
  const render = async () => {
    lastError = undefined;
    try {
      await act(async () => { root.render(React.createElement(seatCtx.component, props)); });
    } catch (error) {
      lastError = error;
    }
    return container;
  };
  return {
    seatCtx, container, render,
    get error() { return lastError; },
    text: () => container.textContent ?? '',
    buttons: () => [...container.querySelectorAll('button')],
    radios: () => [...container.querySelectorAll('input[type=radio]')],
    fieldsets: () => container.querySelectorAll('fieldset').length,
    dispose: async () => { await act(async () => { root.unmount(); }); seatCtx.dispose(); container.remove(); },
  };
}

const fixedLib = join(PLUGIN, 'lib/client.js');

test('official pre-fix TGZ bytes fail under the real selector hook', async () => {
  const hash = sha256(OLD_LIB);
  assert.equal(hash, OLD_TGZ_LIB_SHA256, 'old artifact is the official packaged TGZ payload');
  const old = await seat(OLD_LIB);
  old.seatCtx.publish(legacySnapshot, 'ready');
  await old.render();
  assert.ok(old.error instanceof Error, 'the official TGZ must fail with the real selector hook');
  assert.match(String(old.error.message), /selector is not a function|not a function|undefined/i,
    `unexpected old-artifact failure: ${old.error.message}`);
  note(`RED  old-tgz lib ${hash}: ${old.error.message}`);
  await old.dispose();
});

test('fixed lib renders the no-native-snapshot state as visible and unavailable', async () => {
  assert.equal(sha256(fixedLib), FIXED_LIB_SHA256, 'fixed artifact matches the frozen blob');
  const fixed = await seat(fixedLib);
  fixed.seatCtx.publish(null, 'unavailable');
  await fixed.render();
  assert.equal(fixed.error, undefined, `fixed lib rendered without a selector crash: ${fixed.error}`);
  assert.match(fixed.text(), /Codex accounts/);
  assert.match(fixed.text(), /Account management is unavailable/);
  assert.equal(fixed.fieldsets(), 0, 'no account form without a native snapshot');
  assert.equal(fixed.buttons().some(button => button.textContent === 'Add account'), false);
  assert.equal(fixed.radios().length, 0);
  note(`GREEN fixed lib ${FIXED_LIB_SHA256}: negative state ok`);
  await fixed.dispose();
});

test('fixed lib shows the add button and the saved legacy account selected', async () => {
  const fixed = await seat(fixedLib);
  fixed.seatCtx.publish(legacySnapshot, 'ready');
  await fixed.render();
  assert.equal(fixed.error, undefined, `fixed lib positive render failed: ${fixed.error}`);
  assert.equal(fixed.fieldsets(), 1, 'the account form is present once a native snapshot exists');
  assert.ok(fixed.buttons().some(button => button.textContent === 'Add account'), 'add button is shown');
  const radios = fixed.radios();
  assert.equal(radios.length, 1);
  assert.equal(radios[0].checked, true, 'the saved legacy account is the global account');
  assert.match(fixed.text(), /Existing login/);
  note(`GREEN fixed lib ${FIXED_LIB_SHA256}: positive state ok (add button, legacy selected)`);
  await fixed.dispose();
  if (OUT !== undefined) {
    mkdirSync(OUT, { recursive: true });
    writeFileSync(join(OUT, 'slot-renderer.evidence.log'), `${evidence.join('\n')}\n`);
  }
});
