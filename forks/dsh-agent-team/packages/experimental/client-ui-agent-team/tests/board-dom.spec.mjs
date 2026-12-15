// Real React DOM + built fork Client. Only shell slots, transport and primitive geometry/icons are test doubles.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { Script } from 'node:vm';

const runtime = process.env.DSH_TEAM_TEST_RUNTIME;
assert(runtime, 'Set DSH_TEAM_TEST_RUNTIME to the prepared checkout; do not install dependencies.');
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
// The test DOM may not implement a dialog's top-layer API.
const dialogPrototype = dom.window.HTMLDialogElement.prototype;
if (!dialogPrototype.showModal) dialogPrototype.showModal = function () { this.open = true; };
if (!dialogPrototype.close) dialogPrototype.close = function () { this.open = false; };
const React = uiRequire('react');
const ReactDOM = uiRequire('react-dom');
const { act, cleanup, fireEvent, render, waitFor, within } = uiRequire('@testing-library/react');
const h = React.createElement;
const code = new Script(await readFile(new URL('../../../../dist/client.js', import.meta.url), 'utf8'), { filename: 'fork-client.js' });
const packageName = '@local/dsh-agent-team-fork';
const headerSlot = 'conversation.session.header.actions';
const paneSlot = 'sidebar.right.pane.tab';
const titleSlot = 'sidebar.right.pane.tab.title';
const tabKind = 'team-board';
const sidebarKey = `${packageName}/board`;
const sessionId = 'shown-teammate';
const rootId = 'actual-lead';
const time = '2026-12-03T00:00:00.000Z';
const markup = '<button id="injected-button">Unsafe-looking text</button>';
const member = (id, name, role, status) => ({ id, name, role, status, diagnostics: [] });
const task = (id, subject, status) => ({ id, revision: 1, subject, description: '', status, ownerName: 'reviewer',
  blockedBy: [], writeScopes: [], ready: status === 'pending', writeScopeWarnings: [], archived: false });
const post = (seq, kind, author, text) => ({ seq, id: `post-${seq}`, time, author, kind, text, mentions: [], deliveries: [] });
const overview = { title: 'Planning', goal: 'Initial goal', revision: 7, updatedAt: time,
  groups: [{ id: 'qa', title: 'Quality group', status: 'in_progress', owners: ['reviewer'], summary: 'Coverage', updatedAt: time }],
  milestones: [{ seq: 1, time, author: 'lead', text: 'First checkpoint', groupId: 'qa' }] };
const activity = (overrides = {}) => ({ running: false, waitingApproval: false, pendingTool: null, lastActivityText: '', updatedAt: time, ...overrides });
const empty = { teamId: null, leadSessionId: null, isTeam: false, writable: false,
  overview: { title: '', goal: '', revision: 0, updatedAt: null, groups: [], milestones: [] }, posts: [], tasks: [], members: [], activity: {}, latestBoardSeq: 0 };
const sample = { teamId: rootId, leadSessionId: rootId, isTeam: true, writable: true, overview,
  members: [member(rootId, 'lead', 'lead', 'running'), member(sessionId, 'reviewer', 'teammate', 'running'), member('idle-id', 'idle', 'teammate', 'inactive')],
  tasks: [task('task-1', 'Native pending work', 'pending'), task('task-2', 'Native completed work', 'completed')],
  posts: [post(1, 'brief', 'lead', 'A brief'), post(2, 'update', 'reviewer', 'An update'), post(3, 'discussion', 'lead', 'A discussion'),
    post(4, 'decision', 'reviewer', 'A decision'), post(5, 'user', 'user', markup)], latestBoardSeq: 5,
  activity: { [rootId]: activity({ running: true }), [sessionId]: activity({ running: true, waitingApproval: true, pendingTool: 'example_tool' }), 'idle-id': activity() } };
const imageBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+VkvsAAAAASUVORK5CYII=';
const imageRef = (id, caption) => ({ id, caption, filename: 'fixture.png', mediaType: 'image/png', bytes: Buffer.from(imageBase64, 'base64').length });
const firstImage = imageRef('00000000-0000-4000-8000-000000000001', 'First screenshot');
const latestImage = imageRef('00000000-0000-4000-8000-000000000002', '<em>Latest screenshot</em>');
const visual = (image, seq) => ({ ...image, groupId: 'qa', seq, time, author: 'reviewer' });
const ok = value => ({ ok: true, value });
const plain = value => JSON.parse(JSON.stringify(value));

