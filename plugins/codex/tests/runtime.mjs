import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Anchor plugin peer imports in a built DSH installation, not the daily profile.
if (process.env.DSH_TEST_RUNTIME) {
  const runtime = pathToFileURL(resolve(process.env.DSH_TEST_RUNTIME, 'package.json')).href;
  const plugin = new URL('../', import.meta.url).href;
  registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL?.startsWith(plugin) && !specifier.startsWith('.') && !specifier.includes(':') && !specifier.startsWith('/')) {
        return next(specifier, { ...context, parentURL: runtime });
      }
      return next(specifier, context);
    },
  });
}
