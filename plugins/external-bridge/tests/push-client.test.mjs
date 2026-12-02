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
function fixture(lang = 'en') {
  const slots = {}, calls = [], copies = [];
  let mod, eventDef, dictionaries, tick, state, index, effect, nextResponse;
  const h = (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(Infinity) });
  const react = { createElement: h, Fragment: Symbol(),
    useState(value) {
      const s = state, i = index++;
      if (!(i in s)) s[i] = value;
      return [s[i], (v) => { s[i] = typeof v === 'function' ? v(s[i]) : v; }];
    },
    useRef: (v) => react.useState({ current: v })[0], useEffect: (f) => { effect = f; },
    useCallback: (f) => f, useSyncExternalStore() {},
  };
  vm.runInNewContext(client, {
    window: { __ModuleLoader__: { load(m) { mod = m; } } }, document: { visibilityState: 'visible' },
    navigator: { clipboard: { writeText: async (s) => { copies.push(s); } } },
    fetch: async (path, opts) => {
      calls.push({ path: path.replace('/api/external-bridge', ''), body: opts.body ? JSON.parse(opts.body) : null });
      const data = await (nextResponse ?? status);
      return { ok: data.ok, json: async () => data };
    },
    setInterval: (f, ms) => { assert.equal(ms, 5000); tick = f; return 1; }, clearInterval() {},
  });
  assert.equal(mod.id, '@local/dsh-external-bridge');
  mod.factory((name) => {
    if (name === 'react') return react;
    if (name === 'react-dom') return { createPortal: (x) => x };
    assert.fail(`Unexpected import: ${name}`);
  }).apply({
    effect: (f) => f(), uiConversation: { events: { register(def) { eventDef = def; } } },
    slots: { inject: (_, f) => f(), register: (opts, component) => { slots[opts.name] = component; } },
    locale: { register: (_, d) => { dictionaries = d; }, bind: () => (key) => {
      assert.ok(dictionaries[lang][key], `Missing ${lang} translation for ${key}`);
      return dictionaries[lang][key];
    } },
  });
  const render = (element, cells) => { index = 0; state = cells; return element.type(element.props); };
  const panelElement = slots['settings.section']();
  const panelCells = [];
  return { render, panel: () => render(panelElement, panelCells), mount: () => effect(), tick: () => tick(),
    respond: (v) => { nextResponse = v; }, calls, copies, dictionaries, eventDef, slots };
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
  test(`sender badge, recent peers and relay connectivity (${lang})`, async () => {
    const f = fixture(lang), d = f.dictionaries[lang];
    const badge = (matched) => f.slots['conversation.chat.user.before']({ matched });
    assert.equal(words(badge(sender)), [d.agyBadge, 'Review', d.surface_cli, 'followup'].join(' · '));
    assert.equal(badge(sender).props.title, sender.senderConversationId);
    assert.ok(words(badge({ ...sender, senderTitle: undefined })).includes(sender.senderConversationId));
    assert.equal(words(badge({ kind: pluginKind, mode: 'steer' })), d.badgePrefix + ' · steer');
    const peers = [{ conversationId: 'AGY:2', title: 'Newest', surface: 'ide', lastAt: 1900000000000, token: 'HIDDEN' }, {conversationId: 'AGY:1'}];
    f.respond({ ...status, authorizedSessions: [{...authorized, recentPeers: peers}] });
    f.panel(); f.mount(); await settle();
    const panel = f.panel();
    assert.ok(words(panel).includes('replyTo'));
    const summary = f.render(node(panel, n => n.props.peers === peers), []);
    assert.deepEqual([...tree(summary)].filter(n => n?.type === 'li').map(words), ['Newest · AGY:2 · ' + d.surface_ide + ' · ' + new Date(peers[0].lastAt).toLocaleString(), 'AGY:1']);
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
