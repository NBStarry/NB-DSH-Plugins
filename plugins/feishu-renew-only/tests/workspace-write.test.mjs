import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const sandbox = '/usr/bin/sandbox-exec';

test('workspace-write cannot update an external credential; a separately confined Host can update only the synthetic credential', { skip: process.platform !== 'darwin' }, async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'renew-only-sandbox-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const workspace = join(dir, 'workspace'), home = join(dir, 'home');
  await mkdir(workspace); await mkdir(home);
  const credential = join(home, 'anonymous-credential');
  const control = join(workspace, 'control');
  await writeFile(credential, 'synthetic-expired', { mode: 0o600 });

  const run = (writeRule, args) => spawnSync(sandbox, ['-p', `(version 1)(allow default)(deny network*)(deny file-write*)(allow file-write* ${writeRule})`,
    '/bin/sh', '-c', 'printf %s "$2" > "$1"', 'fixture', ...args], {
    env: { HOME: home, PATH: '/usr/bin:/bin' }, cwd: workspace, encoding: 'utf8', timeout: 2500,
  });
  const workspaceOnly = `(subpath ${JSON.stringify(workspace)})`;
  const local = run(workspaceOnly, [control, 'workspace-write']);
  assert.equal(local.status, 0, local.stderr);
  assert.equal(await readFile(control, 'utf8'), 'workspace-write');
  const denied = run(workspaceOnly, [credential, 'synthetic-renewed']);
  assert.ok(Number.isInteger(denied.status) && denied.status !== 0);
  assert.match(denied.stderr, /Operation not permitted|Permission denied/);
  assert.equal(await readFile(credential, 'utf8'), 'synthetic-expired');

  const hostOnly = `(literal ${JSON.stringify(credential)})`;
  const binary = join(dir, 'fake-lark');
  const cc = spawnSync(sandbox, ['-p','(version 1)(allow default)(deny network*)','/usr/bin/clang', fileURLToPath(new URL('./fake-lark.c',import.meta.url)), '-o', binary], { env: { HOME: home, PATH: '/usr/bin:/bin', TMPDIR: dir }, cwd: dir, encoding:'utf8' });
  assert.equal(cc.status, 0, cc.stderr);
  const sha = createHash('sha256').update(await readFile(binary)).digest('hex');
  const env = {HOME:home,PATH:'/usr/bin:/bin',FIXTURE_BINARY:binary,FIXTURE_SHA:sha,FIXTURE_WORKSPACE:workspace,FIXTURE_CREDENTIAL:credential};
  const fixture = spawnSync(process.execPath, [fileURLToPath(new URL('./isolated-runner.mjs',import.meta.url))], { env, cwd: dir, encoding:'utf8', timeout: 7000 });
  assert.equal(fixture.status,0, fixture.stderr);
  assert.equal(fixture.stdout,'runner ok\n'); assert.equal(fixture.stderr,'');
  assert.equal(await readFile(credential, 'utf8'), 'synthetic-renewed');
  const patrol=spawnSync(sandbox,['-p',`(version 1)(allow default)(deny network*)(deny file-write*)(allow file-write* ${workspaceOnly})`,'/bin/sh','-c','read state < "$1" || [ -n "$state" ]; [ "$state" = synthetic-renewed ]','patrol',credential],{env:{HOME:home,PATH:'/usr/bin:/bin'},cwd:workspace});
  assert.equal(patrol.status,0);
  assert.notEqual(run(hostOnly, [control, 'unexpected']).status, 0);
  assert.equal(await readFile(control, 'utf8'), 'workspace-write');
});