// The genuine portal handle yields raw snapshots and is disposed separately from the iterator.
function portal(onDispose) {
  const pending = [], queue = [];
  let closed = false, lastInFlight;
  return {
    [Symbol.asyncIterator]() { return this; },
    next() {
      if (queue.length) return Promise.resolve({ done: false, value: queue.shift() });
      if (closed) return Promise.resolve({ done: true });
      return new Promise(resolve => pending.push(resolve));
    },
    push(value) {
      if (closed) return;
      if (pending.length) pending.shift()({ done: false, value });
      else queue.push(value);
    },
    // Simulate a frame already dequeued by the transport when dispose races with reset.
    stageInFlight(value) { lastInFlight = value; },
    dispose() {
      if (closed) return;
      closed = true;
      queue.length = 0;
      const first = pending.shift();
      first?.(lastInFlight ? { done: false, value: lastInFlight } : { done: true });
      for (const resolve of pending.splice(0)) resolve({ done: true });
      onDispose();
    },
  };
}

function fixture(t, { start = sample, mountFailure = false, mountBarrier, legacyRemote = false, rejectPost = false, imageReply } = {}) {
  const registrations = [], disposers = [], calls = [], portals = [], tabs = [];
  const createdURLs = [], revokedURLs = [], observed = new Map();
  const objectURL = {
    createObjectURL(blob) {
      const url = 'blob:fixture-' + (createdURLs.length + 1);
      createdURLs.push({ url, type: blob.type, size: blob.size });
      return url;
    },
    revokeObjectURL(url) { revokedURLs.push(url); },
  };
  class ImageObserver {
    constructor(callback) { this.callback = callback; }
    observe(node) { observed.set(node, this); }
    disconnect() { for (const [node, observer] of observed) if (observer === this) observed.delete(node); }
  }
  const events = new EventEmitter();
  let dictionary, localeNamespace, plugin, host = start, conflict, remoteMounted = false;
  const namespaceScopes = new Set();
  const listListeners = new Set();
  let listed = { byId: {}, projectionsBySession: {} };
  const store = { getSnapshot: () => ({ openState: 'open', subagent: { address: { parentSessionId: 'wrong-binding-parent' } } }) };
  const retain = { getSnapshot: () => ({ retainedBy: { mainView: 1 } }) };
  const list = {
    getSnapshot: () => listed,
    subscribe: fn => { listListeners.add(fn); return () => { listListeners.delete(fn); }; },
  };
  const tKey = (key, args) => (dictionary[key] ?? key).replace(/\{(\w+)\}/g, (all, name) => args?.[name] ?? all);
  const transport = (method, args) => { calls.push({ method, args: plain(args) }); };
  const remote = {
    async $mount(contribution) {
      calls.push({ method: 'mount', args: { package: contribution.package } });
      await mountBarrier;
      if (mountFailure) throw Object.assign(new Error('Host does not support Team Board'), { code: 'team-board/unavailable' });
      remoteMounted = true;
      for (const activate of namespaceScopes) activate();
      return () => { remoteMounted = false; calls.push({ method: 'unmount' }); };
    },
    teamBoard: {
      watch(args) {
        transport('watch', args);
        const p = portal(() => transport('disposeWatch', args));
        portals.push({ sessionId: args.sessionId, portal: p });
        p.push(host);
        return p;
      },
      async snapshot(args) { transport('snapshot', args); return ok(host); },
      async readImage(args) {
        transport('readImage', args);
        if (imageReply) return imageReply(args);
        const { id, filename, mediaType, bytes } = imageRef(args.imageId, '');
        return ok({ id, filename, mediaType, bytes, dataBase64: imageBase64 });
      },
      async postUserMessage(args) {
        transport('postUserMessage', args);
        return rejectPost ? { ok: false, error: { code: 'team-board/forbidden', message: 'Posting denied by Host' } } : ok(host);
      },
      async interruptMember(args) { transport('interruptMember', args); return ok(host); },
      async updateOverview(args) {
        transport('updateOverview', args);
        if (conflict) {
          host = conflict;
          conflict = undefined;
          return { ok: false, error: { code: 'team-board/revision-conflict', message: 'Revision conflict: the overview changed' } };
        }
        host = { ...host, overview: { ...host.overview, title: args.title ?? host.overview.title,
          goal: args.goal ?? host.overview.goal, revision: host.overview.revision + 1 } };
        return ok(host);
      },
    },
    commands: { execute: async () => { throw new Error('Unexpected legacy management command'); } },
  };
  if (legacyRemote) delete remote.$mount;
  // Cordis Remote namespaces are readable only from an explicitly injected Context.
  const unscopedRemote = new Proxy(remote, {
    get(target, key) {
      if (key === 'teamBoard') throw new Error('cannot get property "remote.teamBoard" without inject');
      return Reflect.get(target, key);
    },
  });
  const scopedRemote = new Proxy(remote, {
    get(target, key) {
      if (key === 'teamBoard') assert.ok(remoteMounted, 'namespace is not provided before $mount');
      return Reflect.get(target, key);
    },
  });
  const icon = () => h('svg', { 'aria-hidden': true });
  const primitives = {
    Tooltip: ({ children }) => children, Tag: ({ children }) => h('span', null, children), StateDot: icon,
    useAnchoredPosition: () => ({ left: 10, top: 30 }), useDismissOnOutsidePointer: () => {},
  };
  const modules = { react: React, 'react-dom': ReactDOM, 'react/jsx-runtime': uiRequire('react/jsx-runtime'),
    zod: hostRequire('zod'), '@deepseek-ai/dsh-client-ui-primitives': new Proxy(primitives, {
      get: (obj, key) => typeof key === 'string' && key.startsWith('Icon') ? icon : obj[key],
    }) };
  code.runInNewContext({ document, window: { __ModuleLoader__: { load(def) {
    assert.equal(def.id, packageName);
    plugin = def.factory(name => { assert.ok(Object.hasOwn(modules, name), `unexpected browser module: ${name}`); return modules[name]; });
  } } }, setTimeout, clearTimeout, AbortController, AbortSignal, queueMicrotask,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window), localStorage: window.localStorage,
    Blob, URL: objectURL, atob, DOMException, IntersectionObserver: ImageObserver });
  const register = (options, component) => { registrations.push({ options, component }); return () => {}; };
  const ctx = {
    locale: { register(ns, locales) { localeNamespace = ns; dictionary = locales.en; return () => {}; }, bind: () => tKey },
    logger: { warn() {} },
    effect(fn) { const dispose = fn(); disposers.push(dispose); return dispose; },
    on(name, fn) { events.on(name, fn); return ctx.effect(() => () => events.off(name, fn)); },
    inject(keys, fn) {
      if (!keys.includes('remote.teamBoard')) {
        if (keys.every(key => ctx[key])) fn(ctx);
        return () => {};
      }
      let active = false;
      const activate = () => {
        if (remoteMounted && keys.every(key => key === 'remote.teamBoard' || ctx[key])) {
          namespaceScopes.delete(activate);
          active = true;
          calls.push({ method: 'injectNamespace' });
          fn({ ...ctx, remote: scopedRemote });
        }
      };
      namespaceScopes.add(activate);
      activate();
      return { dispose() {
        namespaceScopes.delete(activate);
        if (active) calls.push({ method: 'disposeNamespace' });
        active = false;
      } };
    },
    sessions: { binding: () => ({ session: store }), retainInfo: () => retain, list },
    uiWorkspace: { openSession: args => transport('openSession', args) },
    sidebarRight: { openTabIn: (...args) => transport('openTabIn', args) },
    sidebarRightTabs: { register(info) { tabs.push(info); return () => {}; } },
    remote: unscopedRemote,
    slots: { entriesOfSlot: () => [], inject: (_name, fn) => fn(), register },
  };
  plugin.apply(ctx);
  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    cleanup();
    for (const fn of disposers.reverse()) await fn?.();
    for (const stream of portals) stream.portal.dispose();
  };
  t.after(dispose);
  const entry = (name, key) => {
    const match = registrations.filter(r => r.options.name === name && (key === undefined || r.options.key === key || r.options.id === key));
    assert.equal(match.length, 1, `one ${name} registration for ${key}`);
    return match[0];
  };
  const draw = (name, key, id = sessionId, visible = true) => {
    const { component, options } = entry(name, key);
    return h(component, { sessionId: id, ...options.inject?.(id), t: tKey,
      useTabInfo: () => ({ tab: { visible } }), useAccess: () => true, useSession: select => select(store.getSnapshot()),
      useSessions: select => select(listed), useSessionStatus: select => select(new Map()) });
  };
  return { calls, portals, tabs, entry, draw, dispose, events, createdURLs, revokedURLs,
    registrations, plugin, localeNamespace,
    setHost: value => { host = value; },
    async updateList(next) {
      await act(async () => { listed = next; for (const fn of listListeners) fn(); });
    },
    async reveal(button) {
      await act(async () => {
        const pair = [...observed].find(([node]) => button.contains(node));
        assert.ok(pair, 'lazy image observed before loading');
        pair[1].callback([{ isIntersecting: true }]);
      });
    },
    pane: () => render(draw(paneSlot, sidebarKey)),
    conflictWith: value => { conflict = value; },
    async emit(value) {
      await act(async () => { host = value; for (const stream of portals) stream.portal.push(value); });
    },
  };
}

