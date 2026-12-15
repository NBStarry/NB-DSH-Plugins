import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { startSocketServer } from '../socket-server.js';

const id = 'synthetic-title-123';
const leaseId = 'synthetic-title-lease';
const summary = 'Automatic summary';
const wait = '⏳[DSH] ', input = '⚠️[DSH] ';
const csrf = 'synthetic-title-csrf';
const empty = { conversations: [] };
const active = (state = 'running') => ({ conversations: [{ conversationId: id, state, count: 1, sessions: [] }] });
const sidecar = fileURLToPath(new URL('../push-sidecar.mjs', import.meta.url));

async function fixture(t, custom = 'Original title', surface = 'app') {
  const dir = await mkdtemp(join(await realpath('/tmp'), 'dsh-sidecar-title-'));
  const endpoint = join(dir, 'endpoint.json'), socketPath = join(dir, 's'), tokenPath = join(dir, 'bridge.token');
  const token = 'synthetic-sidecar-title-token-0123456', agentapiPath = join(dir, 'agentapi');
  const journal = join(dir, `.dsh-bridge-title-sync-${surface}.json`);
  const f = { dir, journal, custom, snapshot: active(), snapshots: [], updates: [], reads: 0, pulls: 0 };
  const workers = [], errors = [];
  let host, agy, leaseWorker;
  t.after(async () => {
    for (const { child, exited } of workers) { child.kill('SIGKILL'); await exited; }
    await host?.stop();
    if (agy?.listening) await new Promise(resolve => { agy.close(resolve); agy.closeAllConnections(); });
    await rm(dir, { recursive: true, force: true });
    assert.deepEqual(errors, []);
  });
  await writeFile(agentapiPath, `#!/bin/sh\n[ "$#" -eq 5 ] && [ "$1" = send-message ] && [ "$2" = --title=Reply ] && [ "$3" = -- ] && [ "$4" = ${id} ] && [ "$5" = Done ]\n`, { mode: 0o700 });
  await writeFile(tokenPath, token, { mode: 0o600 });
  await writeFile(endpoint, JSON.stringify({ socketPath, tokenPath }), { mode: 0o600 });
  host = await startSocketServer({ socketPath, verifyToken: value => value === token, dispatchRpc(method, params, signal) {
    try {
      switch (method) {
        case 'agy_conversations_sync':
          f.synced ??= [];
          f.synced.push(params);
          return { accepted: true };
        case 'push_wait_state':
          assert.deepEqual(params, { surface });
          f.snapshots.push(f.snapshot);
          return f.snapshot;
        case 'push_pull':
          assert.equal(params.surface, surface);
          assert.ok(params.workerId);
          assert.equal(f.grant, undefined);
          f.pulls++;
          return new Promise(resolve => {
            const finish = value => {
              signal.removeEventListener('abort', cancel);
              f.grant = undefined;
              resolve(value);
            };
            const cancel = () => finish({ leaseId: null });
            f.grant = () => { leaseWorker = params.workerId; finish({ leaseId }); };
            signal.addEventListener('abort', cancel, { once: true });
          });
        case 'push_watch':
          assert.deepEqual(params, { leaseId, workerId: leaseWorker });
          assert.ok(leaseWorker);
          return { signal, job: { agentapiPath, conversationId: id, title: 'Reply', body: 'Done' } };
        case 'push_ack':
          assert.deepEqual(params, { leaseId, workerId: leaseWorker, code: 'OK' });
          assert.equal(f.ack, undefined);
          f.ack = params.code;
          if (f.afterAck) f.snapshot = f.afterAck;
          return { accepted: true };
        default: assert.fail(`Unexpected Host RPC ${method}`);
      }
    } catch (error) { errors.push(error); throw error; }
  } });

  agy = http.createServer(async (req, res) => {
    try {
      assert.equal(req.method, 'POST');
      assert.equal(req.headers['x-antigravity-csrf-token'], csrf);
      assert.equal(req.headers['connect-protocol-version'], '1');
      assert.equal(req.headers['content-type'], 'application/json');
      let body = '';
      for await (const chunk of req) body += chunk;
      const data = JSON.parse(body);
      const reply = () => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ id, annotations: f.custom === null ? {} : { title: f.custom }, state: { summary } }));
      };
      switch (req.url) {
        case '/product.v1.ConversationService/ListConversations':
          assert.deepEqual(data, { pageSize: 60 });
          f.listReads = (f.listReads ?? 0) + 1;
          res.end(JSON.stringify(f.conversations ?? empty)); return;
        case '/product.v1.ConversationService/GetConversation':
          assert.deepEqual(data, { conversationId: id });
          f.reads++;
          if (f.failRead) { f.failRead = false; res.writeHead(500); res.end(); return; }
          if (f.stallRead) {
            f.stallRead = false;
            f.stalled = { release: reply, response: res };
            return;
          }
          break;
        case '/product.v1.ConversationService/UpdateConversation':
          assert.equal(typeof data.annotations?.title, 'string');
          assert.deepEqual(data, { conversationId: id, annotations: { title: data.annotations.title } });
          f.updates.push(data.annotations.title);
          f.custom = data.annotations.title || null;
          break;
        default: assert.fail(`Unexpected AGY RPC ${req.url}`);
      }
      reply();
    } catch (error) { errors.push(error); res.destroy(); }
  });
  agy.listen(0, '127.0.0.1');
  await once(agy, 'listening');
  const address = `127.0.0.1:${agy.address().port}`;

  f.until = async (predicate, label, ms = 5000) => {
    const deadline = performance.now() + ms;
    do {
      if (errors.length) throw errors[0];
      if (await predicate()) return;
      await pause(10);
    } while (performance.now() < deadline);
    assert.fail(`${label} (snapshots=${f.snapshots.length}, reads=${f.reads}, updates=${JSON.stringify(f.updates)}, pulls=${f.pulls}, ack=${f.ack})`);
  };
  f.rows = async () => {
    try { return JSON.parse(await readFile(journal, 'utf8')).rows; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  };
  f.start = (overrides = {}) => {
    const env = { HOME: dir, PATH: '/usr/bin:/bin', DSH_BRIDGE_ENDPOINT: endpoint, ANTIGRAVITY_EXECUTABLE_DATA_DIR: dir,
      DSH_BRIDGE_AGENTAPI_PATH: agentapiPath, ANTIGRAVITY_LS_ADDRESS: address, ANTIGRAVITY_CSRF_TOKEN: csrf, ...overrides };
    for (const key of Object.keys(env)) if (env[key] === undefined) delete env[key];
    const child = spawn(process.execPath, [sidecar, '--surface', surface], { env, stdio: ['ignore', 'ignore', 'pipe'] });
    let status, stderr = '';
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    f.stderr = () => stderr;
    const exited = once(child, 'close').then(value => { status = value; }, error => { errors.push(error); });
    workers.push({ child, exited });
    return async () => {
      assert.ok(child.kill('SIGTERM'), `Sidecar exited before SIGTERM: ${stderr}`);
      await f.until(() => status, 'Sidecar did not exit promptly on SIGTERM', 1500);
      assert.deepEqual(status, [0, null], stderr);
    };
  };
  return f;
}

