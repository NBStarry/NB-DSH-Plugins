import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';
import { once } from 'node:events';
import { chmod, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { conversationTitles, createMemoryTitleJournal, openTitleJournal, WAIT_PREFIX } from '../title-sync.mjs';

const id = 'synthetic-conversation';
const get = '/product.v1.ConversationService/GetConversation';
const update = '/product.v1.ConversationService/UpdateConversation';
const generic = { message: 'Title sync state unavailable.' };
async function fixture(t, handle) {
  const queries = [];
  const server = http.createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const query = { path: req.url, method: req.method, headers: req.headers, body: JSON.parse(Buffer.concat(chunks)) };
      queries.push(query); handle(query, res);
    } catch { res.writeHead(500).end(); }
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  return { queries, api: conversationTitles('localhost:' + server.address().port, 'synthetic-csrf') };
}

test('title-only wire uses exact ID, both response forms, and restores an automatic title', async t => {
  let title;
  const { queries, api } = await fixture(t, (query, res) => {
    if (query.path === update) title = query.body.annotations.title;
    const conversation = { id, annotations: title === undefined ? {} : { title }, state: { summary: 'Auto' } };
    res.end(JSON.stringify(query.path === get ? { conversation } : conversation));
  });
  const prior = await api.readTitle(id); assert.deepEqual(prior, { custom: null, display: 'Auto' });
  assert.equal(await api.writeTitle(id, WAIT_PREFIX + 'Auto', prior), true);
  assert.equal(await api.writeTitle(id, null, await api.readTitle(id)), true);
  assert.deepEqual(await api.readTitle(id), { custom: null, display: 'Auto' });
  assert.deepEqual(queries.map(q => [q.path, q.body]), [
    [get, { conversationId: id }], [get, { conversationId: id }], [update, { conversationId: id, annotations: { title: WAIT_PREFIX + 'Auto' } }],
    [get, { conversationId: id }], [get, { conversationId: id }], [update, { conversationId: id, annotations: { title: '' } }], [get, { conversationId: id }],
  ]);
  for (const q of queries) {
    assert.equal(q.method, 'POST'); assert.equal(q.headers['content-type'], 'application/json');
    assert.equal(q.headers['connect-protocol-version'], '1'); assert.equal(q.headers['x-antigravity-csrf-token'], 'synthetic-csrf');
    assert.equal(q.headers['if-match'], undefined);
  }
});

test('rejects non-loopback authorities and never follows redirects, wrong IDs or invalid responses', async t => {
  for (const address of ['example.invalid:123', '192.0.2.5:123', 'http://localhost:123', 'localhost:0', 'localhost:0001',
    '127.0.0.1:65536', '127.1:123', 'n@127.0.0.1:123', 'localhost:123\n']) assert.throws(() => conversationTitles(address, 'synthetic-csrf'), generic);
  assert.throws(() => conversationTitles('127.0.0.1:123', 'invalid\nheader'), generic);
  let mode = 'redirect';
  const { api, queries } = await fixture(t, (_query, res) => {
    if (mode === 'redirect') res.writeHead(302, { location: '/never-follow' }).end();
    else if (mode === 'wrong') res.end(JSON.stringify({ conversation: { id: 'another-id' } }));
    else if (mode === 'large') res.end(JSON.stringify({ id, extra: 'x'.repeat(1_100_000) }));
  });
  for (mode of ['redirect', 'wrong', 'large']) await assert.rejects(api.readTitle(id), generic);
  assert.deepEqual(queries.map(q => q.path), [get, get, get]);
});

test('non-string or empty title fields fall back without relaxing ID, structure or string limits', async t => {
  let response;
  const { api } = await fixture(t, (_query, res) => res.end(JSON.stringify({ id, ...response })));
  for (const title of [undefined, '', null, false, 42, { invalid: true }]) {
    response = { annotations: { title }, state: { summary: 'Summary' } };
    assert.deepEqual(await api.readTitle(id), { custom: null, display: 'Summary' });
  }
  response = { annotations: { title: false }, state: { summary: 42 } };
  assert.deepEqual(await api.readTitle(id), { custom: null, display: '' });
  for (response of [{ annotations: 'wrong shape' }, { state: [] }, { id: 'wrong-id' },
    { annotations: { title: 'x'.repeat(1025) } }, { state: { summary: '\0' } }]) await assert.rejects(api.readTitle(id), generic);
});

test('a safe owner-only read-only directory selects the memory fallback before change', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-title-readonly-'));
  t.after(async () => { await chmod(dir, 0o700); await rm(dir, { recursive: true, force: true }); });
  await chmod(dir, 0o500);
  await assert.rejects(openTitleJournal(dir, 'app'), generic);
  const journal = await openTitleJournal(dir, 'app').catch(() => createMemoryTitleJournal());
  await journal.change(id, { original: null, applied: WAIT_PREFIX + 'Auto', phase: 'intent' });
  assert.equal(journal.rows.has(id), true);
  assert.deepEqual(await readdir(dir), []);
});

test('pre-write recheck detects manual rename and never sends Update', async t => {
  let reads = 0;
  const { api, queries } = await fixture(t, (_query, res) => res.end(JSON.stringify({ id, annotations: { title: ++reads === 1 ? 'Before' : 'Manual' } })));
  assert.equal(await api.writeTitle(id, WAIT_PREFIX + 'Before', await api.readTitle(id)), false);
  assert.deepEqual(queries.map(q => q.path), [get, get]);
});

test('single-request deadline aborts a hung loopback response', async t => {
  const { api, queries } = await fixture(t, (_query, res) => { res.writeHead(200); res.write('{'); });
  const started = Date.now(); await assert.rejects(api.readTitle(id), generic);
  assert.equal(queries.length, 1); assert.ok(Date.now() - started < 5000);
});

test('in-memory title journal bounds registrations and can release them', async () => {
  const journal = createMemoryTitleJournal(), row = { original: null, applied: WAIT_PREFIX + 'Title', phase: 'intent' };
  for (let i = 0; i < 128; i++) await journal.change(`fixture-${i}`, row);
  await assert.rejects(journal.change('overflow', row), generic);
  await assert.rejects(journal.change('not a valid ID', row), generic);
  assert.equal(journal.rows.size, 128);
  await journal.change('fixture-0', null); await journal.change('replacement', row);
  assert.deepEqual(journal.rows.get('replacement'), row);
  assert.equal(createMemoryTitleJournal().rows.size, 0);
});