const button = (view, name) => view.getByRole('button', { name });
const change = (field, value) => fireEvent.change(field, { target: { value } });
const selectText = (view, name, label) => {
  const select = view.getByRole('combobox', { name });
  change(select, within(select).getByRole('option', { name: label }).value);
};
const seen = (f, method) => f.calls.filter(call => call.method === method);
const loaded = view => view.findByText('Initial goal');

test('native keyed sidebar entry opens from the conversation action without clashing with built-in agent-team', async t => {
  const f = fixture(t);
  assert.deepEqual([...f.plugin.inject], ['sessions', 'uiWorkspace', 'slots', 'locale', 'remote']);
  assert.equal(f.localeNamespace, 'local.teamBoard');
  assert.deepEqual(f.registrations.filter(r => r.options.name === headerSlot).map(r => r.options.id), ['agent-team-board']);
  assert.equal(f.entry(headerSlot, 'agent-team-board').options.order, -18);
  assert.equal(f.entry(headerSlot, 'agent-team-board').options.locale, 'local.teamBoard');
  assert.equal(f.entry(paneSlot, sidebarKey).options.key, sidebarKey);
  assert.equal(f.entry(titleSlot, sidebarKey).options.key, sidebarKey);
  const header = render(f.draw(headerSlot, 'agent-team-board'));
  const title = render(f.draw(titleSlot, sidebarKey));
  assert.match(title.container.textContent, /Team Board/i);
  assert.deepEqual(f.tabs.map(tab => [tab.id, tab.kind, tab.multiple]), [[sidebarKey, tabKind, false]]);
  await act(async () => { fireEvent.click(button(header, /Team Board/)); });
  assert.deepEqual(seen(f, 'openTabIn'), [{ method: 'openTabIn', args: [sessionId, tabKind] }]);
});