test('project reader accepts only owner-controlled regular 64 KiB metadata files', async t => {
  const { createProjectNameReader } = await import('../push-sidecar.mjs');
  const dir = await mkdtemp(join(await realpath('/tmp'), 'dsh-project-reader-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = join(dir, 'config'), projects = join(config, 'projects');
  await mkdir(projects, { recursive: true });
  const valid = join(projects, 'valid.json');
  const data = JSON.stringify({ name: 'Fixture project', path: '/SYNTHETIC-PROJECT-PATH', permissionGrants: ['SYNTHETIC-GRANT'] });
  await writeFile(valid, data, { mode: 0o644 });
  await chmod(valid, 0o644);
  for (const id of ['.leading', '_leading', '-leading']) await writeFile(join(projects, id + '.json'), data);
  await writeFile(join(projects, 'path-name.json'), JSON.stringify({ name: '/SYNTHETIC-PROJECT-PATH' }));
  await writeFile(join(config, 'outside.json'), data);
  await symlink(valid, join(projects, 'symlink.json'));
  await writeFile(join(projects, 'writable.json'), data);
  await chmod(join(projects, 'writable.json'), 0o666);
  await writeFile(join(projects, 'oversized.json'), JSON.stringify({ name: 'Fixture project', junk: 'x'.repeat(64 * 1024) }));
  await writeFile(join(projects, 'without-name.json'), JSON.stringify({ path: '/SYNTHETIC-PROJECT-PATH', permissionGrants: ['SYNTHETIC-GRANT'] }));
  for (const env of [{ ANTIGRAVITY_CONFIG_DIR: config }, { ANTIGRAVITY_APP_DATA_DIR: join(dir, 'app-data') }]) {
    const read = createProjectNameReader(env);
    for (const id of ['valid', '.leading', '_leading', '-leading']) assert.equal(await read(id), 'Fixture project', id);
    for (const invalid of ['symlink', '../outside', './valid', '.', '..', 'writable', 'oversized', 'without-name', 'path-name']) {
      assert.equal(await read(invalid), undefined, invalid);
    }
  }
  const read = createProjectNameReader({ ANTIGRAVITY_CONFIG_DIR: join(dir, 'missing'), ANTIGRAVITY_APP_DATA_DIR: join(dir, 'app-data') });
  assert.equal(await read('valid'), undefined, 'explicit configuration directory wins');
});

test('sidecar discovery sends one metadata page on the private socket and no credentials or content to logs', async t => {
  const f = await fixture(t, null, 'ide');
  f.snapshot = empty;
  const hidden = 'SYNTHETIC_BODY_NOT_FOR_DSH';
  const updateTime = '2026-01-02T03:04:05Z';
  const config = join(f.dir, 'synthetic-config');
  await mkdir(join(config, 'projects'), { recursive: true });
  await writeFile(join(config, 'projects', 'fixture-project-id.json'), JSON.stringify({
    name: 'Fixture project', path: '/SYNTHETIC-PROJECT-PATH', permissionGrants: ['SYNTHETIC-GRANT'],
  }), { mode: 0o644 });
  f.conversations = { nextPageToken: hidden, conversations: [
    { id, surface: 'app', body: hidden, csrf, metadata: { projectId: 'fixture-project-id', path: '/SYNTHETIC-PROJECT-PATH' },
      annotations: { title: 'Explicit title', body: hidden },
      state: { summary: hidden, runState: 'RUN_STATE_RUNNING', updateTime, payload: hidden } },
    { id, annotations: { title: 'Duplicate ignored' } },
    { id: 'automatic', metadata: { projectId: '../outside' }, state: { summary, runState: 'RUN_STATE_IDLE' } },
  ] };
  const stop = f.start({ ANTIGRAVITY_CONFIG_DIR: config });
  await f.until(() => f.synced?.length, 'metadata not synchronized');
  await stop();
  assert.equal(f.listReads, 1);
  assert.deepEqual(f.synced, [{ conversations: [
    { id, surface: 'ide', title: 'Explicit title', runState: 'RUN_STATE_RUNNING', updateTime, projectName: 'Fixture project' },
    { id: 'automatic', surface: 'ide', title: summary, runState: 'RUN_STATE_IDLE' },
  ] }]);
  assert.doesNotMatch(f.stderr(), /synthetic-title-csrf|synthetic-sidecar-title-token|SYNTHETIC_BODY_NOT_FOR_DSH|SYNTHETIC-(PROJECT-PATH|GRANT)/);
});

test('sidecar discovery discards malformed metadata without disabling the private push worker', async t => {
  const f = await fixture(t);
  f.snapshot = empty;
  f.conversations = { conversations: [{ id, annotations: { title: 'Synthetic title' } },
    { id: 'bad', state: { runState: 'SYNTHETIC_INVALID_STATE' } }] };
  const stop = f.start();
  await f.until(() => f.listReads === 1 && f.pulls === 1, 'worker did not proceed after discovery');
  await stop();
  assert.equal(f.synced, undefined);
  assert.doesNotMatch(f.stderr(), /synthetic-title-csrf|synthetic-sidecar-title-token|SYNTHETIC_INVALID_STATE/);
});

test('App marks custom title, restores after restart, and saves only a 0600 journal', async t => {
  const f = await fixture(t);
  f.snapshot = active('queued');
  const stop = f.start();
  await f.until(async () => (await f.rows())?.[0]?.phase === 'owned', 'Journal never recorded title ownership');
  assert.deepEqual(f.updates, [wait + 'Original title']);
  assert.equal((await stat(f.journal)).mode & 0o777, 0o600);
  assert.equal((await f.rows())[0].original, 'Original title');
  f.snapshot = active('waiting_approval');
  await f.until(async () => (await f.rows())?.[0]?.applied === input + 'Original title' && (await f.rows())?.[0]?.phase === 'owned', 'Approval did not reconcile the tracked title');
  await stop();
  await f.until(() => !f.grant, 'Old pull did not close');

  f.snapshot = empty;
  f.start();
  await f.until(async () => (await f.rows())?.length === 0, 'Custom title was not restored');
  assert.equal(f.custom, 'Original title');
  assert.deepEqual(f.updates, [wait + 'Original title', input + 'Original title', 'Original title']);
});

test('IDE restores automatic title by clearing custom title, not writing its summary', async t => {
  const f = await fixture(t, null, 'ide');
  f.start();
  await f.until(() => f.custom === wait + summary, 'Automatic title was not marked');
  f.snapshot = empty;
  await f.until(async () => (await f.rows())?.length === 0, 'Automatic title was not restored');
  assert.equal(f.custom, null);
  assert.deepEqual(f.updates, [wait + summary, '']);
});

test('manual rename during an active dispatch survives waiting-state changes and terminal cleanup', async t => {
  const f = await fixture(t);
  f.start();
  await f.until(async () => (await f.rows())?.[0]?.phase === 'owned', 'Title was not marked');
  f.custom = 'Manually edited';
  f.snapshot = active('waiting_question');
  await f.until(async () => (await f.rows())?.[0]?.phase === 'manual', 'Manual rename was not observed');
  f.snapshot = empty;
  await f.until(async () => (await f.rows())?.length === 0, 'Manual title ownership was not released');
  assert.equal(f.custom, 'Manually edited');
  assert.deepEqual(f.updates, [wait + 'Original title']);
});

test('a rename keeping the wait marker updates ownership without rewriting, then switches and restores the new title', async t => {
  const f = await fixture(t, 'Old');
  f.start();
  await f.until(async () => (await f.rows())?.[0]?.phase === 'owned', 'Title was not marked');
  assert.equal(f.custom, wait + 'Old');
  f.custom = wait + 'New';
  await f.until(async () => (await f.rows())?.[0]?.original === 'New', 'Marked rename was not adopted');
  assert.deepEqual(await f.rows(), [{ id, original: 'New', applied: wait + 'New', phase: 'owned' }]);
  assert.deepEqual(f.updates, [wait + 'Old']);

  f.snapshot = active('waiting_approval');
  await f.until(async () => {
    const row = (await f.rows())?.[0];
    return row?.phase === 'owned' && row.applied === input + 'New';
  }, 'Approval did not switch the renamed title marker');
  assert.equal(f.custom, input + 'New');
  f.snapshot = empty;
  await f.until(async () => (await f.rows())?.length === 0, 'Renamed title ownership was not released');
  assert.equal(f.custom, 'New');
  assert.deepEqual(f.updates, [wait + 'Old', input + 'New', 'New']);
});

test('the first terminal tick restores a marked rename made after the last active tick', async t => {
  const f = await fixture(t, 'Old');
  f.start();
  await f.until(async () => (await f.rows())?.[0]?.phase === 'owned', 'Title was not marked');
  const before = f.snapshots.length;
  f.custom = wait + 'New';
  f.snapshot = empty;
  await f.until(async () => (await f.rows())?.length === 0, 'Terminal tick did not release the renamed title');
  assert.deepEqual(f.snapshots.slice(before), [empty]);
  assert.equal(f.custom, 'New');
  assert.deepEqual(f.updates, [wait + 'Old', 'New']);
});

test('unmarked, marker-only and nested renames remain manual until terminal cleanup', { concurrency: true }, async t => {
  await Promise.all(['Custom', wait, wait + wait + 'X'].map(title => t.test(title, async tt => {
    const f = await fixture(tt, 'Old');
    f.start();
    await f.until(async () => (await f.rows())?.[0]?.phase === 'owned', 'Title was not marked');
    f.custom = title;
    f.snapshot = active('waiting_question');
    await f.until(async () => (await f.rows())?.[0]?.phase === 'manual', 'Manual rename was not observed');
    f.snapshot = empty;
    await f.until(async () => (await f.rows())?.length === 0, 'Manual title ownership was not released');
    assert.equal(f.custom, title);
    assert.deepEqual(f.updates, [wait + 'Old']);
  })));
});

test('lease and ACK finish during a stalled title read, then sync fetches fresh terminal state', async t => {
  const f = await fixture(t);
  f.stallRead = true;
  f.afterAck = empty;
  const beforePeriodicTick = performance.now() + 1900; // Start before the child so its 2 s poll cannot mask a missed ACK refresh.
  f.start();
  await f.until(() => f.stalled, 'First AGY read never started');
  await f.until(() => f.grant, 'Lease pull was blocked by title read', 1000);
  f.grant();
  await f.until(() => f.ack === 'OK' && f.grant && f.pulls === 2, 'Watch, ACK, or subsequent pull blocked on title read', 1000);
  assert.equal(f.stalled.response.destroyed, false);
  assert.deepEqual(f.snapshots, [active()]);
  assert.deepEqual(f.updates, []);

  f.stalled.release();
  await f.until(() => f.updates.length === 2, 'ACK did not trigger a fresh snapshot after the stalled tick', beforePeriodicTick - performance.now());
  assert.deepEqual(f.snapshots, [active(), empty]);
  assert.deepEqual(f.updates, [wait + 'Original title', 'Original title']);
  assert.equal(f.custom, 'Original title');
});

test('SIGTERM cancels both the stalled title HTTP request and the pending lease pull', async t => {
  const f = await fixture(t);
  f.stallRead = true;
  const stop = f.start();
  await f.until(() => f.stalled && f.grant, 'Title read and lease pull were not both open');
  assert.equal(f.stalled.response.destroyed, false);
  await stop();
  await f.until(() => f.stalled.response.destroyed && !f.grant, 'SIGTERM did not close both sockets', 1000);
  assert.deepEqual(f.updates, []);
});

test('disabled title configurations still lease and ACK without a title RPC or journal', { concurrency: true }, async t => {
  await Promise.all([
    ['CLI, even with explicit enable', 'cli', { DSH_BRIDGE_TITLE_SYNC: '1' }],
    ['App opt-out', 'app', { DSH_BRIDGE_TITLE_SYNC: '0' }],
    ['invalid LS address', 'app', { ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:0' }],
    ['non-loopback TEST-NET rejected before snapshot', 'app', { ANTIGRAVITY_LS_ADDRESS: '192.0.2.1:8080' }],
    ['invalid CSRF token', 'app', { ANTIGRAVITY_CSRF_TOKEN: 'not a valid header token' }],
    ['missing LS address', 'app', { ANTIGRAVITY_LS_ADDRESS: undefined }],
    ['missing CSRF token', 'app', { ANTIGRAVITY_CSRF_TOKEN: undefined }],
  ].map(([label, surface, env]) => t.test(label, async tt => {
    const f = await fixture(tt, 'Original title', surface);
    const stop = f.start(env);
    await f.until(() => f.grant, 'No lease pull');
    f.grant();
    await f.until(() => f.ack === 'OK' && f.grant, 'No ACK or subsequent pull');
    await pause(2200); // Cross one periodic sync interval, in addition to the post-ACK refresh.
    await stop();
    assert.deepEqual(f.snapshots, []);
    assert.equal(f.reads, 0);
    assert.deepEqual(f.updates, []);
    await assert.rejects(stat(f.journal), { code: 'ENOENT' });
  })));
});

test('missing executable data directory uses memory, not the App data directory', async t => {
  const f = await fixture(t);
  f.snapshot = active('waiting_question');
  f.start({ ANTIGRAVITY_EXECUTABLE_DATA_DIR: undefined, ANTIGRAVITY_APP_DATA_DIR: f.dir });
  await f.until(() => f.custom === input + 'Original title', 'Memory journal did not mark questions');
  assert.equal(await f.rows(), undefined);
  f.snapshot = empty;
  await f.until(() => f.custom === 'Original title', 'Memory journal did not restore title');
  assert.equal(await f.rows(), undefined);
});

for (const failure of ['500', 'timeout']) test('title ' + failure + ' still allows real lease and ACK', async t => {
  const f = await fixture(t);
  f.failRead = failure === '500'; f.stallRead = failure === 'timeout';
  f.afterAck = empty;
  f.start();
  await f.until(() => f.reads > 0 && f.grant, 'Title request and real lease pull did not start');
  f.grant();
  await f.until(() => f.ack === 'OK' && f.grant, 'Title failure blocked ACK', 1500);
  if (failure === 'timeout') {
    assert.equal(f.stalled.response.destroyed, false, 'ACK should complete before the HTTP deadline');
    await f.until(() => f.stalled.response.destroyed, 'Hung HTTP response did not reach the real deadline');
  }
  await f.until(() => f.snapshots.length >= 2 && f.snapshots.at(-1).conversations.length === 0, 'No fresh authoritative snapshot after ACK');
  assert.deepEqual(f.updates, []);
});

test('invalid disk journal falls back to in-memory ownership without changing that file', async t => {
  const f = await fixture(t);
  await writeFile(f.journal, 'synthetic unreadable journal', { mode: 0o600 });
  f.start();
  await f.until(() => f.custom === wait + 'Original title', 'In-memory fallback did not mark title');
  f.snapshot = empty;
  await f.until(() => f.updates.length === 2, 'In-memory fallback did not restore title');
  assert.deepEqual(f.updates, [wait + 'Original title', 'Original title']);
  assert.equal(await readFile(f.journal, 'utf8'), 'synthetic unreadable journal');
});
