import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const client = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
const globalConfig = { enabled: false, mode: 'direct', agentapiPath: '/bin/agentapi', defaultConversationId: '',
  events: { turnEnd: true, approvalRequest: false, questionRequest: false } };
const authorized = { sessionId: 'allowed', status: 'idle', push: { mode: 'inherit', conversationId: '' } };
const sidecar = { display_name: 'test', description: 'test', command: 'node', args: ['/test/sidecar.mjs'], env: { DSH_BRIDGE_ENDPOINT: '/test/endpoint.json' }, restart_policy: 'always' };
const status = { ok: true, enabled: false, tokenConfigured: true, tokenPrefix: 'DO_NOT_DISPLAY',
  authorizedSessions: [authorized], push: globalConfig, audit: [], mcpConfigSnippet: {}, sidecarConfigSnippet: sidecar,
  pushStatus: { queueLength: 1, paused: true, backoffUntil: null, lastSuccessAt: null, lastErrorCode: 'MISSING_ENV', lastError: 'AGY environment unavailable.',
    recent: [{ at: 1670000000000, sessionId: 'allowed', type: 'approvalRequest', status: 'retry', body: 'PRIVATE_MESSAGE' }] } };

// Exercise registered component callbacks in isolation, without a browser or a live bridge.
function fixture(lang = 'en', { hash = '', tab = new Map(), sessions, openSession } = {}) {
  const slots = {}, calls = [], copies = [], options = {}, opened = [], replacements = [], subscriptions = new Map();
  const location = { hash, pathname: '/workspace', search: '?keep=1' };
  const effects = [], unload = [], styles = new Set(), slotEvents = [];
  let starts = 0;
  let mod, eventDef, dictionaries, tick, state, index, effect, nextResponse;
  const h = (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(Infinity) });
  const react = { createElement: h, Fragment: Symbol(),
    useState(value) {
      const s = state, i = index++;
      if (!(i in s)) s[i] = value;
      return [s[i], (v) => { s[i] = typeof v === 'function' ? v(s[i]) : v; }];
    },
    useRef: (v) => react.useState({ current: v })[0], useEffect: (f, deps) => { effects.push({ f, deps }); effect = f; },
    useLayoutEffect() {}, useId: () => 'test-control',
    useCallback(fn, deps) {
      const i = index++, prev = state[i];
      if (deps && prev?.deps?.length === deps.length && deps.every((value, j) => Object.is(value, prev.deps[j]))) return prev.fn;
      state[i] = { fn, deps }; return fn;
    },
    useSyncExternalStore: (_subscribe, get) => get?.(),
  };
  const scope = {
    window: { __ModuleLoader__: { load(m) { mod = m; } }, innerWidth: 800, innerHeight: 600,
      location, history: { replaceState(_state, _title, url) {
        replacements.push(url); location.hash = new URL(url, 'http://127.0.0.1').hash;
      } },
      sessionStorage: { getItem: key => tab.get(key), setItem: (key, value) => tab.set(key, value), removeItem: key => tab.delete(key) },
      addEventListener: (event, fn) => subscriptions.set(event, fn), removeEventListener: event => subscriptions.delete(event),
    }, document: { visibilityState: 'visible', addEventListener() {}, removeEventListener() {},
      createElement(tag) { assert.equal(tag, 'style'); return { dataset: {}, remove() { styles.delete(this); } }; },
      head: { append: style => styles.add(style) },
    },
    URLSearchParams, AbortController,
    navigator: { clipboard: { writeText: async (s) => { copies.push(s); } } },
    fetch: async (path, opts) => {
      calls.push({ path: path.replace('/api/external-bridge', ''), body: opts.body ? JSON.parse(opts.body) : null });
      const data = await (typeof nextResponse === 'function' ? nextResponse(calls.at(-1)) : nextResponse ?? status);
      return { ok: data.ok, status: data.status ?? (data.ok ? 200 : 400), json: async () => data };
    },
    setInterval: (f, ms) => { assert.equal(ms, 5000); tick = f; return 1; }, clearInterval() {},
  };
  vm.runInNewContext(client, scope);
  assert.equal(mod.id, '@local/dsh-external-bridge');
  mod.factory((name) => {
    if (name === 'react') return react;
    if (name === 'react-dom') return { createPortal: (x) => x };
    assert.fail(`Unexpected import: ${name}`);
  }).apply({
    effect(f) { const dispose = f(); unload.push(dispose); return dispose; }, uiConversation: { events: { register(def) { eventDef = def; } } },
    uiWorkspace: { openSession: openSession ?? (id => opened.push(id)), startSession: () => { starts++; } },
    ...(sessions ? { sessions } : {}),
    slots: { inject: (_, f) => f(), register: (opts, component) => {
      slots[opts.name] = component; options[opts.name] = opts; slotEvents.push(['register', opts.name]);
      return () => { delete slots[opts.name]; delete options[opts.name]; slotEvents.push(['dispose', opts.name]); };
    } },
    locale: { register: (_, d) => { dictionaries = d; }, subscribe: () => () => {}, getSnapshot: () => lang, bind: () => (key) => {
      assert.ok(dictionaries[lang][key], `Missing ${lang} translation for ${key}`);
      return dictionaries[lang][key];
    } },
  });
  const render = (element, cells) => { index = 0; state = cells; effects.length = 0; return element.type(element.props); };
  const panelElement = slots['settings.section']();
  const panelCells = [];
  return { render, panel: () => render(panelElement, panelCells), mount: () => effect(), tick: () => tick(),
    respond: (v) => { nextResponse = v; }, calls, copies, dictionaries, eventDef, slots, options, opened, tab, location, replacements, slotEvents,
    mountAll() { return effects.map(({ f }) => f()); }, starts: () => starts, styles,
    instance(element) {
      const cells = [], committed = [];
      return {
        render() { return render(element, cells); },
        commit() {
          const view = render(element, cells);
          for (const [i, { f, deps }] of [...effects].entries()) {
            const prev = committed[i];
            if (deps && prev?.deps?.length === deps.length && deps.every((value, j) => Object.is(value, prev.deps[j]))) continue;
            prev?.cleanup?.();
            committed[i] = { deps, cleanup: f() };
          }
          return view;
        },
        unmount() { for (const item of committed.splice(0).reverse()) item.cleanup?.(); },
      };
    },
    unload() { for (const dispose of unload.reverse()) dispose?.(); },
    setHash(value) { scope.window.location.hash = value; subscriptions.get('hashchange')?.(); } };
}

function* tree(n) {
  if (n == null || n === false) return;
  yield n;
  for (const c of n.children ?? []) yield* tree(c);
}
const node = (root, test) => [...tree(root)].find((n) => n.props && test(n));
const field = (form, name) => node(form, (n) => n.props.name === name).props;
const formComponent = (root, id) => node(root, (n) => n.type.name === 'PushForm' && n.props.sessionId === id);
const words = (root) => [...tree(root)].filter((x) => typeof x === 'string').join('\n');
const settle = () => new Promise((resolve) => setImmediate(resolve));
const submit = (form) => form.props.onSubmit({ preventDefault() {} });