test('visual progress loads the newest image first; viewer arrows, Escape and backdrop restore focus', async t => {
  const f = fixture(t, { start: { ...sample, overview: { ...overview, snapshots: [visual(firstImage, 1), visual(latestImage, 2)] } } });
  const view = f.pane();
  const progress = within(await view.findByRole('region', { name: 'Visual progress' }));
  const latest = { name: latestImage.caption };
  assert.ok(await progress.findByRole('img', latest));
  assert.ok(progress.getByText('Quality group'));
  assert.ok(progress.getByText('@reviewer'));
  assert.ok(progress.getByText('1 of 2'));
  assert.equal(progress.queryByText('Latest screenshot'), null);
  assert.deepEqual(seen(f, 'readImage').map(call => call.args), [{ sessionId, imageId: latestImage.id }]);
  assert.deepEqual(f.createdURLs, [{ url: 'blob:fixture-1', type: 'image/png', size: latestImage.bytes }]);
  const first = button(progress, 'Show image: First screenshot');
  fireEvent.click(first);
  assert.equal(first.getAttribute('aria-pressed'), 'true');
  await progress.findByRole('img', { name: 'First screenshot' });
  assert.ok(progress.getByText('2 of 2'));
  const main = button(progress, 'Open image: First screenshot');
  main.focus();
  fireEvent.click(main);
  const dialog = view.getByRole('dialog', { name: 'Image viewer' });
  const inside = within(dialog);
  assert.equal(document.activeElement, button(inside, 'Close image viewer'));
  assert.equal(button(inside, 'Next image').disabled, true);
  fireEvent.keyDown(dialog, { key: 'ArrowLeft' });
  assert.ok(await inside.findByRole('img', latest));
  assert.equal(button(inside, 'Previous image').disabled, true);
  fireEvent.click(button(inside, 'Next image'));
  await inside.findByRole('img', { name: 'First screenshot' });
  // jsdom does not implement the browser default Escape→cancel dispatch.
  fireEvent(dialog, new Event('cancel', { cancelable: true }));
  assert.equal(view.queryByRole('dialog'), null);
  assert.equal(document.activeElement, main);
  fireEvent.click(main);
  fireEvent.click(view.getByRole('dialog', { name: 'Image viewer' }));
  assert.equal(view.queryByRole('dialog'), null);
  assert.equal(document.activeElement, main);
  assert.equal(seen(f, 'readImage').length, 2);
  view.unmount();
  assert.deepEqual([...f.revokedURLs].sort(), f.createdURLs.map(item => item.url).sort());
});

