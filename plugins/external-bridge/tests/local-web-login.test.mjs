import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { callBridgeRpc, TOOLS } from '../mcp-server.mjs';
import { makeHostFixture } from './host-fixture.mjs';

const api = '/api/external-bridge', login = `${api}/local-web-login`;
const web = { protocol: 'http:', host: '127.0.0.1', port: 3080 };
const base = 'http://127.0.0.1:3080', url = `${base}/?token=synthetic-login-secret`;
const secret = /synthetic-login-secret|[?&]token=/;

function host(t) {
  const f = makeHostFixture();
  t.after(() => f.unload());
  f.ctx.get = key => key === 'webServer' ? web : undefined;
  return { ...f, status: async () => (await f.uiCall(`${api}/status`)).data, post: () => f.uiCall(login, 'POST') };
}

test('status publishes only a canonical loopback origin and never requests a login link', async t => {
  const { ctx, status, post } = host(t);
  ctx.emit = t.mock.fn();
  ctx.connection.authenticatedUrl = t.mock.fn(() => url);
  for (const [server, expected] of [[web, base], [{ ...web, host: 'LOCALHOST', port: 1 }, 'http://localhost:1'],
    [{ protocol: 'https:', host: '::1', port: 65535 }, 'https://[::1]:65535'], [{ ...web, port: 80 }, 'http://127.0.0.1']]) {
    ctx.get = () => server;
    const data = await status();
    assert.equal(data.localWebBaseUrl, expected);
    assert.doesNotMatch(JSON.stringify(data), secret);
  }
  for (const server of [undefined, ...['0.0.0.0', '::', 'example.com', '127.0.0.2', 'localhost.example', 'localhost@evil.test'].map(host => ({ ...web, host })),
    { ...web, protocol: 'ftp:' }, ...[0, 65536, 1.5, '3080'].map(port => ({ ...web, port }))]) {
    ctx.get = () => server;
    assert.equal((await status()).localWebBaseUrl, null);
    assert.deepEqual(await post(), { status: 404, data: { ok: false, error: 'Local loopback web server unavailable' } });
  }
  assert.equal(ctx.emit.mock.callCount(), 0);
  assert.equal(ctx.connection.authenticatedUrl.mock.callCount(), 0);
});

test('login requires an active writable owner and POST before resolving a credential', async t => {
  const { ctx, routes, uiCall, post } = host(t);
  ctx.emit = t.mock.fn();
  assert.deepEqual(routes.get(login).methods, ['POST']);
  assert.equal((await uiCall(login)).status, 405);
  const owner = { principal: { kind: 'owner' }, interactions: 'answer' };
  for (const peer of [undefined, { principal: { kind: 'viewer' } }, { ...owner, signal: AbortSignal.abort() }, { ...owner, interactions: 'none' }]) {
    ctx.connection.admit = () => ({ peer });
    assert.equal((await post()).status, 403);
  }
  assert.equal(ctx.emit.mock.callCount(), 0);
});

test('subject-scoped entry wins; login is never published to status, audit, files, logs, IPC or MCP', async t => {
  const { ctx, routes, status, uiCall, root, endpointPath } = host(t);
  ctx.connection.admit = () => ({ peer: { principal: { kind: 'owner' }, interactions: 'answer' } });
  const logs = [];
  ctx.logger.info = ctx.logger.warn = (...args) => logs.push(args);
  const entry = t.mock.fn((subject, event, origin, entries) => {
    assert.equal(subject, web); assert.equal(event, 'webserver/entry-url'); assert.equal(origin, base);
    entries.push({ url: `${base}/?token=wrong` }, { label: 'dsh web', url });
  });
  ctx.emit = entry;
  ctx.connection.authenticatedUrl = t.mock.fn();
  await uiCall(`${api}/toggle`, 'POST', { enabled: true });
  const state = () => readFileSync(join(root, 'storage', 'state.json'), 'utf8');
  const before = await status(), initial = state();
  const res = await routes.get(login).fetch(new Request(`http://localhost${login}`, { method: 'POST' }));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await res.json(), { ok: true, url });
  assert.deepEqual((await status()).audit, before.audit);
  assert.equal(state(), initial);
  assert.ok(!TOOLS.some(tool => /local.web.login/.test(tool.name)));
  for (const method of ['local_web_login', 'local-web-login']) {
    await assert.rejects(callBridgeRpc(method, {}, { env: { DSH_BRIDGE_ENDPOINT: endpointPath } }), { code: 'METHOD_NOT_FOUND' });
  }
  assert.doesNotMatch(JSON.stringify([await status(), logs, state(), readFileSync(endpointPath, 'utf8')]), secret);
  assert.equal(entry.mock.callCount(), 1);
  assert.equal(ctx.connection.authenticatedUrl.mock.callCount(), 0);
});

