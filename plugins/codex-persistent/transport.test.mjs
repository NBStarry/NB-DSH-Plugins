import test from 'node:test';
import assert from 'node:assert/strict';
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib';
import { currentActivation, installTransport, scopedStream } from './transport.js';

const HTTP = 'https://chatgpt.com/backend-api/codex/responses';
const WS = 'wss://chatgpt.com/backend-api/codex/responses';
const frame = '{ "type": "response.create", "input": "你好" }';
const disabled = { effort: 'disabled', summary: 'auto' };
const on = () => true;

class Socket {
  constructor(url = WS) { this.url = url; }
  send(data) { return data; }
}

function setup(t) {
  const original = { fetch, WebSocket };
  const socket = new Socket(); // Already pooled when the plugin loads.
  const send = Socket.prototype.send;
  const capture = async (...args) => args;
  Object.assign(globalThis, { fetch: capture, WebSocket: Socket });
  const release = installTransport();
  t.after(() => {
    release();
    Object.assign(globalThis, original);
  });
  return { socket, release, send, capture };
}

async function within(fn, active = on) {
  const stream = scopedStream(active, async function* () { yield await fn(); });
  return (await Array.fromAsync(stream))[0];
}

test('UTF-8, exact URL, headers, summary and frozen options', async t => {
  setup(t);
  const headers = Object.freeze({ 'Content-Length': '9', 'X-Test': 'abc' });
  const body = JSON.stringify({ input: '你好', reasoning: { effort: 'high', summary: 'detailed', extra: 1 } });
  const init = Object.freeze({ method: 'POST', headers, body, signal: new AbortController().signal });
  await within(async () => {
    for (const target of [HTTP, new URL(HTTP)]) {
      const [url, changed] = await fetch(target, init);
      assert.equal(url, target);
      assert.equal(changed.signal, init.signal);
      assert.equal(changed.headers.has('content-length'), false);
      assert.equal(changed.headers.get('x-test'), 'abc');
      assert.deepEqual(JSON.parse(changed.body), { input: '你好', reasoning: { ...disabled, summary: 'detailed', extra: 1 } });
    }
    for (const url of [HTTP + '/', HTTP + '?q', HTTP + '#x', HTTP.replace('https:', 'http:'),
      HTTP.replace('.com', '.com.invalid'), HTTP.replace('.com', '.com:8443'), WS, 'bad url']) {
      assert.equal((await fetch(url, init))[1], init);
    }
    for (const reasoning of [null, [], 'high', { summary: null }]) {
      const bytes = new TextEncoder().encode(JSON.stringify({ reasoning }));
      const [, result] = await fetch(HTTP, { body: bytes.buffer });
      assert.deepEqual(JSON.parse(result.body).reasoning, disabled);
    }
  });
  assert.equal(init.body, body);
  assert.equal(headers['Content-Length'], '9');
});

test('zstd and Request: use effective body and headers without consuming the caller request', async t => {
  setup(t);
  const body = zstdCompressSync('{"input":"压缩"}');
  const headers = { 'Content-Encoding': 'Zstd', 'Content-Length': String(body.length), 'X-Base': 'yes' };
  const req = new Request(HTTP, { body, headers, method: 'POST' });
  await within(async () => {
    for (const args of [[req], [HTTP, { body, headers }], [req, { body }]]) {
      const [input, init] = await fetch(...args);
      assert.equal(input, args[0]);
      assert.equal(init.headers.get('content-encoding'), 'Zstd');
      assert.equal(init.headers.get('x-base'), 'yes');
      assert.equal(init.headers.has('content-length'), false);
      assert.deepEqual(JSON.parse(zstdDecompressSync(init.body)), { input: '压缩', reasoning: disabled });
    }
    const override = { headers: [['X-Override', 'true']], body: '{"input":"override"}' };
    const effective = new Request(...await fetch(req, override));
    assert.equal(effective.headers.has('x-base'), false);
    assert.equal(effective.headers.get('x-override'), 'true');
    assert.deepEqual(await effective.json(), { input: 'override', reasoning: disabled });
  });
  assert.equal(req.bodyUsed, false);
  assert.deepEqual(Buffer.from(await req.arrayBuffer()), body);
});

