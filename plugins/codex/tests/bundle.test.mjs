import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import pkg from '../package.json' with { type: 'json' };

const file = path => readFile(new URL('../' + path, import.meta.url), 'utf8');

test('one package row publishes a lazy Client using only shell-provided modules', async () => {
  assert.equal(pkg.name, '@nbstarry/dsh-codex');
  assert.equal(pkg.engines.dsh, '^0.3.0-alpha.1');
  const patch = await file(pkg.dsh.bundle.patch);
  assert.deepEqual(patch.trim().split('\n').map(line => line.trim()), [
    '- insert:', '- id: nbstarry-codex', `name: '${pkg.name}'`, 'config: {}',
  ]);
  const require = createRequire(resolve(process.env.DSH_TEST_RUNTIME ?? import.meta.dirname, 'package.json'));
  const modules = [];
  runInNewContext(await file(pkg.exports['./client']), {
    window: { __ModuleLoader__: { load: entry => modules.push(entry) } },
  });
  assert.deepEqual(modules.map(entry => entry.id), [pkg.name]);
  const client = modules[0].factory(id => {
    assert.ok(['react', 'zod', '@deepseek-ai/cordis'].includes(id), id);
    return require(id);
  });
  assert.equal(typeof client.apply, 'function');
  assert.equal(client.Config, undefined);
  for (const locale of ['en', 'zh']) {
    const { meta, config } = JSON.parse(await file(`locale/${locale}.json`));
    assert.ok(meta.title && meta.description);
    assert.equal(Object.keys(config).length, 4);
  }
});
