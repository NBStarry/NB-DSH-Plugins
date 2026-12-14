import { registerHooks } from 'node:module';
import { randomUUID } from 'node:crypto';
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

export async function createLiveSession(ctx, id = randomUUID(), { seed, meta, inheritedEventCount } = {}) {
  const { buildSessionHeader } = await import('@deepseek-ai/dsh-session');
  const header = buildSessionHeader(id, { ...meta, ...(inheritedEventCount ? { isSeeded: true } : {}) });
  const data = await ctx.sessionData.create(header, {
    ...(seed !== undefined && { seed }),
    ...(inheritedEventCount !== undefined && { inheritedEventCount }),
  });
  const session = ctx.sessions.prepare(data, { mode: 'create' });
  ctx.sessions.enter(session);
  ctx.sessions.announce(session);
  return session;
}

export async function forkLiveSession(ctx, source, childId = randomUUID(), { at = source.seq - 1, meta } = {}) {
  const data = await source.readonlyView().fork(childId, { at, ...(meta && { meta }) });
  const session = ctx.sessions.prepare(data, { mode: 'create' });
  ctx.sessions.enter(session);
  ctx.sessions.announce(session);
  return session;
}
