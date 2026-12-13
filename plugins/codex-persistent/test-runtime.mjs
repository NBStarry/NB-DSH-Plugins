import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// DSH_TEST_RUNTIME points to a built DSH directory containing node_modules.
const plugin = new URL('./', import.meta.url);
const runtime = process.env.DSH_TEST_RUNTIME
  ? pathToFileURL(resolve(process.env.DSH_TEST_RUNTIME, 'package.json'))
  : new URL('../../../../validation/local-candidate-rootfix-proof/attempt-2/desktop-build/targets/mac-arm64/dsh/package.json', plugin);

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (error.code !== 'ERR_MODULE_NOT_FOUND' || !context.parentURL?.startsWith(plugin.href) ||
          !(specifier.startsWith('@deepseek-ai/') || specifier === 'zod')) throw error;
      return nextResolve(specifier, { ...context, parentURL: runtime.href });
    }
  },
});