for (const lang of ['en', 'zh']) test(`focused bind picker groups by project and responds to hash changes (${lang})`, async () => {
  const f = fixture(lang, { hash: '#agy=AGY-42' });
  const row = (sessionId, project, extra) => ({ ...authorized, sessionId, title: sessionId, project, ...extra });
  const rows = [row('z-first', 'Zulu'), row('no-project', null), row('b-first', 'Beta'),
    row('a-first', 'Alpha'), row('z-second', ' zULu '), row('archived', 'Beta', { archived: true }),
    row('archived-bound', 'Zulu', { archived: true, boundTo: { conversationId: 'AGY-42' } }),
    row('already-bound', 'Zulu', { boundTo: { conversationId: 'AGY-42' } })];
  const agyConversations = [{ id: 'AGY-42', projectName: '  zULU ' }, { id: 'AGY-43', projectName: 'beta' }];
  f.respond({ ...status, authorizedSessions: rows, agyConversations });
  const sidebar = f.instance(f.slots['sidebar.workspaces']({ wide: true }));
  sidebar.commit(); await settle();
  const select = () => node(node(sidebar.commit(), n => n.type === 'form'), n => n.type === 'select');
  const groups = () => select().children.filter(n => n.type === 'optgroup');
  const values = group => group.children.filter(n => n.type === 'option').map(n => n.props.value);
  const other = lang === 'en' ? 'Other projects' : '其他项目';
  assert.equal(f.dictionaries[lang].focusOtherProject, other);
  assert.deepEqual(Object.keys(f.dictionaries.en).sort(), Object.keys(f.dictionaries.zh).sort());
  assert.deepEqual(groups().map(n => n.props.label), ['Zulu', 'Alpha', 'Beta', other]);
  assert.doesNotMatch(words(sidebar.render()), /archived-bound/);
  assert.deepEqual(groups().map(values), [['z-first', 'z-second'], ['a-first'], ['b-first'], ['no-project']]);
  assert.equal(select().children.find(n => n.type === 'option').props.value, '');
  const reads = f.calls.length;
  f.setHash('#agy=AGY-43');
  assert.deepEqual(groups().map(n => n.props.label), ['Beta', 'Alpha', 'Zulu', other]);
  assert.deepEqual(groups().map(values), [['b-first'], ['a-first'], ['z-first', 'z-second', 'already-bound'], ['no-project']]);
  assert.equal(f.calls.length, reads);
  sidebar.unmount();
});

test('focused bind picker remains flat when an older Host omits projects', async () => {
  const f = fixture('en', { hash: '#agy=AGY-42' });
  f.respond({ ...status, authorizedSessions: [authorized, { ...authorized, sessionId: 'second' }] });
  const sidebar = f.instance(f.slots['sidebar.workspaces']({ wide: true }));
  sidebar.commit(); await settle();
  const select = node(node(sidebar.commit(), n => n.type === 'form'), n => n.type === 'select');
  assert.deepEqual(select.children.map(n => [n.type, n.props.value]), [['option', ''], ['option', 'allowed'], ['option', 'second']]);
  sidebar.unmount();
});

test('AGY focus is tab-local, rejects invalid or duplicate hash parameters, and opens only the authorized match', async () => {
  const key = 'dsh.external-bridge.agyFocus';
  const tab = new Map();
  assert.equal(fixture('en', { tab }).slots['sidebar.workspaces'], undefined);
  const f = fixture('en', { hash: '#agy=AGY-42', tab });
  assert.equal(tab.get(key), 'AGY-42');
  assert.equal(f.options['sidebar.workspaces'].priority, -1);
  f.respond({ ...status, authorizedSessions: [{ ...authorized, boundTo: { conversationId: 'AGY-42' } }], agyConversations: [{ id: 'AGY-42' }] });
  const component = f.slots['sidebar.workspaces']({ wide: true, useRemoteAccess: () => true });
  const cells = [];
  f.render(component, cells); f.mountAll(); await settle();
  const rendered = f.render(component, cells);
  const openEffectCleanup = f.mountAll();
  assert.deepEqual(f.opened, ['allowed']);
  assert.ok(words(rendered).includes(f.dictionaries.en.focusOpen));
  assert.equal(fixture('en', { tab }).options['sidebar.workspaces'].priority, -1);
  assert.equal(fixture().slots['sidebar.workspaces'], undefined);
  assert.ok(f.calls.every(call => !call.body), 'entering focus must not authorize or bind');
  for (const dispose of openEffectCleanup) dispose?.();
  for (const hash of ['#agy=invalid%20space', '#agy=A&agy=B', `#agy=${'x'.repeat(129)}`]) {
    f.setHash(hash);
    assert.equal(tab.get(key), undefined);
    assert.equal(f.slots['sidebar.workspaces'], undefined);
  }
});

const button = (root, label) => node(root, n => n.type === 'button' && (words(n) === label || n.props['aria-label'] === label));
const pick = (root, label) => node(root, n => n.type === 'select' && n.props['aria-label'] === label)
  ?? node(root, n => n.type === 'label' && n.children.includes(label))?.children.find(n => n?.type === 'select');
const change = (control, value) => control.props.onChange({ target: { value } });
const writes = f => f.calls.filter(call => call.body);

async function openHeader(f, sessionId) {
  const element = f.slots['conversation.session.header.actions']({ sessionId });
  const cells = [];
  const render = () => f.render(element, cells);
  const initial = render(); f.mountAll(); await settle();
  const trigger = node(initial, n => n.type === 'button' && n.props['aria-haspopup'] === 'dialog');
  trigger.props.ref.current = { getBoundingClientRect: () => ({ bottom: 20, right: 400 }) };
  trigger.props.onClick();
  render(); f.mountAll(); await settle();
  return render;
}