test('post thumbnails load lazily and share the pending image request with the viewer', async t => {
  let reply;
  const f = fixture(t, {
    start: { ...sample, posts: [{ ...post(1, 'update', 'reviewer', 'Screenshots attached'), images: [firstImage] }], latestBoardSeq: 1 },
    imageReply: () => new Promise(resolve => { reply = resolve; }),
  });
  const view = f.pane();
  assert.ok(await view.findByText('No visual updates yet.'));
  assert.deepEqual(seen(f, 'readImage'), []);
  fireEvent.click(button(view, /^Board\b/));
  assert.ok(view.getByText('Screenshots attached'));
  const attachments = within(view.getByRole('group', { name: 'Post images' }));
  const open = button(attachments, 'Open image: First screenshot');
  assert.deepEqual(seen(f, 'readImage'), []);
  await f.reveal(open);
  open.focus();
  fireEvent.click(open);
  const dialog = within(view.getByRole('dialog', { name: 'Image viewer' }));
  assert.equal(seen(f, 'readImage').length, 1);
  const { id, filename, mediaType, bytes } = firstImage;
  await act(async () => { reply(ok({ id, filename, mediaType, bytes, dataBase64: imageBase64 })); });
  assert.equal((await dialog.findByRole('img')).getAttribute('src'), 'blob:fixture-1');
  assert.ok(dialog.getByText('@reviewer'));
  fireEvent.click(button(dialog, 'Close image viewer'));
  assert.equal(document.activeElement, open);
  assert.equal((await attachments.findByRole('img')).getAttribute('src'), 'blob:fixture-1');
  view.unmount();
  assert.deepEqual(f.revokedURLs, ['blob:fixture-1']);
});

test('late image replies do not recreate URLs after leaving the session', async t => {
  let reply;
  const f = fixture(t, {
    start: { ...sample, overview: { ...overview, snapshots: [visual(firstImage, 1)] } },
    imageReply: () => new Promise(resolve => { reply = resolve; }),
  });
  const view = f.pane();
  await waitFor(() => assert.equal(seen(f, 'readImage').length, 1));
  view.unmount();
  const { id, filename, mediaType, bytes } = firstImage;
  await act(async () => { reply(ok({ id, filename, mediaType, bytes, dataBase64: imageBase64 })); });
  assert.deepEqual(f.createdURLs, []);
  assert.deepEqual(f.revokedURLs, []);
});

test('image cache retains 64 URLs and revokes the least recently used entry', async t => {
  const refs = Array.from({ length: 65 }, (_, i) => imageRef('cache-' + i, 'Screenshot ' + i));
  const posts = refs.map((image, i) => ({ ...post(i + 1, 'update', 'reviewer', 'Attachment ' + i), images: [image] }));
  const f = fixture(t, { start: { ...sample, posts, latestBoardSeq: posts.length } });
  const view = f.pane();
  await loaded(view);
  fireEvent.click(button(view, /^Board\b/));
  const triggers = view.getAllByRole('button', { name: /^Open image: Screenshot / });
  assert.equal(triggers.length, 65);
  for (const trigger of triggers.slice(0, 64)) await f.reveal(trigger);
  fireEvent.click(triggers[0]);
  const dialog = within(view.getByRole('dialog', { name: 'Image viewer' }));
  await dialog.findByRole('img');
  fireEvent.click(button(dialog, 'Close image viewer'));
  assert.equal(seen(f, 'readImage').length, 64);
  assert.deepEqual(f.revokedURLs, []);
  await f.reveal(triggers[64]);
  assert.deepEqual(f.revokedURLs, ['blob:fixture-2']);
  view.unmount();
  assert.equal(f.revokedURLs.length, 65);
  assert.equal(new Set(f.revokedURLs).size, 65);
});

test('Overview conflict refreshes the published revision, preserves draft, and only retries explicitly', async t => {
  const f = fixture(t);
  const view = f.pane();
  await loaded(view);
  fireEvent.click(button(view, 'Edit overview'));
  change(view.getByRole('textbox', { name: 'Team title' }), 'My title');
  change(view.getByRole('textbox', { name: 'Goal' }), 'My draft');
  f.conflictWith({ ...sample, overview: { ...overview, title: 'Published title', goal: 'Published goal', revision: 8 } });
  const readsBefore = seen(f, 'snapshot').length;
  fireEvent.click(button(view, 'Save overview'));
  await waitFor(() => assert.ok(seen(f, 'snapshot').length > readsBefore));
  assert.match((await view.findByRole('alert')).textContent, /conflict|changed/i);
  assert.ok(await view.findByText(/Published goal/));
  assert.equal(view.getByRole('textbox', { name: 'Goal' }).value, 'My draft');
  assert.equal(view.getByRole('textbox', { name: 'Team title' }).value, 'My title');
  assert.deepEqual(seen(f, 'updateOverview').map(call => call.args), [{ sessionId, title: 'My title', goal: 'My draft', expectedRevision: 7 }]);
  fireEvent.click(button(view, 'Use latest revision'));
  fireEvent.click(button(view, 'Save overview'));
  await waitFor(() => assert.equal(seen(f, 'updateOverview').length, 2));
  assert.deepEqual(seen(f, 'updateOverview')[1].args, { sessionId, title: 'My title', goal: 'My draft', expectedRevision: 8 });
  assert.ok(await view.findByText('My draft'));
});

