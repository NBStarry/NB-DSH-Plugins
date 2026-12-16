import { appendPluginRecord, pluginRecordOf } from '@deepseek-ai/dsh-session-store';
import { z } from 'zod';
import { isEligibleRootAgent } from './state.js';

const RECORD = 'plugin:codex-fast/state';
const data = z.strictObject({ enabled: z.boolean() });
// null means unset, not an explicit opt-out of root inheritance.
const viewSchema = z.object({ enabled: z.boolean().nullable() });
const projection = {
  key: 'codexFast', stateVersion: 1,
  stateSchema: z.object({ inherited: z.int().nonnegative(), started: z.boolean(), view: viewSchema }),
  wire: { viewSchema, view: state => state.view },
  init(_header, inherited) {
    return { inherited, started: false, view: { enabled: null } };
  },
  apply(state, event) {
    if (event.seq < state.inherited) return state;
    if (!state.started && ['turn/start', 'user/message', 'request/header'].includes(event.type)) {
      return { ...state, started: true };
    }
    const record = pluginRecordOf(event);
    if (record?.type !== RECORD) return state;
    const result = data.safeParse(record.data);
    return result.success ? { ...state, view: result.data } : state;
  },
};

export async function registerFast(ctx, command, config) {
  const handle = await ctx.sessionProjections.register(projection);
  const own = agent => handle.stateOf(agent.session).view.enabled;

  ctx.on('agent/created', ({ agent, source, signal }) => {
    const { session } = agent;
    const { header } = session;
    if (source !== 'startup' || signal?.aborted || !config.fastDefaultForNewSessions.get()
      || header.isSeeded !== false || header.origin != null || header.parentSession != null
      || session.firstLiveSeq !== 0 || session.inheritedEventCount !== 0 || !isEligibleRootAgent(ctx, agent)) return;
    // Other startup handlers may already have written model or Team settings.
    const state = handle.stateOf(session);
    if (!state.started && state.view.enabled === null) appendPluginRecord(session, RECORD, { enabled: true });
  });

  function enabled(id) {
    const agent = ctx.agents.get(id);
    if (!agent) return false;
    const value = own(agent);
    if (value !== null) return value;
    if (!config.fastInheritSubagents.get()) return false;
    // Native Team members are subagents. Never follow a stored parentSession: it can be a fork.
    let root;
    try { root = ctx.get('subagents')?.rootOf(agent); }
    catch (_error) { return false; } // No active runtime owner during teardown.
    return !!root && root !== agent && ctx.agents.get(root.id) === root && own(root) === true;
  }

  command('fast', 'Codex Fast', async (agent, action) => {
    if (!agent || ctx.agents.get(agent.id) !== agent) throw new Error('A live session is required.');
    if (!['status', 'on', 'off', 'toggle'].includes(action)) throw new Error('Expected status, on, off or toggle.');
    if (action !== 'status') {
      if (agent.model.current()?.provider !== 'openai-codex') throw new Error('Select an openai-codex model first.');
      const next = action === 'toggle' ? !enabled(agent.id) : action === 'on';
      if (own(agent) !== next) appendPluginRecord(agent.session, RECORD, { enabled: next });
      await ctx.sessions.flush(agent.session);
    }
    return { enabled: enabled(agent.id) };
  });
  return enabled;
}
