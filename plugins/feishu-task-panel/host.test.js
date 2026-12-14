import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createTaskService, createResource, apply, inject, TASK_PATH } from './index.js';
const peer = (kind, signal = new AbortController().signal) => ({ principal: { kind }, signal });
const owner = peer('owner');
const request = (query = '', init = {}) => new Request(`http://localhost${TASK_PATH}${query}`, init);
const result = { tasks: [{ guid: 'a', title: 'Task', url: '', completed: false, due: null, allDay: false }], fetchedAt: 1, truncated: false };

test('Client registration uses native name discriminator and a fresh main key', async () => {
  const source = await readFile(new URL('./client.js', import.meta.url), 'utf8');
  assert.match(source, /slots\.register\(\{ name: 'sidebar\.panellist', id: 'feishu-tasks'/);
  assert.match(source, /slots\.register\(\{ name: 'main', key: 'feishu-tasks'/);
  assert.doesNotMatch(source, /slots\.register\(\{ slot:/);
});

test('service validates status and forwards cancellation', async () => {
  const signal = new AbortController().signal;
  const service = createTaskService(async args => { assert.equal(args.status, 'todo'); assert.equal(args.account, 'all'); assert.equal(args.signal, signal); return result; });
  assert.equal(await service.list({ signal }), result);
  await assert.rejects(service.list({ status: 'other' }), { code: 'INVALID_STATUS' });
});
test('HTTP preserves separate bounded parent context without changing task counts', async () => {
  const payload = { ...result, contextTasks: [{ guid: 'parent', contextOnly: true, contextReason: 'CLI_AUTH' }], contextPartial: true };
  const resource = createResource(createTaskService(async () => payload));
  const actual = await (await resource(request(), owner)).json();
  assert.equal(actual.tasks.length, 1);
  assert.deepEqual(actual.contextTasks, payload.contextTasks);
  assert.equal(actual.contextPartial, true);
});
test('HTTP account selection forwards the same parameter as the agent operation', async () => {
  const resource = createResource(createTaskService(async args => { assert.equal(args.account, 'team name'); return result; }));
  assert.equal((await resource(request('?account=team%20name'), owner)).status, 200);
  assert.equal((await resource(request('?account=--unsafe'), owner)).status, 400);
});
test('resource checks the admitted peer before any data load, ignoring request headers', async () => {
  let loads = 0;
  const resource = createResource({ async list() { loads++; } });
  for (const [admitted, status] of [[undefined, 401], [peer('owner', AbortSignal.abort()), 401], [peer('guest'), 403]]) {
    const response = await resource(request('', { headers: { Authorization: 'Bearer synthetic', 'X-Principal': 'owner' } }), admitted);
    assert.equal(response.status, status);
    assert.equal(response.headers.get('cache-control'), 'no-store');
  }
  assert.equal(loads, 0);
});
test('authenticated GET returns JSON and no-store; rejects bad status; HEAD does not load', async () => {
  let loads = 0;
  const resource = createResource({ async list({ status, signal }) { loads++; assert.equal(status, 'done'); assert.ok(signal instanceof AbortSignal); return result; } });
  const response = await resource(request('?status=done'), owner);
  assert.deepEqual(await response.json(), result);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal((await resource(request('?status=bad'), owner)).status, 400);
  assert.equal((await resource(request('', { method: 'POST' }), owner)).status, 405);
  const head = await resource(request('', { method: 'HEAD' }), owner);
  assert.equal(head.status, 200);
  assert.equal(head.body, null);
  assert.equal(loads, 1);
});
test('both request cancellation and owner revocation reach the task operation', async () => {
  for (const source of ['request', 'peer']) {
    const browser = new AbortController(), ownerLease = new AbortController();
    const reason = new Error(`synthetic ${source} cancellation`);
    const resource = createResource({ async list({ signal }) {
      (source === 'request' ? browser : ownerLease).abort(reason);
      assert.equal(signal.reason, reason);
      return result;
    } });
    assert.equal((await resource(request('', { signal: browser.signal }), peer('owner', ownerLease.signal))).status, 200);
  }
});
test('CLI failures preserve safe code but never raw stderr', async () => {
  for (const code of ['CLI_STORAGE', 'UNKNOWN']) {
    const resource = createResource({ list: async () => { throw Object.assign(new Error('secret raw stderr'), { code }); } });
    const response = await resource(request(), owner);
    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), { error: { code: code === 'UNKNOWN' ? 'LOAD_FAILED' : code } });
  }
});
test('apply owns disposable registrations and read-only tool uses shared validated service', async () => {
  let route, tool, disposed = 0;
  const effects = [];
  apply({ webServer: { register(value) { route = value; return () => disposed++; } }, tools: { register(value) { tool = value; return () => disposed++; } }, effect(fn) { effects.push(fn()); } });
  assert.deepEqual(inject, ['webServer', 'tools']);
  assert.equal(route.path, TASK_PATH);
  assert.equal(route.auth, 'required');
  assert.ok(route.resource);
  assert.equal(route.handler, undefined);
  assert.equal(tool.name, 'feishu_tasks_list');
  assert.equal(tool.parameters.properties.account.type, 'string');
  assert.equal(tool.parameters.required, undefined);
  assert.match(tool.description, /default account/);
  await assert.rejects(tool.execute({ status: 'bad' }, { signal: new AbortController().signal }), { code: 'INVALID_STATUS' });
  assert.deepEqual(tool.output.render({}, result), [{ type: 'text', text: JSON.stringify(result) }]);
  effects.forEach(fn => fn());
  assert.equal(disposed, 2);
});