test('focused rows track mounted headers without touching the focus or status lifecycle', async () => {
  const f = fixture('en', { hash: '#agy=AGY-42' });
  const d = f.dictionaries.en;
  const boundTo = { conversationId: 'AGY-42', title: 'Shared conversation' };
  const rows = [{ ...authorized, sessionId: 'session-a', title: 'Alpha work', boundTo },
    { ...authorized, sessionId: 'session-b', title: 'Beta work', boundTo },
    { ...authorized, sessionId: 'session-other', title: 'Other work' },
    { ...authorized, sessionId: 'session-untitled' }];
  f.respond(({ path }) => path === '/status' ? { ...status, authorizedSessions: rows } : { ok: true, enabled: true, eligible: true,
    authorized: rows.some(row => path.endsWith('=' + row.sessionId)), boundTo: rows.find(row => path.endsWith('=' + row.sessionId))?.boundTo });
  const sidebar = f.instance(f.slots['sidebar.workspaces']({ wide: true }));
  const session = id => f.instance(f.slots['conversation.session.header.actions']({ sessionId: id }));
  const current = (view = sidebar.commit()) => [...tree(view)].filter(n => n?.type === 'li' && n.props['aria-current'] === 'true');
  const lifecycle = f.slotEvents.slice();
  sidebar.commit(); await settle();
  assert.equal(current().length, 0);
  const a = session('session-a'); a.commit();
  const [active] = current();
  assert.ok(active);
  assert.equal(active.props['data-active'], 'true');
  assert.ok(words(active).includes(d.focusCurrent));
  assert.equal(button(active, d.focusCurrentSession).props.disabled, true);
  assert.ok(!button(active, d.focusUnbind).props.disabled);
  const otherRow = node(sidebar.render(), n => n.type === 'li' && words(n).includes('Beta work'));
  assert.notEqual(otherRow.props['data-active'], 'true');
  assert.notEqual(otherRow.props['aria-current'], 'true');
  assert.ok(!button(otherRow, d.focusOpen).props.disabled);
  button(otherRow, d.focusOpen).props.onClick();
  assert.deepEqual(f.opened, ['session-b']);

  const b = session('session-b'); b.commit();
  assert.deepEqual(current().map(row => row.props.key), ['session-b']);
  a.unmount();
  assert.deepEqual(current().map(row => row.props.key), ['session-b']);
  b.unmount();
  assert.equal(current().length, 0);

  const viewing = () => node(sidebar.commit(), n => n.type === 'p' && words(n).startsWith(d.focusViewingOther));
  for (const [id, allowed, title] of [['session-other', true, 'Other work'], ['session-untitled', true], ['session-private-123', false]]) {
    const header = session(id); header.commit(); await settle();
    const tip = viewing();
    assert.ok(tip);
    assert.equal(words(tip).replace(/\n/g, ''), `${d.focusViewingOther}: ${allowed ? title ?? id : d.focusUnauthorizedSession}`);
    assert.equal(tip.props.title, title ? `${title} · ${id}` : id);
    assert.equal(current().length, 0);
    header.unmount();
    assert.equal(viewing(), undefined);
  }
  assert.deepEqual(f.slotEvents, lifecycle);
  assert.deepEqual(f.calls.filter(call => call.path === '/status'), [{ path: '/status', body: null }]);
  assert.deepEqual(f.opened, ['session-b'], 'only the explicit action opens a session');
  assert.equal(f.location.hash, '#agy=AGY-42');
  assert.deepEqual(f.replacements, []);
  assert.deepEqual(writes(f), []);
  sidebar.unmount();
});

test('native navigation keeps a pending rebind confirmation and does not auto-open the unique match again', async () => {
  const f = fixture('en', { hash: '#agy=AGY-42' });
  const d = f.dictionaries.en;
  const rows = [{ ...authorized, boundTo: { conversationId: 'AGY-42' } },
    { ...authorized, sessionId: 'elsewhere', boundTo: { conversationId: 'AGY-43', title: 'Earlier AGY' } }];
  const payload = { ...status, authorizedSessions: rows };
  f.respond(({ path }) => path === '/status' ? payload : { ok: true, enabled: true, eligible: true, authorized: false });
  const sidebar = f.instance(f.slots['sidebar.workspaces']({ wide: true }));
  sidebar.commit(); await settle(); sidebar.commit();
  assert.deepEqual(f.opened, ['allowed']);
  const form = () => node(sidebar.commit(), n => n.type === 'form');
  change(node(form(), n => n.type === 'select'), 'elsewhere');
  submit(form());
  // The same confirmation must remain actionable; it would go stale if the focus revision changed.
  const confirmation = node(sidebar.commit(), n => typeof n.type === 'function' && n.props.confirm);
  const openElsewhere = f.instance(f.slots['conversation.session.header.actions']({ sessionId: 'unrelated-native' }));
  openElsewhere.commit(); await settle(); sidebar.commit();
  assert.deepEqual(f.opened, ['allowed']);
  assert.equal(f.calls.filter(call => call.path === '/status').length, 1);
  assert.ok(node(sidebar.render(), n => typeof n.type === 'function' && n.props.confirm));
  button(f.render(confirmation, []), d.focusForce).props.onClick(); await settle();
  assert.deepEqual(writes(f), [{ path: '/sessions/bind', body: { sessionId: 'elsewhere', conversationId: 'AGY-42', force: true } }]);
  openElsewhere.unmount(); sidebar.unmount();
});

test('session header keeps the AGY binding in its tooltip and dialog, not inline', async () => {
  const f = fixture();
  const d = f.dictionaries.en;
  const boundTo = { conversationId: 'AGY-tooltip-id', title: 'AGY tooltip title' };
  f.respond(({ path }) => ({ ...status, enabled: true, eligible: true, authorized: path.endsWith('=bound'),
    boundTo: path.endsWith('=bound') ? boundTo : null }));
  const bound = await openHeader(f, 'bound');
  const trigger = view => node(view, n => n.type === 'button' && n.props['aria-haspopup'] === 'dialog');
  const displayed = bound();
  assert.equal(trigger(displayed).props.title, `${d.triggerOn} · ${d.focusBound}: ${boundTo.title} · ${boundTo.conversationId}`);
  assert.ok(words(trigger(displayed)).includes(d.triggerOn));
  assert.doesNotMatch(words(trigger(displayed)), /AGY tooltip title|AGY-tooltip-id/);
  const dialog = node(displayed, n => n.props.role === 'dialog');
  const label = f.render(node(dialog, n => n.props.row?.conversationId === boundTo.conversationId), []);
  assert.equal(words(label), boundTo.title);
  assert.ok(label.props.title.includes(boundTo.conversationId));
  const unbound = await openHeader(f, 'unbound');
  assert.equal(trigger(unbound()).props.title, d.triggerOff);
  assert.deepEqual(Object.keys(f.dictionaries.en).sort(), Object.keys(f.dictionaries.zh).sort());
  for (const [key, en, zh] of [['focusCurrent', 'Current', '当前'], ['focusCurrentSession', 'Current session', '当前会话'],
    ['focusViewingOther', 'Viewing', '当前打开'], ['focusUnauthorizedSession', 'Unauthorized session', '未授权会话']]) {
    assert.equal(f.dictionaries.en[key], en);
    assert.equal(f.dictionaries.zh[key], zh);
  }
});

