import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import manifest from './package.json' with { type: 'json' };

const require = createRequire(resolve(process.env.DSH_TEST_RUNTIME ?? import.meta.dirname, 'package.json'));
const { build } = require('esbuild');
const external = ['@deepseek-ai/cordis', 'react', 'zod'];
const result = await build({
  absWorkingDir: import.meta.dirname, entryPoints: ['client-entry.js'], outfile: 'lib/client.js',
  platform: 'browser', format: 'cjs', target: 'es2022', bundle: true, external, metafile: true,
  banner: { js: `window.__ModuleLoader__.load({id:${JSON.stringify(manifest.name)},factory(require){const module={exports:{}};const exports=module.exports;` },
  footer: { js: 'return module.exports;}});' },
});
for (const item of result.metafile.outputs['lib/client.js'].imports) {
  if (!external.includes(item.path)) throw new Error(`Unexpected external: ${item.path}`);
}
