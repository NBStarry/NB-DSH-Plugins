/** Browser entry registering the Swarm Team Board right-sidebar tab, shortcut, and policy editor. */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { registerAgentTeamUi } from './mount.ts'

export { inject } from './mount.ts'
export type { TeamKey } from './locales.ts'

/**
 * Register the Team Board locale dictionaries, sidebar tab, header shortcut, and policy config on the Client Context.
 * @param ctx - Client Context with the declared `inject` services available.
 */
export function apply(ctx: ClientContext): void {
  registerAgentTeamUi(ctx)
}