test('AGY focus locks, switches, shows all temporarily, and exits without losing other fragment fields', async () => {
  const f = fixture('en', { hash: '#other=keep&other=second' });
  f.respond({ ...status, authorizedSessions: [], agyConversations: [{ id: 'AGY-42' }, { id: 'AGY-43' }] });
  const footerCells = [];
  const footer = () => f.render(f.slots['sidebar.footer.action']({ wide: true }), footerCells);
  button(footer(), 'Lock to AGY conversation').props.onClick();
  const chooser = node(footer(), n => n.props.close && n.props.focus);
  const chooserCells = [];
  const dialog = () => f.render(chooser, chooserCells);
  change(node(dialog(), n => n.type === 'input'), 'AGY-42');
  submit(node(dialog(), n => n.type === 'form'));
  const params = () => new URLSearchParams(f.location.hash.slice(1));
  assert.deepEqual(params().getAll('other'), ['keep', 'second']);
  assert.deepEqual(params().getAll('agy'), ['AGY-42']);

  const mountFocus = async () => {
    const element = f.slots['sidebar.workspaces']({ wide: true, useRemoteAccess: () => true });
    const cells = [];
    const render = () => f.render(element, cells);
    render(); f.mountAll(); await settle(); return render;
  };
  const focused = await mountFocus();
  let view = focused();
  const switchLabel = 'Switch AGY conversation';
  const switcher = pick(view, switchLabel) ?? f.render(node(view, n => f.dictionaries.en[n.props.caption] === switchLabel), []).children[1];
  const registration = f.slots['sidebar.workspaces'];
  const focusKey = registration({ wide: true }).props.key;
  const beforeSwitch = f.calls.length;
  change(switcher, 'AGY-43');
  await settle();
  assert.deepEqual(params().getAll('agy'), ['AGY-43']);
  const switchedElement = f.slots['sidebar.workspaces']({ wide: true });
  assert.equal(switchedElement.props.key, focusKey, 'a positive-to-positive switch must preserve component identity');
  assert.equal(f.slots['sidebar.workspaces'], registration, 'switching must not re-register the native slot');
  assert.equal(f.calls.length, beforeSwitch, 'switching must not request or reload status');
  button(focused(), 'Show all sessions').props.onClick();
  assert.equal(f.slots['sidebar.workspaces'], undefined);
  assert.deepEqual(params().getAll('agy'), ['AGY-43']);
  button(footer(), 'Back to AGY focus').props.onClick();
  assert.ok(f.slots['sidebar.workspaces']);
  assert.deepEqual(params().getAll('agy'), ['AGY-43']);
  view = (await mountFocus())();
  button(view, 'Exit AGY lock').props.onClick();
  assert.equal(f.slots['sidebar.workspaces'], undefined);
  assert.deepEqual(params().getAll('agy'), []);
  assert.deepEqual(params().getAll('other'), ['keep', 'second']);
  assert.equal(f.replacements.length, 3);
  assert.ok(f.replacements.every(url => url.startsWith('/workspace?keep=1#')));
  assert.deepEqual(writes(f), []);
});

test('collapsed sidebar has just one accessible SVG action while focused or paused', () => {
  const f = fixture('en', { hash: '#agy=AGY-42' });
  const focused = f.slots['sidebar.workspaces']({ wide: false });
  assert.equal(f.render(focused, []), null);
  const element = f.slots['sidebar.footer.action']({ wide: false });
  const cells = [];
  function action(name) {
    const rendered = f.render(element, cells);
    const buttons = [...tree(rendered)].filter(n => n?.type === 'button');
    assert.equal(buttons.length, 1);
    assert.equal(buttons[0].props['aria-label'], name);
    assert.equal(buttons[0].props.title, name);
    const svg = node(buttons[0], n => n.type === 'svg');
    assert.equal(svg.props['aria-hidden'], true);
    assert.equal(svg.props.width, 18);
    assert.equal(svg.props.height, 18);
    assert.equal(buttons[0].props['data-locked'], '');
    assert.equal(words(buttons[0]), '', 'compact action uses only the decorative icon');
    const sheet = [...f.styles][0].textContent;
    const rule = sheet.match(/\.eb-focus-rail\{([^}]+)\}/)[1];
    for (const property of ['place-items:center', 'width:36px', 'height:36px', 'border-radius:var(--dsw-radius-md,12px)', 'border:0']) assert.ok(rule.includes(property));
    assert.ok(sheet.includes(':is(div,section):has(>.eb-focus-rail),:is(div,section):has(>*>.eb-focus-rail){flex-direction:column;align-items:center;gap:4px}'));
    assert.ok(!sheet.includes(':has(>.eb-focus-entry)'));
    return buttons[0];
  }
  action('Show all sessions').props.onClick();
  assert.equal(f.slots['sidebar.workspaces'], undefined);
  assert.equal(new URLSearchParams(f.location.hash.slice(1)).get('agy'), 'AGY-42');
  action('Back to AGY focus').props.onClick();
  assert.ok(f.slots['sidebar.workspaces']);
  assert.deepEqual(writes(f), []);
});

test('focused auto-open waits for sessions.list hydration without throwing unknown session', async () => {
  let listState = { phase: 'pending', ids: [], byId: {} };
  const sessions = { list: { subscribe: () => () => {}, getSnapshot: () => listState } };
  const f = fixture('en', { hash: '#agy=AGY-42', sessions });
  f.respond({ ...status, authorizedSessions: [{ ...authorized, boundTo: { conversationId: 'AGY-42' } }], agyConversations: [{ id: 'AGY-42' }] });
  const sidebar = f.instance(f.slots['sidebar.workspaces']({ wide: true }));
  sidebar.commit(); await settle();
  const pendingView = sidebar.commit();
  const pendingOpen = button(pendingView, f.dictionaries.en.focusOpen);
  assert.equal(pendingOpen.props.disabled, true);
  pendingOpen.props.onClick();
  assert.deepEqual(f.opened, []);
  assert.equal(node(pendingView, n => n.props.role === 'alert'), undefined);

  listState = { phase: 'ready', ids: [], byId: {} };
  const absentView = sidebar.commit();
  const absentOpen = button(absentView, f.dictionaries.en.focusOpen);
  assert.equal(absentOpen.props.disabled, true);
  absentOpen.props.onClick();
  assert.deepEqual(f.opened, []);
  assert.equal(node(absentView, n => n.props.role === 'alert'), undefined);

  listState = { phase: 'ready', ids: ['allowed'], byId: { allowed: { sessionId: 'allowed' } } };
  const readyView = sidebar.commit();
  assert.equal(button(readyView, f.dictionaries.en.focusOpen).props.disabled, false);
  assert.deepEqual(f.opened, ['allowed']);
  assert.equal(node(readyView, n => n.props.role === 'alert'), undefined);
  sidebar.commit();
  assert.deepEqual(f.opened, ['allowed']);
  sidebar.unmount();

  let listState2 = { phase: 'pending', ids: [], byId: {} };
  const sessions2 = { list: { subscribe: () => () => {}, getSnapshot: () => listState2 } };
  const f2 = fixture('en', { hash: '#agy=AGY-42', sessions: sessions2 });
  f2.respond({ ...status, authorizedSessions: [{ ...authorized, boundTo: { conversationId: 'AGY-42' } }], agyConversations: [{ id: 'AGY-42' }] });
  const sidebar2 = f2.instance(f2.slots['sidebar.workspaces']({ wide: true, useRemoteAccess: () => true }));
  sidebar2.commit(); await settle();
  button(sidebar2.commit(), f2.dictionaries.en.focusNew).props.onClick();
  assert.equal(f2.starts(), 1);
  listState2 = { phase: 'ready', ids: ['allowed'], byId: { allowed: { sessionId: 'allowed' } } };
  sidebar2.commit();
  assert.deepEqual(f2.opened, []);
  sidebar2.unmount();
});

