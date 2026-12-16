import * as adapter from './accounts/client-adapter.js';
import * as card from './accounts/client.js';
import * as controls from './controls.js';
import { registerSettings } from './settings.js';

export const inject = controls.inject;

// The browser receives live refs for volatile Host fields; it must not export Config.
export async function apply(ctx, config) {
  controls.apply(ctx, config);
  registerSettings(ctx);
  await ctx.plugin(adapter, { firstSnapshotTimeoutMs: () => config.accountsFirstSnapshotTimeoutMs.get() ?? 10000 });
  await ctx.plugin(card);
}