test('Overview shows progress, filters native tasks, and routes member actions using the snapshot Lead', async t => {
  const f = fixture(t);
  const view = f.pane();
  await loaded(view);
  assert.ok(view.getByRole('heading', { name: 'Quality group' }));
  assert.ok(view.getByRole('progressbar', { name: '1 of 2 tasks completed' }));
  assert.ok(view.getByText('Coverage'));
  assert.ok(view.getByText('First checkpoint'));
  assert.ok(view.getByText('Native pending work'));
  assert.ok(view.getByText('Native completed work'));
  selectText(view, 'Task status', 'Pending');
  assert.ok(view.getByText('Native pending work'));
  assert.equal(view.queryByText('Native completed work'), null);
  selectText(view, 'Task status', 'Completed');
  assert.equal(view.queryByText('Native pending work'), null);
  assert.ok(view.getByText('Native completed work'));
  const card = name => within(view.getByRole('article', { name }));
  const reviewer = card(/reviewer/i), lead = card(/lead/i), idle = card(/idle/i);
  assert.ok(reviewer.getByText(/Waiting for approval/i));
  assert.equal(reviewer.queryByText(/^Running$/i), null);
  assert.ok(reviewer.getByText(/example_tool/));
  fireEvent.click(button(reviewer, 'Open member conversation'));
  fireEvent.click(button(lead, 'Open member conversation'));
  assert.deepEqual(seen(f, 'openSession').map(call => call.args), [
    { parentSessionId: rootId, childSessionId: sessionId, mode: 'continuable' }, rootId,
  ]);
  assert.equal(lead.queryByRole('button', { name: 'Interrupt' }), null);
  assert.equal(idle.queryByRole('button', { name: 'Interrupt' }), null);
  fireEvent.click(button(reviewer, 'Interrupt'));
  const confirm = view.queryByRole('button', { name: /confirm interrupt/i });
  if (confirm) fireEvent.click(confirm);
  await waitFor(() => assert.deepEqual(seen(f, 'interruptMember').map(call => call.args), [{ sessionId, target: 'reviewer' }]));
  fireEvent.click(button(reviewer, 'Mention on Board'));
  assert.equal(button(view, 'Board').getAttribute('aria-pressed'), 'true');
  assert.match(view.getByRole('textbox', { name: 'Message' }).value, /@reviewer\b/);
});

test('Board intersects type and author filters, renders literal text and sends an announcement once', async t => {
  const f = fixture(t);
  const view = f.pane();
  await loaded(view);
  fireEvent.click(button(view, /^Board\b/));
  const types = view.getByRole('combobox', { name: 'Post type' });
  assert.deepEqual([...types.options].map(option => option.value).slice(1).sort(), ['brief', 'decision', 'discussion', 'update', 'user']);
  for (const item of sample.posts) {
    change(types, item.kind);
    assert.ok(view.getByText(item.text));
    for (const other of sample.posts.filter(other => other !== item)) assert.equal(view.queryByText(other.text), null);
  }
  assert.equal(document.getElementById('injected-button'), null);
  change(types, 'decision');
  const author = view.getByRole('combobox', { name: 'Author' });
  change(author, 'lead');
  assert.equal(view.queryByText('A decision'), null);
  change(author, 'reviewer');
  assert.ok(view.getByText('A decision'));
  const message = view.getByRole('textbox', { name: 'Message' });
  assert.equal(button(view, 'Send').disabled, true);
  fireEvent.click(button(view, '@all'));
  fireEvent.click(button(view, '@lead'));
  fireEvent.click(button(view, '@reviewer'));
  assert.match(message.value, /@all.*@lead.*@reviewer/);
  change(message, 'Announcement for everyone');
  fireEvent.click(view.getByRole('checkbox', { name: 'Announcement only' }));
  fireEvent.click(button(view, 'Send'));
  await waitFor(() => assert.equal(message.value, ''));
  assert.deepEqual(seen(f, 'postUserMessage').map(call => call.args), [{ sessionId, message: 'Announcement for everyone', notify: false }]);
});

test('composer shortcut submits once and a Host rejection keeps the draft', async t => {
  const f = fixture(t, { rejectPost: true });
  const view = f.pane();
  await loaded(view);
  fireEvent.click(button(view, /^Board\b/));
  const message = view.getByRole('textbox', { name: 'Message' });
  change(message, '@reviewer Keep this draft');
  fireEvent.keyDown(message, { key: 'Enter' });
  fireEvent.keyDown(message, { key: 'Enter', metaKey: true, isComposing: true });
  assert.deepEqual(seen(f, 'postUserMessage'), []);
  fireEvent.keyDown(message, { key: 'Enter', ctrlKey: true });
  assert.match((await view.findByRole('alert')).textContent, /Posting denied by Host/);
  assert.equal(message.value, '@reviewer Keep this draft');
  assert.deepEqual(seen(f, 'postUserMessage').map(call => call.args), [{ sessionId, message: message.value, notify: true }]);
});