test('legacy URL helper precedes global fallback; invalid links and provider exceptions stay private', async t => {
  const { ctx, status, post } = host(t);
  const calls = [];
  ctx.emit = (first, origin, entries) => {
    calls.push(first);
    if (first === 'webserver/entry-url') entries.push({}, { url });
  };
  ctx.connection.authenticatedUrl = origin => { calls.push(origin); return url; };
  assert.deepEqual(await post(), { status: 200, data: { ok: true, url } });
  assert.deepEqual(calls.splice(0), [web, base]);
  ctx.connection.authenticatedUrl = () => '';
  assert.equal((await post()).data.url, url);
  assert.deepEqual(calls, [web, 'webserver/entry-url']);
  const closed = { status: 503, data: { ok: false, error: 'Local web login link unavailable' } };
  for (const value of [undefined, 'invalid', `${base}/`, `${base}/?token=`, `${base}/?token=%20`, `${url}&token=x`,
    url.replace('127.0.0.1', 'example.test'), url.replace('3080', '8080'), `blob:${url}`, url.replace('127.', 'user@127.')]) {
    ctx.emit = (subject, event, origin, entries) => { if (value) entries.push({ url: value }); };
    assert.deepEqual(await post(), closed);
  }
  ctx.emit = () => { throw new Error(url); };
  assert.deepEqual(await post(), closed);
  assert.doesNotMatch(JSON.stringify(await status()), secret);
});

// Exercise the registered settings action with synthetic status, Fetch, and clipboard objects.
function client(lang, localWebBaseUrl = base) {
  const calls = [], copies = [], writes = [];
  let registration, section, dict, unmount, feedback = '';
  const data = { localWebBaseUrl, audit: [], authorizedSessions: [], mcpConfigSnippet: 'config' };
  const clipboard = { writeText: async text => copies.push(text) };
  const response = { ok: true, json: async () => ({ ok: true, url }) };
  vm.runInNewContext(readFileSync(new URL('../client.js', import.meta.url), 'utf8'), {
    window: { __ModuleLoader__: { load: mod => { registration = mod; } }, location: { hash: '' }, addEventListener() {} },
    URL, URLSearchParams, AbortController, navigator: { clipboard },
    fetch: async (path, options) => { calls.push({ path, ...options }); return response; },
  });
  const react = {
    createElement: (type, props, ...children) => ({ type, props, children }), Fragment: Symbol(),
    useState: initial => [initial === null ? data : initial === '' ? feedback : initial, value => { writes.push(value); feedback = value; }],
    useEffect() {}, useLayoutEffect: fn => { unmount = fn(); }, useCallback: fn => fn, useRef: current => ({ current }), useSyncExternalStore() {},
  };
  registration.factory(id => id === 'react' ? react : {}).apply({
    effect: fn => fn(), uiConversation: { events: { register() {} } },
    locale: { register: (_, all) => { dict = all[lang]; }, bind: () => key => dict[key] },
    slots: { inject: (_, fn) => fn(), register: ({ name }, fn) => { if (name === 'settings.section') section = fn; } },
  });
  const render = el => el.type(el.props);
  const cards = render(section()).children.find(el => el?.type === react.Fragment).children;
  const loginCard = cards.find(el => el?.type?.name === 'LocalWebLogin');
  const button = card => render(card).children[0].children.find(el => el.type === 'button').props;
  return { calls, copies, writes, response, clipboard, dict, unmount: () => unmount(),
    card: () => loginCard && render(loginCard), copy: () => button(loginCard).onClick(),
    copyConfig: () => button(cards.find(el => el?.props?.snippet === 'config')).onClick() };
}

test('settings hide invalid origins; bilingual copy makes one explicit POST and stores only feedback', async () => {
  for (const origin of [null, 'invalid', 'http://0.0.0.0', 'http://localhost.example', 'http://localhost:0', 'ftp://localhost', url]) {
    assert.equal(client('en', origin).card(), undefined);
  }
  assert.ok(client('en', 'https://[::1]:9443').card());
  for (const lang of ['en', 'zh']) {
    const f = client(lang);
    const initial = JSON.stringify(f.card());
    for (const part of [base, f.dict.webLogin, f.dict.webLoginCopy, 'Antigravity', '30', 'agy-dsh', f.dict.webLoginWarning]) assert.ok(initial.includes(part));
    assert.equal(f.calls.length, 0);
    await f.copy();
    assert.deepEqual(f.calls.map(c => [c.path, c.method, c.cache, c.credentials]), [[login, 'POST', 'no-store', 'same-origin']]);
    assert.deepEqual(f.copies, [url]);
    assert.ok(JSON.stringify(f.card()).includes(f.dict.copied));
    f.clipboard.writeText = async () => { throw new Error(url); };
    await f.copy();
    assert.ok(JSON.stringify(f.card()).includes(f.dict.webLoginFailed));
    assert.doesNotMatch(JSON.stringify([f.card(), f.writes]), secret);
  }
});

test('a late login response cannot overwrite a new config copy or copy after the card closes', async () => {
  for (const cancel of ['copyConfig', 'unmount']) {
    const f = client('en');
    const deferred = Promise.withResolvers();
    f.response.json = () => deferred.promise;
    const pending = f.copy();
    await f[cancel]();
    assert.equal(f.calls[0].signal.aborted, true);
    deferred.resolve({ ok: true, url });
    await pending;
    assert.deepEqual(f.copies, cancel === 'copyConfig' ? ['config'] : []);
    assert.doesNotMatch(JSON.stringify(f.writes), secret);
  }
});
