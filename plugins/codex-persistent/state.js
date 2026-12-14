import { appendPluginRecord, pluginRecordOf } from '@deepseek-ai/dsh-session-store';
import { z } from 'zod';

const RECORD = 'plugin:codex-persistent/state';
const emptyTiming = { turnStartedAt: null, deadlineAt: null, lastReminderAt: null };
const timestamp = z.number().int().nonnegative().max(8_640_000_000_000_000);
const timing = z.object({
  turnStartedAt: timestamp.nullable(),
  deadlineAt: timestamp.nullable(),
  lastReminderAt: timestamp.nullable(),
});
const dataSchema = timing.extend({ enabled: z.boolean(), updatedAt: timestamp });
const viewSchema = dataSchema.extend({ eligible: z.boolean(), isSubagent: z.boolean() });

function disabled(eligible, isSubagent) {
  return { enabled: false, eligible, isSubagent, updatedAt: 0, ...emptyTiming };
}

function delegated(header) {
  return (header?.delegationDepth ?? 0) !== 0 || header?.origin === 'subagent';
}

export function isEligibleRootAgent(ctx, agent) {
  if (!agent || ctx.agents.get(agent.id) !== agent) return false;
  if (typeof ctx.agents.roots === 'function' && !ctx.agents.roots().includes(agent)) return false;
  if (agent.parent || delegated(agent.session?.header) || (agent.options?.subagentDepth ?? 0) !== 0) return false;
  if (ctx.get('agentTeams')?.tryMembership?.(agent)?.role === 'teammate') return false;
  const subagents = ctx.get('subagents');
  if (typeof subagents?.rootOf === 'function') {
    try {
      const root = subagents.rootOf(agent);
      if (root !== agent) return false;
    } catch {
      return false;
    }
  }
  return true;
}

const projection = {
  key: 'codexPersistent',
  stateVersion: 1,
  stateSchema: z.object({ inheritedEventCount: z.number().int().nonnegative(), view: viewSchema }),
  wire: { viewSchema, view: state => state.view },
  init(header, inheritedEventCount) {
    const child = delegated(header);
    return { inheritedEventCount, view: disabled(!child, child) };
  },
  apply(state, event) {
    // Ordinary forks are eligible, but their inherited log belongs to the parent.
    const { view } = state;
    if (!view.eligible || event.seq < state.inheritedEventCount) return state;
    if (event.type === 'turn/start' && Object.keys(emptyTiming).some(key => view[key] !== null)) {
      return { ...state, view: { ...view, ...emptyTiming } };
    }
    const record = pluginRecordOf(event);
    if (record?.type !== RECORD) return state;
    const parsed = dataSchema.safeParse(record.data);
    if (!parsed.success) return state;
    const data = parsed.data;
    return { ...state, view: { ...view, ...data, ...(!data.enabled && emptyTiming) } };
  },
};

export async function createState(ctx, now = Date.now) {
  const handle = await ctx.sessionProjections.register(projection);

  function status(id) {
    const agent = ctx.agents.get(id);
    if (!isEligibleRootAgent(ctx, agent)) return disabled(false, !!agent);
    return { ...handle.stateOf(agent.session).view };
  }

  function commit(id, next) {
    const data = dataSchema.parse({ ...next, updatedAt: now() });
    appendPluginRecord(ctx.agents.get(id).session, RECORD, data);
    return status(id);
  }

  return {
    status,
    async setEnabled(id, enabled) {
      const current = status(id);
      if (!current.eligible || current.enabled === enabled) return current;
      return commit(id, { enabled, ...emptyTiming });
    },
    async updateTiming(id, patch) {
      const current = status(id);
      if (!current.enabled) return current;
      const next = timing.parse({ ...current, ...patch });
      if (Object.keys(next).every(key => next[key] === current[key])) return current;
      return commit(id, { enabled: true, ...next });
    },
  };
}
