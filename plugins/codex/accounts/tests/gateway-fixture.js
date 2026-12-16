/** In-process Typert gateway with an in-memory native owner. No profile or network. */
import { Context } from '@deepseek-ai/cordis';
import TypertRegistry from '@deepseek-ai/dsh-typert-registry';
import RemoteAccess from '@deepseek-ai/dsh-api-remote-access';
import Gateway from '@deepseek-ai/dsh-api-gateway';
import { Peer } from '@deepseek-ai/dsh-client-connection';
import CodexAccounts from '../host.js';
import FakeAccounts from './fixtures-native.js';

export async function fixture(t, { native = true } = {}) {
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  await ctx.plugin(TypertRegistry);
  await ctx.plugin(RemoteAccess);
  await ctx.plugin(Gateway, {});
  const plugins = { native: FakeAccounts, bridge: CodexAccounts };
  const fibers = {};
  const update = async (id, { disabled }) => {
    if (disabled) return fibers[id].dispose();
    fibers[id] = ctx.plugin(plugins[id]);
    await fibers[id];
  };
  if (native) await update('native', { disabled: false });
  await update('bridge', { disabled: false });
  const peer = new Peer(ctx, { principal: { kind: 'owner' }, interactions: 'answer' });
  const call = (method, request, caller = peer) => ctx.typertGateway.invoke({
    namespace: 'codexAccounts', method, args: request === undefined ? {} : { request }, peer: caller,
  });
  return { ctx, peer, call, update };
}