test('new posts increment the shared unread badge until the Board view is selected', async t => {
  const f = fixture(t, { start: { ...sample, latestBoardSeq: 0, posts: [] } });
  const header = render(f.draw(headerSlot, 'agent-team-board'));
  const view = f.pane();
  await loaded(view);
  const shortcut = () => button(within(header.container), /Team Board/).getAttribute('aria-label');
  await f.emit({ ...sample, latestBoardSeq: 2, posts: sample.posts.slice(0, 2) });
  assert.match(shortcut(), /\b2 unread posts\b/i);
  fireEvent.click(button(view, /^Board\b/));
  assert.doesNotMatch(shortcut(), /unread/i);
  await f.emit({ ...sample, latestBoardSeq: 3, posts: sample.posts.slice(0, 3) });
  assert.doesNotMatch(shortcut(), /unread/i);
  view.rerender(f.draw(paneSlot, sidebarKey, sessionId, false));
  await f.emit({ ...sample, latestBoardSeq: 4, posts: sample.posts.slice(0, 4) });
  assert.match(shortcut(), /\b1 unread posts?\b/i);
  view.rerender(f.draw(paneSlot, sidebarKey, sessionId, true));
  assert.doesNotMatch(shortcut(), /unread/i);
});

test('the non-Team empty view opens the board on the same stream without refreshing', async t => {
  const f = fixture(t, { start: empty });
  const view = f.pane();
  assert.ok(await view.findByText('This session is not part of a Team.'));
  assert.ok(view.getByText('Enable Agent Teamwork in this session (or join a Team) and the board will appear here automatically.'));
  assert.equal(view.queryByRole('textbox', { name: 'Message' }), null);
  assert.equal(view.queryByRole('button', { name: 'Edit overview' }), null);
  assert.deepEqual(f.calls.map(call => call.method), ['mount', 'injectNamespace', 'watch']);
  await f.emit(sample);
  assert.ok(await loaded(view));
  assert.equal(view.queryByText('This session is not part of a Team.'), null);
  assert.deepEqual(f.calls.map(call => call.method), ['mount', 'injectNamespace', 'watch']);
  view.unmount();
  assert.deepEqual(seen(f, 'disposeWatch').map(call => call.args), [{ sessionId }]);
});

test('Refresh reconnects a dropped stream even while the session is not a Team', async t => {
  const f = fixture(t, { start: empty });
  const view = f.pane();
  assert.ok(await view.findByText('This session is not part of a Team.'));
  await act(async () => { f.portals[0].portal.dispose(); });
  assert.match((await view.findByRole('alert')).textContent, /live stream ended/i);
  fireEvent.click(button(view, 'Refresh'));
  await waitFor(() => assert.equal(seen(f, 'watch').length, 2));
  assert.deepEqual(seen(f, 'snapshot').map(call => call.args), [{ sessionId }]);
  assert.ok(await view.findByText('This session is not part of a Team.'));
  assert.equal(view.queryByRole('alert'), null);
  await f.emit(sample);
  assert.ok(await loaded(view));
  assert.equal(seen(f, 'watch').length, 2);
});

test('read-only Teams can read but never edit, post, or interrupt', async t => {
  const f = fixture(t, { start: { ...sample, writable: false } });
  const view = f.pane();
  assert.ok(await loaded(view));
  assert.ok(view.getByText(/Read-only.*cannot make changes/i));
  assert.notEqual(view.queryByRole('button', { name: 'Edit overview' })?.disabled, false);
  assert.notEqual(view.queryByRole('button', { name: 'Interrupt' })?.disabled, false);
  fireEvent.click(button(view, /^Board\b/));
  assert.ok(view.getByText('A brief'));
  assert.notEqual(view.queryByRole('button', { name: 'Send' })?.disabled, false);
  for (const method of ['postUserMessage', 'updateOverview', 'interruptMember']) assert.deepEqual(seen(f, method), []);
});