test('focused sidebar excludes newly archived matches and binding candidates before hydration completes', async () => {
  let archivedSessionIds = [];
  let listState = { phase: 'pending', byId: {} };
  const sessions = { list: { subscribe: () => () => {}, getSnapshot: () => listState } };
  const f = fixture('en', { hash: '#agy=AGY-42', sessions });
  f.respond({ ...status, authorizedSessions: [
    { ...authorized, boundTo: { conversationId: 'AGY-42' } },
    { ...authorized, sessionId: 'other', boundTo: { conversationId: 'AGY-43' } },
    { ...authorized, sessionId: 'available' },
  ] });
  const sidebar = f.instance(f.slots['sidebar.workspaces']({ wide: true, useWorkspaces: select => select({ archivedSessionIds }) }));
  sidebar.commit(); await settle();
  const before = sidebar.commit();
  assert.ok(button(before, f.dictionaries.en.focusOpen));
  const form = view => node(view, n => n.type === 'form');
  change(node(form(before), n => n.type === 'select'), 'other');
  submit(form(sidebar.commit()));
  assert.ok(node(sidebar.commit(), n => n.props.confirm));

  archivedSessionIds = ['allowed', 'other'];
  listState = { phase: 'ready', byId: { allowed: { id: 'allowed' } } };
  const after = sidebar.commit();
  assert.equal(button(after, f.dictionaries.en.focusOpen), undefined);
  assert.equal(node(after, n => n.props.confirm), undefined);
  const picker = node(form(after), n => n.type === 'select');
  assert.deepEqual(picker.children.map(n => n.props.value), ['', 'available']);
  assert.equal(picker.props.value, '');
  assert.equal(picker.props.disabled, false);
  assert.deepEqual(f.opened, []);
  assert.deepEqual(writes(f), []);
  sidebar.unmount();
});

test('AGY picker displays plain titles, collision-only ID suffixes, and full ID fallback', async () => {
  const rows = [
    { id: 'some-unique-full-id', title: 'Unique title' },
    { id: 'duplicate-a-1234567890', title: 'Shared title' },
    { id: 'duplicate-b-1234567890', title: 'Shared title' },
    { id: 'full-id-for-an-untitled-conversation' },
  ];
  const f = fixture('en', { hash: '#agy=' + rows[0].id });
  f.respond({ ...status, authorizedSessions: [], agyConversations: rows });
  const element = f.slots['sidebar.workspaces']({ wide: true });
  const cells = [];
  f.render(element, cells); f.mountAll(); await settle();
  const sidebar = f.render(element, cells);
  assert.doesNotMatch(words(sidebar), /Unique title|some-unique-full-id/, 'no repeated label below switch control');
  const picker = f.render(node(sidebar, n => n.props.caption === 'focusSwitch'), []);
  const option = id => node(picker, n => n.type === 'option' && n.props.value === id);
  assert.equal(words(option(rows[0].id)), 'Unique title');
  assert.equal(words(option(rows[3].id)), rows[3].id);
  const dup = rows.slice(1, 3).map(row => words(option(row.id)));
  assert.notEqual(dup[0], dup[1]);
  for (const [i, label] of dup.entries()) {
    assert.match(label, /^Shared title · /);
    assert.ok(rows[i + 1].id.startsWith(label.split(' · ')[1]) && !label.includes(rows[i + 1].id));
  }
  for (const row of rows) assert.ok(option(row.id).props.title.includes(row.id));
  assert.equal(f.styles.size, 1);
  assert.equal(node(sidebar, n => n.type === 'style'), undefined);
  f.unload();
  assert.equal(f.styles.size, 0);
});

test('focused header defaults to the AGY conversation even without starting a new session', async () => {
  const f = fixture('en', { hash: '#agy=AGY-42' });
  const candidate = { id: 'AGY-42', title: 'Example conversation', surface: 'ide' };
  f.respond({ ...status, enabled: true, authorized: false, eligible: true, agyConversations: [candidate] });
  const header = await openHeader(f, 'existing-session');
  const headerView = header();
  assert.equal(f.starts(), 0);
  assert.ok(words(headerView).includes(f.dictionaries.en.authorizeBtn));
  const select = node(headerView, n => n.props.caption === 'focusAuthorizeBind');
  assert.equal(select.props.selected, candidate.id);
  assert.ok(f.calls.every(call => !call.body));
  await node(headerView, n => n.type === 'button' && words(n) === f.dictionaries.en.authorizeBtn).props.onClick();
  assert.deepEqual(f.calls.filter(call => call.body), [{ path: '/sessions/authorize', body: {
    sessionId: 'existing-session', authorized: true, allowApproval: true,
    bindTo: { conversationId: candidate.id, title: candidate.title, surface: candidate.surface },
  } }]);
});

test('authorized header binds, identifies the old conversation before rebind, and unbinds without changing grants', async () => {
  const sessionId = 'allowed';
  const candidates = [{ id: 'AGY-42', title: 'First conversation', surface: 'ide' },
    { id: 'AGY-43', title: 'Second conversation', surface: 'cli' }];
  const f = fixture();
  const payload = index => ({ sessionId, conversationId: candidates[index].id, title: candidates[index].title, surface: candidates[index].surface });
  let boundTo = null;
  f.respond(({ path, body }) => {
    if (path === '/sessions/bind') {
      if (boundTo && !body.force) return { ok: false, status: 409, code: 'SESSION_BOUND_CONFLICT', error: 'Synthetic conflict', boundTo };
      const { sessionId: _id, force: _force, ...peer } = body;
      boundTo = { ...peer, boundAt: 123 };
    }
    if (path === '/sessions/unbind') boundTo = null;
    return { ...status, enabled: true, authorized: true, eligible: true, boundTo,
      authorizedSessions: [{ ...authorized, boundTo }], agyConversations: candidates };
  });
  const header = await openHeader(f, sessionId);
  function select(id) {
    const view = header();
    const control = node(view, n => f.dictionaries.en[n.props.caption] === 'AGY conversation');
    change(pick(view, 'AGY conversation') ?? pick(f.render(control, []), 'AGY conversation'), id);
  }
  select(candidates[0].id);
  assert.deepEqual(writes(f), []);
  await button(header(), 'Bind').props.onClick(); await settle();
  assert.deepEqual(writes(f), [{ path: '/sessions/bind', body: payload(0) }]);
  const boundView = header();
  const boundDialog = node(boundView, n => n.props.role === 'dialog');
  const boundLabel = node(boundDialog, n => n.props.row?.conversationId === candidates[0].id);
  assert.equal(words(f.render(boundLabel, [])), candidates[0].title);
  select(candidates[1].id);
  await button(header(), 'Rebind').props.onClick(); await settle();
  assert.ok(!writes(f).some(call => call.body.force), 'no override before explicit confirmation');
  const view = header();
  const confirmation = node(view, n => typeof n.type === 'function' && n.props.confirm);
  const prompt = confirmation ? f.render(confirmation, []) : view;
  const old = f.render(node(prompt, n => n.props.row?.conversationId === candidates[0].id), []);
  assert.equal(words(old), candidates[0].title);
  assert.ok(old.props.title.includes(candidates[0].id));
  await button(prompt, 'Confirm rebind').props.onClick(); await settle();
  assert.deepEqual(writes(f).at(-1), { path: '/sessions/bind', body: { ...payload(1), force: true } });
  await button(header(), 'Unbind').props.onClick(); await settle();
  assert.deepEqual(writes(f).at(-1), { path: '/sessions/unbind', body: { sessionId } });
  assert.ok(writes(f).every(call => call.path !== '/sessions/authorize'));
});