test('malformed or unsupported fetch payloads and non-create frames pass through unchanged', async t => {
  const { socket } = setup(t);
  await within(async () => {
    for (const init of [{}, { body: '{' }, { body: 'null' }, { body: '[]' },
      { body: Buffer.from([123, 34, 255, 34, 58, 48, 125]) },
      { body: '{}', headers: { 'content-encoding': 'br' } },
      { body: Buffer.from('bad'), headers: { 'content-encoding': 'zstd' } }]) {
      assert.equal((await fetch(HTTP, init))[1], init);
    }
    for (const value of ['{}', 'bad', '{ "type": "response.cancel" }', Buffer.from(frame)]) {
      assert.equal(socket.send(value), value);
    }
    for (const url of [WS + '/', WS + '?x', WS.replace('wss:', 'ws:'), HTTP, WS.replace('.com', '.com.other')]) {
      assert.equal(new Socket(url).send(frame), frame);
    }
    assert.deepEqual(JSON.parse(socket.send(frame)), { ...JSON.parse(frame), reasoning: disabled });
  });
});

test('concurrent streams, nested title calls and a reused socket follow live eligibility', async t => {
  const { socket } = setup(t);
  const probe = async () => {
    const [, init] = await fetch(HTTP, { body: '{}' });
    return [JSON.parse(init.body).reasoning, JSON.parse(socket.send(frame)).reasoning];
  };
  const yes = [disabled, disabled];
  const no = [undefined, undefined];
  let active = true;
  const check = () => active;
  const stream = scopedStream(check, async () => {
    assert.equal(currentActivation(), check);
    assert.deepEqual(await probe(), yes);
    assert.equal(await within(currentActivation, false), false);
    return (async function* () {
      assert.deepEqual(await within(probe, false), no);
      assert.equal(currentActivation(), check);
      yield await probe();
      yield await probe();
    })();
  });
  const [first, title, outside] = await Promise.all([stream.next(), within(probe, false), probe()]);
  assert.deepEqual(first.value, yes);
  assert.deepEqual(title, no);
  assert.deepEqual(outside, no);
  assert.equal(currentActivation(), undefined);
  active = false;
  assert.deepEqual((await stream.next()).value, no);
  await stream.return();
  assert.deepEqual(await within(probe, () => { throw new Error('disposed'); }), no);
});

test('re-checks activation after reading a request and before handing bytes to fetch', async t => {
  setup(t);
  const request = new Request(HTTP, { method: 'POST', body: '{}' });
  let active = true;
  await within(async () => {
    const result = fetch(request);
    active = false;
    assert.deepEqual(await result, [request]);
    assert.equal(request.bodyUsed, false);
  }, () => active);
});

test('early return runs provider cleanup in scope but not detached work after close', async t => {
  const { socket } = setup(t);
  const gate = Promise.withResolvers();
  let detached, closed;
  const stream = scopedStream(on, async function* () {
    detached = gate.promise.then(() => socket.send(frame));
    try { yield 1; } finally { closed = socket.send(frame); }
  });
  for await (const n of stream) { assert.equal(n, 1); break; }
  assert.deepEqual(JSON.parse(closed).reasoning, disabled);
  gate.resolve();
  assert.equal(await detached, frame);
  await assert.rejects(scopedStream(on, () => { throw new Error('upstream'); }).next(), /upstream/);
  assert.equal(socket.send(frame), frame);
});

test('reference counting, idempotent release and reinstallation invalidate old scopes', async t => {
  const { socket, release, capture, send } = setup(t);
  const wrapped = fetch;
  const release2 = installTransport();
  release();
  release();
  assert.equal(fetch, wrapped);
  const old = scopedStream(on, async function* () {
    yield socket.send(frame);
    assert.equal(currentActivation(), undefined);
    yield socket.send(frame);
    yield (await fetch(HTTP, { body: '{}' }))[1].body;
  });
  assert.deepEqual(JSON.parse((await old.next()).value).reasoning, disabled);
  release2();
  assert.equal(fetch, capture);
  assert.equal(Socket.prototype.send, send);
  const release3 = installTransport();
  t.after(release3);
  assert.deepEqual(await Array.fromAsync(old), [frame, '{}']);
  assert.deepEqual(JSON.parse(await within(() => socket.send(frame))).reasoning, disabled);
  const other = () => {};
  globalThis.fetch = other;
  release3();
  assert.equal(fetch, other);
  assert.equal(Socket.prototype.send, send);
});
