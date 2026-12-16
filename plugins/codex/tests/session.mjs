import { randomUUID } from 'node:crypto';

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