test('sidebar, header and settings share successful mutation snapshots without new GETs', async () => {
  const f = fixture('en', { hash: '#agy=AGY-42' });
  const d = f.dictionaries.en;
  const peer = { conversationId: 'AGY-42', title: 'Shared AGY title', surface: 'ide' };
  const candidates = [{ id: peer.conversationId, title: peer.title, surface: peer.surface }];
  let row = { ...authorized, boundTo: null, allowApproval: true };
  f.respond(({ path }) => {
    if (path === '/sessions/bind') row = { ...row, boundTo: peer };
    if (path === '/sessions/unbind') row = { ...row, boundTo: null };
    if (path === '/sessions/revoke-all') row = null;
    return { ...status, enabled: true, eligible: true, authorized: !!row, allowApproval: row?.allowApproval,
      boundTo: row?.boundTo ?? null, authorizedSessions: row ? [row] : [], agyConversations: candidates };
  });
  const sidebar = f.instance(f.slots['sidebar.workspaces']({ wide: true }));
  const settings = f.instance(f.slots['settings.section']());
  sidebar.commit(); settings.commit(); await settle();
  const header = await openHeader(f, 'allowed');
  const trigger = () => node(header(), n => n.type === 'button' && n.props['aria-haspopup'] === 'dialog');
  const reads = () => f.calls.filter(call => !call.body).length;
  const baseline = reads();
  const form = node(sidebar.render(), n => n.type === 'form');
  change(node(form, n => n.type === 'select'), 'allowed');
  submit(node(sidebar.render(), n => n.type === 'form')); await settle();
  assert.match(trigger().props.title, /Shared AGY title/);
  assert.ok(button(sidebar.render(), d.focusCurrentSession));
  assert.equal(reads(), baseline);

  await button(header(), d.focusUnbind).props.onClick(); await settle();
  assert.equal(button(sidebar.render(), d.focusOpen), undefined);
  assert.equal(trigger().props.title, d.triggerOn);
  assert.equal(reads(), baseline);

  await button(settings.render(), d.revokeAll).props.onClick(); await settle();
  assert.equal(trigger().props.title, d.triggerOff);
  assert.equal(formComponent(settings.render(), 'allowed'), undefined);
  assert.equal(node(sidebar.render(), n => n.type === 'form'), undefined);
  assert.equal(reads(), baseline);
  assert.deepEqual(writes(f).map(call => call.path), ['/sessions/bind', '/sessions/unbind', '/sessions/revoke-all']);
  sidebar.unmount(); settings.unmount();
});

test('focused writes reuse POST status, notify other readers, and reject stale confirmations', async () => {
  const f = fixture('en', { hash: '#agy=AGY-42' });
  const other = { conversationId: 'AGY-44', title: 'Prior occupant' };
  const rows = [{ id: 'AGY-42' }, { id: 'AGY-43' }];
  const prior = { ...status, authorizedSessions: [{ ...authorized, boundTo: other }], agyConversations: rows };
  f.respond(prior);
  const element = f.slots['sidebar.workspaces']({ wide: true });
  const cells = [];
  const render = () => f.render(element, cells);
  render(); f.mountAll(); await settle();
  const form = () => node(render(), n => n.type === 'form');
  const select = () => change(node(form(), n => n.type === 'select'), 'allowed');
  const confirm = () => node(render(), n => typeof n.type === 'function' && n.props.confirm);
  select(); submit(form());
  const staleConfirm = button(f.render(confirm(), []), 'Confirm rebind').props.onClick;
  f.setHash('#agy=AGY-43');
  assert.equal(confirm(), undefined);
  assert.equal(node(form(), n => n.type === 'select').props.value, '');
  staleConfirm();
  assert.deepEqual(writes(f), []);
  assert.equal(f.calls.length, 1);

  // A slow GET ignored by the transport after cancellation must not overwrite POST status.
  const slow = Promise.withResolvers();
  const bound = { ...prior, authorizedSessions: [{ ...authorized, title: 'POST result', boundTo: { conversationId: 'AGY-43' } }] };
  const unbound = { ...prior, authorizedSessions: [authorized] };
  f.respond(({ path }) => path === '/status' ? slow.promise : path === '/sessions/bind' ? bound : unbound);
  button(render(), f.dictionaries.en.refresh).props.onClick();
  select(); submit(form());
  button(f.render(confirm(), []), 'Confirm rebind').props.onClick();
  await settle();
  assert.ok(button(render(), 'Open session'));
  assert.match(words(render()), /POST result/);
  slow.resolve(prior); await settle();
  assert.ok(button(render(), 'Open session'), 'late GET cannot replace the newer bound result');
  button(render(), 'Unbind').props.onClick(); await settle();
  assert.equal(button(render(), 'Open session'), undefined);
  assert.equal(f.calls.filter(call => call.path === '/status').length, 2, 'no self-refresh after bind or unbind');
  assert.deepEqual(writes(f).map(call => call.path), ['/sessions/bind', '/sessions/unbind']);
});

test('in-flight bind still publishes its whole snapshot after a hash switch, unless a newer read wins', async () => {
  for (const newerRead of [false, true]) {
    const f = fixture('en', { hash: '#agy=AGY-42' });
    const rows = title => ({ ...status, authorizedSessions: [{ ...authorized, title, boundTo: { conversationId: 'AGY-43' } }] });
    f.respond({ ...status, authorizedSessions: [authorized] });
    const element = f.slots['sidebar.workspaces']({ wide: true });
    const cells = [];
    const render = () => f.render(element, cells);
    render(); f.mountAll(); await settle();
    const postReply = Promise.withResolvers();
    f.respond(({ body }) => body ? postReply.promise : rows('Newer GET'));
    const form = () => node(render(), n => n.type === 'form');
    change(node(form(), n => n.type === 'select'), 'allowed');
    submit(form());
    assert.equal(writes(f).length, 1);
    f.setHash('#agy=AGY-43');
    if (newerRead) { button(render(), f.dictionaries.en.refresh).props.onClick(); await settle(); }
    postReply.resolve(rows('Bind reply')); await settle();
    assert.match(words(render()), newerRead ? /Newer GET/ : /Bind reply/);
    assert.equal(f.calls.filter(call => call.path === '/status').length, newerRead ? 2 : 1);
  }
});

