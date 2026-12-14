/** Resolve existing source-checkout dependencies without installing local copies. */
import { createRequire, registerHooks } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const config = process.env.TSX_TSCONFIG_PATH;
if (!config) throw new Error('Set TSX_TSCONFIG_PATH to the DSH source checkout config');
const require = createRequire(resolve(dirname(config), 'package.json'));
const zod = pathToFileURL(join(dirname(require.resolve('zod')), 'index.js')).href;
const project = new URL('../', import.meta.url).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'zod' && context.parentURL?.startsWith(project)) return nextResolve(zod, context);
    return nextResolve(specifier, context);
  },
});