test('shared consumers wait for mounting; connection reset and session switches dispose stale watches', async t => {
  let finishMount;
  const mountBarrier = new Promise(resolve => { finishMount = resolve; });
  const f = fixture(t, { mountBarrier });
  const header = render(f.draw(headerSlot, 'agent-team-board'));
  const view = f.pane();
  await act(setImmediate);
  assert.equal(seen(f, 'mount').length, 1);
  assert.equal(seen(f, 'injectNamespace').length, 0);
  assert.equal(seen(f, 'watch').length, 0);
  await act(async () => { finishMount(); });
  await loaded(view);
  assert.deepEqual(f.calls.map(call => call.method), ['mount', 'injectNamespace', 'watch']);
  assert.deepEqual(seen(f, 'watch').map(call => call.args), [{ sessionId }]);
  const old = { ...sample, overview: { ...overview, revision: 99, goal: 'Stale source generation' } };
  f.portals[0].portal.stageInFlight(old);
  await act(async () => { f.events.emit('connection/reset'); });
  await loaded(view);
  assert.equal(view.queryByText('Stale source generation'), null);
  await waitFor(() => assert.equal(seen(f, 'watch').length, 2));
  assert.deepEqual(seen(f, 'disposeWatch').map(call => call.args), [{ sessionId }]);
  const otherId = 'new-session';
  view.rerender(f.draw(paneSlot, sidebarKey, otherId));
  header.rerender(f.draw(headerSlot, 'agent-team-board', otherId));
  await waitFor(() => assert.equal(seen(f, 'watch').at(-1).args.sessionId, otherId));
  assert.equal(seen(f, 'watch').filter(call => call.args.sessionId === otherId).length, 1);
  assert.deepEqual(seen(f, 'disposeWatch').map(call => call.args), [{ sessionId }, { sessionId }]);
  view.unmount();
  header.unmount();
  assert.equal(seen(f, 'disposeWatch').at(-1).args.sessionId, otherId);
  await f.dispose();
  assert.deepEqual(f.calls.slice(-2).map(call => call.method), ['disposeNamespace', 'unmount']);
  assert.equal(seen(f, 'injectNamespace').length, 1);
  assert.equal(f.events.listenerCount('connection/reset'), 0);
});

for (const fixtureOptions of [{ mountFailure: true }, { legacyRemote: true }]) {
  const cause = fixtureOptions.mountFailure ? 'unsupported endpoint' : 'legacy remote';
  test(`${cause} leaves a visible unavailable state without making a watch or write`, async t => {
    const f = fixture(t, fixtureOptions);
    const view = f.pane();
    await waitFor(() => assert.match(view.container.textContent, /unavailable|unsupported/i));
    assert.deepEqual(f.calls.map(call => call.method), fixtureOptions.mountFailure ? ['mount'] : []);
  });
}

test('toggling Agent Teamwork in sessions.list immediately refreshes the Team Board', async t => {
  const f = fixture(t, { start: empty });
  const view = f.pane();
  assert.ok(await view.findByText('This session is not part of a Team.'));
  assert.equal(seen(f, 'snapshot').length, 0);
  f.setHost(sample);
  await f.updateList({
    byId: { [sessionId]: { running: false } },
    projectionsBySession: { [sessionId]: { values: { agentTeam: { enabled: true } } } },
  });
  assert.ok(await loaded(view));
  assert.deepEqual(seen(f, 'snapshot').map(call => call.args), [{ sessionId }]);
});

test('nested depth-2 teammate navigates via parentId and supports slash-path @mentions', async t => {
  const nestedId = 'checker-id';
  const nestedStart = {
    ...sample,
    members: [
      ...sample.members,
      { ...member(nestedId, 'developer/checker', 'teammate', 'running'), parentId: sessionId },
    ],
    tasks: [
      ...sample.tasks,
      { ...task('task-3', 'Nested check', 'in_progress'), writeScopes: ['', 'src/**'] },
    ],
    posts: [
      ...sample.posts,
      { ...post(6, 'update', 'developer/checker', 'Ping @developer/checker after @lead check'), mentions: ['developer/checker', 'lead'] },
    ],
    latestBoardSeq: 6,
    activity: { ...sample.activity, [nestedId]: activity({ running: true }) },
  };
  const f = fixture(t, { start: nestedStart });
  const view = f.pane();
  await loaded(view);
  const nestedCard = within(view.getByRole('article', { name: '@developer/checker' }));
  fireEvent.click(button(nestedCard, 'Open member conversation'));
  assert.deepEqual(seen(f, 'openSession').map(call => call.args), [
    { parentSessionId: sessionId, childSessionId: nestedId, mode: 'continuable' },
  ]);
  fireEvent.click(button(view, /^Board\b/));
  const marks = [...view.container.querySelectorAll('mark')].map(el => el.textContent);
  assert.ok(marks.includes('@developer/checker'), `expected highlighted @developer/checker, got ${JSON.stringify(marks)}`);
  assert.ok(marks.includes('@lead'));
  fireEvent.click(button(view, '@developer/checker'));
  const message = view.getByRole('textbox', { name: 'Message' });
  assert.equal(message.value, '@developer/checker ');
  assert.ok(view.getByText(/Expected to notify.*@developer\/checker/));
  fireEvent.click(button(view, 'Send'));
  await waitFor(() => assert.equal(message.value, ''));
  assert.deepEqual(seen(f, 'postUserMessage').map(call => call.args), [
    { sessionId, message: '@developer/checker ', notify: true },
  ]);
});