test('focused sidebar shows the occupant and sends no replacement until explicitly confirmed', async () => {
  const f = fixture('en', { hash: '#agy=AGY-42' });
  const boundTo = { conversationId: 'AGY-43', title: 'Current occupant', surface: 'cli' };
  f.respond({ ...status, authorizedSessions: [{ ...authorized, boundTo }], agyConversations: [{ id: 'AGY-42', title: 'New destination', surface: 'ide' }] });
  const cells = [];
  const element = f.slots['sidebar.workspaces']({ wide: true, useRemoteAccess: () => true });
  const render = () => f.render(element, cells);
  render(); f.mountAll(); await settle();
  const view = render();
  const form = node(view, n => n.type === 'form');
  assert.match(words(form), /Current occupant/);
  change(node(form, n => n.type === 'select'), 'allowed');
  const selected = () => node(render(), n => n.type === 'form');
  assert.ok(button(selected(), 'Rebind'));
  const confirm = () => f.render(node(render(), n => typeof n.type === 'function' && n.props.confirm), []);
  submit(selected());
  const prompt = confirm();
  for (const [id, title] of [['AGY-43', 'Current occupant'], ['AGY-42', 'New destination']]) {
    const label = node(prompt, n => n.props.row?.conversationId === id);
    const text = f.render(label, []);
    assert.equal(words(text), title);
    assert.ok(text.props.title.includes(id));
  }
  assert.deepEqual(writes(f), []);
  button(confirm(), f.dictionaries.en.focusCancel).props.onClick();
  assert.deepEqual(writes(f), []);
  submit(selected());
  button(confirm(), 'Confirm rebind').props.onClick(); await settle();
  assert.deepEqual(writes(f), [{ path: '/sessions/bind', body: { sessionId: 'allowed', conversationId: 'AGY-42', title: 'New destination', surface: 'ide', force: true } }]);
});

const pluginKind = 'plugin:@local/dsh-external-bridge';
const sender = { kind: pluginKind, senderConversationId: 'AGY:42', senderTitle: 'Review', senderSurface: 'cli', mode: 'followup' };
const prefix = '[From Antigravity: AGY:42]\n\n';
test('native user bubble strips only the exact first text envelope with matching persisted source', () => {
  const { eventDef } = fixture();
  const text = Object.freeze({ type: 'text', text: prefix + '  message\n', other: 42 });
  const image = { type: 'image' }, later = { type: 'text', text: prefix + 'later' };
  const content = Object.freeze([image, text, later]);
  const event = (source, blocks) => ({ type: 'user/message', surfaceOp: 'append', data: { source, content: blocks, id: 7 } });
  const project = (source, blocks) => eventDef.start({}, { event: event(source, blocks) });
  assert.ok(eventDef.match(event(sender, content)).exclusive);
  const state = project(sender, content);
  assert.equal(state.kind, 'user'); assert.equal(state.source, sender);
  assert.equal(state.content[0], image); assert.equal(state.content[2], later);
  assert.equal(state.content[1].text, '  message\n'); assert.equal(state.content[1].other, 42);
  assert.equal(text.text, prefix + '  message\n');
  assert.equal(eventDef.match(event({ kind: 'user' }, content)), null);
  for (const source of [undefined, {kind: pluginKind}, {...sender, senderConversationId:'other'}, {...sender, kind:'user'}]) {
    assert.equal(project(source, content).content, content);
  }
  for (const body of [' ' + prefix, prefix.replace('\n\n','\n'), prefix.replace('AGY:42','Review')]) {
    const blocks = [{ type: 'text', text: body }, later];
    assert.equal(project(sender, blocks).content, blocks);
  }
});

for (const lang of ['en', 'zh']) {
  test(`bridge settings follow the Host socket path, not the browser platform (${lang})`, async () => {
    const f = fixture(lang), d = f.dictionaries[lang];
    f.respond({ ...status, socketPath: '/tmp/bridge.sock' });
    f.panel(); const unmount = f.mount(); await settle();
    const labels = () => [words(f.panel()), words(f.render(formComponent(f.panel()), []))].join('\n');
    for (const copy of [d.globalEnable, d.globalEnableHint, d.socketLabel, d.rotateHint, d.agentapiPath]) assert.ok(labels().includes(copy));
    for (const socketPath of ['\\\\.\\pipe\\test', '\\\\?\\PIPE\\test']) {
      f.respond({ ...status, socketPath }); f.tick(); await settle();
      const text = labels();
      assert.match(text, lang === 'en' ? /named pipe/i : /命名管道/);
      assert.ok(text.includes('C:\\') && text.includes('agentapi.bat') && text.includes('~/'));
      assert.doesNotMatch(text, /Unix|0700|0600/);
      assert.ok(!text.includes(d.agentapiPath));
    }
    unmount();
  });
  test(`sender badge, recent peers and relay connectivity (${lang})`, async () => {
    const f = fixture(lang), d = f.dictionaries[lang];
    const badge = (matched) => f.slots['conversation.chat.user.before']({ matched });
    assert.equal(words(badge(sender)), [d.agyBadge, 'Review', d.surface_cli, 'followup'].join(' · '));
    assert.ok(badge(sender).props.title.includes(sender.senderConversationId));
    assert.ok(words(badge({ ...sender, senderTitle: undefined })).includes(sender.senderConversationId));
    assert.equal(words(badge({ kind: pluginKind, mode: 'steer' })), d.badgePrefix + ' · steer');
    const peers = [{ conversationId: 'AGY:2', title: 'Newest', surface: 'ide', lastAt: 1900000000000, token: 'HIDDEN' }, {conversationId: 'AGY:1'}];
    f.respond({ ...status, authorizedSessions: [{...authorized, recentPeers: peers}] });
    f.panel(); f.mount(); await settle();
    const panel = f.panel();
    assert.ok(words(panel).includes('replyTo'));
    const summary = f.render(node(panel, n => n.props.peers === peers), []);
    const items = [...tree(summary)].filter(n => n?.type === 'li');
    assert.deepEqual(items.map(words), ['Newest · ' + d.surface_ide + ' · ' + new Date(peers[0].lastAt).toLocaleString(), 'AGY:1']);
    assert.ok(items[0].props.title.includes('AGY:2'));
    assert.equal(items[1].props.title, 'AGY:1');
    const statusView = () => words(f.render(node(f.panel(), n => n.type.name === 'PushStatus'), []));
    assert.ok(statusView().includes(d.noRelays));
    f.respond({ ...status, pushStatus: {...status.pushStatus, pausedChannels: ['ide'], relays: [{surface:'app',count:2}, {surface:'cli',count:1}, {surface:'HIDDEN',count:99}]} });
    f.tick(); await settle();
    assert.ok(statusView().includes(d.surface_app + ': 2 · ' + d.surface_cli + ': 1'));
    assert.ok(statusView().includes(d.surface_ide));
    assert.ok(!statusView().includes('HIDDEN'));
  });
  test(`ModuleLoader: bilingual push status, redaction and standalone sidecar snippet (${lang})`, async () => {
    const f = fixture(lang);
    f.panel(); const unmount = f.mount(); await settle();
    const panel = f.panel(), strings = f.dictionaries[lang];
    assert.deepEqual(Object.keys(f.dictionaries.en).sort(), Object.keys(f.dictionaries.zh).sort());
    assert.ok(words(panel).includes(strings.tokenSet));
    assert.doesNotMatch(words(panel), /DO_NOT_DISPLAY/);
    const view = f.render(node(panel, (n) => n.props.status === status.pushStatus), []);
    for (const key of ['appliedEnabled', 'offValue', 'appliedMode', 'direct', 'pausedLabel', 'yesValue', 'queueLength', 'lastSuccessAt', 'backoffUntil', 'lastError', 'MISSING_ENV', 'approvalRequest', 'retry']) assert.ok(words(view).includes(strings[key]));
    assert.match(words(view), /ANTIGRAVITY_LS_ADDRESS/);
    assert.match(words(view), /ANTIGRAVITY_CSRF_TOKEN/);
    assert.doesNotMatch(words(view), /PRIVATE_MESSAGE/);
    for (const code of ['CONNECT_UNAVAILABLE', 'LEASE_UNUSED']) {
      const pushStatus = { ...status.pushStatus, lastErrorCode: code, paused: false, backoffUntil: Date.now() + 3000 };
      f.respond({ ...status, pushStatus }); f.tick(); await settle();
      const active = words(f.render(node(f.panel(), (n) => n.props.status === pushStatus), []));
      assert.ok(active.includes(strings[code]));
      assert.ok(active.includes(strings.noValue));
      assert.ok(active.includes(new Date(pushStatus.backoffUntil).toLocaleString()));
    }
    const snippet = f.render(node(panel, (n) => n.props.snippet === sidecar), []);
    assert.ok(words(snippet).includes('~/.gemini/config/sidecars/dsh-external-bridge-push/sidecar.json'));
    await node(snippet, (n) => n.type === 'button').props.onClick();
    assert.deepEqual(JSON.parse(f.copies[0]), sidecar);
    assert.ok(f.calls.every((r) => r.path === '/status' && !r.body));
    unmount();
  });
}

