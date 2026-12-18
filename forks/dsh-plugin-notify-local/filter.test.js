import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply, renderTemplate } from './lib/index.js';

function setup(config = {}) {
  const routes = new Map();
  const listeners = new Map();
  const headers = new Map();
  const observations = [];
  const ctx = {
    connection: { fetch: { register(route) { routes.set(route.path, route.fetch); return () => {}; } } },
    sessionQuery: { async observeSession(id, options) { if (!headers.has(id)) throw new Error('not found'); const lease = { header: headers.get(id), disposed: false, [Symbol.dispose]() { this.disposed = true; } }; observations.push({ id, options, lease }); return lease; } },
    agents: { get(id) { return id === 'legacy-child' || id === 'main' ? { id } : undefined; }, isOwnedBy(id, parent) { return id === 'legacy-child' && parent.id === 'main'; } },
    effect(fn) { fn(); },
    on(name, listener) { listeners.set(name, listener); },
    get() { return undefined; },
    logger: { warn() {} },
  };
  apply(ctx, { directory: '/nonexistent/notify-test-dir', ...config });
  const event = listeners.get('session/event');
  const get = async (path) => { const response = await routes.get(path.split('?')[0])(new Request('http://localhost' + path)); return { status: response.status, body: await response.json() }; };
  const post = async (route, data) => {
    const path = '/api/dsh-plugin-notify/' + route;
    const response = await routes.get(path)(new Request('http://localhost' + path, { method: 'POST', body: JSON.stringify(data) }));
    return { status: response.status, body: await response.json() };
  };
  return { headers, observations, event, get, post };
}

test('DingTalk receives both dispatched events and channel tests', async t => {
  const url = 'https://example.invalid/ding';
  const { event, post } = setup({ webhooks: { dingtalk: { enabled: true, url, bodyTemplate: 'session: {{sessionId}}' } } });
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    calls.push([target, JSON.parse(init.body)]);
    return Response.json({ errcode: 0 });
  });
  event({ id: 'main', header: { id: 'main' } }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 1);
  assert.equal((await post('test', { channel: 'dingtalk' })).status, 200);
  assert.deepEqual(calls, ['main', ''].map(id => [url, { msgtype: 'text', text: { content: `session: ${id}` } }]));
});

test('object and array placeholders cannot add JSON fields; text stays literal', () => {
  const title = 'title "quoted"\\dir\n", "injected": true, "x": "';
  const body = 'line 1\nline 2\\", "injected": true, "x": "';
  const message = { title, body };
  const object = ' {"title":"{{ title }}","body":"{{body}}"}';
  assert.deepEqual(JSON.parse(renderTemplate(object, message)), message);
  assert.deepEqual(JSON.parse(renderTemplate(`\n[${object}]`, message)), [message]);
  assert.equal(renderTemplate('{{title}}\n{{body}}', message), `${title}\n${body}`);
  assert.equal(renderTemplate('text: {{body}} {{unknown}}', message), `text: ${body} {{unknown}}`);
});

async function configFixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'notify-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return { directory, file: join(directory, 'config.json'), ...setup({ directory }) };
}

test('concurrent saves compare and publish one consistent revision', async t => {
  const { file, post } = await configFixture(t);
  const responses = await Promise.all(['a', 'b'].map(id => post('config', {
    expectedRevision: 0, config: { webhooks: { dingtalk: { url: `https://example.invalid/${id}`, secret: id } } },
  })));
  const [ok, conflict] = responses.sort((a, b) => a.status - b.status);
  assert.deepEqual([ok.status, conflict.status, conflict.body.code], [200, 409, 'stale-config']);
  assert.deepEqual([ok.body.revision, conflict.body.revision], [1, 1]);
  assert.deepEqual(conflict.body.config, ok.body.config);
  assert.equal(ok.body.config.webhooks.dingtalk.secret, '');
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  const saved = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(saved.webhooks.dingtalk.url, ok.body.config.webhooks.dingtalk.url);
  assert.ok(saved.webhooks.dingtalk.url.endsWith('/' + saved.webhooks.dingtalk.secret));
});

test('failed config rename removes its temporary file without advancing revision', async t => {
  const { directory, file, post, get } = await configFixture(t);
  await mkdir(file);
  assert.equal((await post('config', { config: {} })).body.code, 'storage-failed');
  assert.deepEqual(await readdir(directory), ['config.json']);
  assert.equal((await get('/api/dsh-plugin-notify/config')).body.revision, 0);
});

test('host filters children but keeps ordinary and forked sessions', async () => {
  const { event, get } = setup();
  const end = { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } };
  for (const [id, header] of [['main', { id: 'main' }], ['fork', { id: 'fork', parentSession: 'main' }], ['child', { id: 'child', origin: 'subagent' }], ['legacy-child', { id: 'legacy-child', parentSession: 'main' }], ['unknown', undefined]]) {
    event({ id, header }, end);
  }
  for (const id of ['main', 'fork']) assert.equal((await get('/api/dsh-plugin-notify/last?sessionId=' + id)).body.message.sessionId, id);
  for (const id of ['child', 'legacy-child', 'unknown']) assert.equal((await get('/api/dsh-plugin-notify/last?sessionId=' + id)).body.message, null);
});

test('host suppresses child errors but preserves main-session errors', async () => {
  const { event, get } = setup();
  const end = { type: 'turn/end', data: { turn: 1, reason: { kind: 'error', error: { message: 'WebSocket error' } } } };
  event({ id: 'main', header: { id: 'main' } }, end);
  event({ id: 'child', header: { id: 'child', origin: 'subagent' } }, end);
  const main = (await get('/api/dsh-plugin-notify/last?sessionId=main')).body;
  assert.equal(main.message.turnEndKind, 'error');
  assert.equal(main.message.reason, 'WebSocket error');
  assert.equal((await get('/api/dsh-plugin-notify/last?sessionId=child')).body.message, null);
});

test('scope endpoint classifies authoritative headers and fails closed', async () => {
  const { headers, observations, get } = setup();
  headers.set('main', { id: 'main' });
  headers.set('fork', { id: 'fork', parentSession: 'main' });
  headers.set('child', { id: 'child', origin: 'subagent' });
  headers.set('offline-child', { id: 'offline-child', origin: 'subagent', parentSession: 'main' });
  headers.set('legacy-child', { id: 'legacy-child', parentSession: 'main' });
  for (const [id, child] of [['main', false], ['fork', false], ['child', true], ['offline-child', true], ['legacy-child', true]]) {
    const response = await get('/api/dsh-plugin-notify/scope?sessionId=' + id);
    assert.equal(response.status, 200);
    assert.equal(response.body.isSubagent, child);
  }
  headers.set('mismatch', { id: 'another-session' });
  assert.equal((await get('/api/dsh-plugin-notify/scope?sessionId=missing')).status, 503);
  assert.equal((await get('/api/dsh-plugin-notify/scope?sessionId=mismatch')).status, 503);
  assert.equal(observations.length, 6);
  for (const { options, lease } of observations) {
    assert.equal(options.projectionMode, 'none');
    assert.ok(options.signal instanceof AbortSignal);
    assert.equal(lease.disposed, true);
  }
});