test('global edits survive polling, submit only on Save, and an older GET cannot undo a save', async () => {
  const f = fixture(); f.panel(); f.mount(); await settle();
  const cells = [], render = () => f.render(formComponent(f.panel()), cells);
  field(render(), 'mode').onChange({ target: { value: 'sidecar' } });
  field(render(), 'questionRequest').onChange({ target: { checked: true } });
  assert.equal(f.calls.length, 1);
  const refreshed = { ...globalConfig, agentapiPath: '/new/agentapi', events: { ...globalConfig.events, approvalRequest: true } };
  f.respond({ ...status, push: refreshed }); f.tick(); await settle();
  assert.equal(field(render(), 'agentapiPath').value, refreshed.agentapiPath);
  assert.equal(field(render(), 'questionRequest').checked, true);
  assert.equal(field(render(), 'defaultConversationId').required, undefined);
  let oldPoll; f.respond(new Promise((r) => { oldPoll = r; })); f.tick();
  const events = { turnEnd: true, questionRequest: true, approvalRequest: true };
  f.respond({ ...status, push: { ...refreshed, mode: 'sidecar', events } });
  await submit(render());
  assert.deepEqual(f.calls.at(-1), { path: '/push/config', body: { mode: 'sidecar', events } });
  oldPoll(status); await settle();
  assert.ok(words(render()).includes(f.dictionaries.en.pushStart));
  assert.equal(field(render(), 'mode').value, 'sidecar');
  assert.equal(node(render(), (n) => n.props.type === 'submit').props.disabled, true);
});

test('authorized-row drafts persist on failure; save never grants authorization, and revocation removes the form', async () => {
  const f = fixture(); f.panel(); f.mount(); await settle();
  const cells = [], render = () => f.render(formComponent(f.panel(), 'allowed'), cells);
  field(render(), 'conversationId').onChange({ target: { value: 'AGY-1' } });
  f.tick(); await settle();
  assert.ok(f.calls.every((r) => !r.body));
  f.respond({ ok: false, error: 'Revoked' }); await submit(render());
  assert.deepEqual(f.calls.at(-1), { path: '/sessions/push', body: { sessionId: 'allowed', conversationId: 'AGY-1' } });
  assert.equal(field(render(), 'conversationId').value, 'AGY-1');
  assert.ok(words(render()).includes(f.dictionaries.en.pushFailed));
  const discard = node(render(), (n) => n.type === 'button' && words(n) === f.dictionaries.en.pushDiscard);
  discard.props.onClick(); assert.equal(field(render(), 'conversationId').value, '');
  f.respond({ ...status, authorizedSessions: [] }); f.tick(); await settle();
  assert.equal(formComponent(f.panel(), 'allowed'), undefined);
  assert.ok(f.calls.every((r) => !r.path.includes('authorize')));
});

test('global and per-session switches apply immediately, without saving or overwriting drafts', async () => {
  const f = fixture(); f.panel(); f.mount(); await settle();
  const globalCells = [], rowCells = [];
  const global = () => f.render(formComponent(f.panel()), globalCells);
  const row = () => f.render(formComponent(f.panel(), 'allowed'), rowCells);
  field(global(), 'mode').onChange({ target: { value: 'sidecar' } });
  field(row(), 'conversationId').onChange({ target: { value: 'draft' } });
  assert.ok(f.calls.every((r) => !r.body));
  for (const enabled of [true, false]) {
    f.respond({ ...status, push: { ...globalConfig, enabled } });
    await field(global(), 'pushSwitch').onClick();
    assert.deepEqual(f.calls.at(-1), { path: '/push/config', body: { enabled } });
    assert.equal(field(global(), 'mode').value, 'sidecar');
    const applied = words(f.render(node(f.panel(), (n) => n.type.name === 'PushStatus'), []));
    assert.ok(applied.includes(f.dictionaries.en.direct));
    assert.ok(applied.includes(f.dictionaries.en[enabled ? 'onValue' : 'offValue']));
  }
  for (const mode of ['off', 'inherit']) {
    f.respond({ ...status, authorizedSessions: [{ ...authorized, push: { mode, conversationId: '' } }] });
    await field(row(), 'pushSwitch').onClick();
    assert.deepEqual(f.calls.at(-1), { path: '/sessions/push', body: { sessionId: 'allowed', mode } });
    assert.equal(field(row(), 'conversationId').value, 'draft');
  }
});
