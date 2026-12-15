import { z } from 'zod';
import { requests, progressPatchSchema, imageInputSchema } from './contract.js';
import { isTeamEnabled, listMembers, mapTasks } from './team-runtime.js';

const SEND_MESSAGE_DENIAL = 'Team mode uses the shared Swarm Discussion Board instead of direct send_message. Use board_post({ message: "@<target> ..." }) to message @lead or teammates publicly.';
const BOARD_ONLY_DENIAL = 'Team Board tools are only available when Agent Teamwork mode is enabled.';

const schemas = {
  board_post: requests.postUserMessage.pick({ message: true, mentions: true }).extend({
    kind: z.enum(['brief', 'update', 'discussion', 'decision']).optional(),
    images: z.array(imageInputSchema).max(4).optional(),
  }),
  board_read: z.strictObject({ sinceSeq: z.int().nonnegative().optional(), limit: z.int().min(1).max(50).optional() }),
  team_progress_update: progressPatchSchema,
  team_progress_read: z.strictObject({}),
};
const descriptions = {
  board_post: 'Post to the public Team discussion. Mentioned teammates may wake; unaddressed posts do not notify anyone. Attached images also appear in visual progress.',
  board_read: 'Read recent Team discussion posts or page forward after sinceSeq. Default: 20 posts.',
  team_progress_update: 'Record a milestone, capture a visual snapshot, or update a progress group. Only the Lead may replace groups, title or goal.',
  team_progress_read: 'Read the Team goal, progress groups, milestones, visual snapshots and current revision.',
};

export function installBoardTools(ctx, board) {
  const defs = new Map();
  for (const [name, schema] of Object.entries(schemas)) {
    const { $schema, ...parameters } = z.toJSONSchema(schema, { io: 'input' });
    const readOnly = name === 'board_read' || name === 'team_progress_read';
    defs.set(name, {
      name,
      host: 'independent',
      description: descriptions[name],
      parameters,
      output: { schema: {}, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      ...(readOnly ? { isConcurrencySafe: () => true } : {}),
      async execute(input, exec) {
        const agent = exec.agent;
        if (!agent) throw new Error('Invalid Team Board caller.');
        const args = schema.parse(input), m = board.requireMember(agent);
        const signal = AbortSignal.any([exec.signal, board.board.life.signal]);
        switch (name) {
          case 'board_read': return board.read(agent, args);
          case 'board_post': return await board.post(agent, args, { signal });
          case 'team_progress_update': return await board.progress(agent, args, signal);
          case 'team_progress_read': {
            const { overview, latestBoardSeq } = board.state(m.id);
            const members = await listMembers(ctx, m.id, signal);
            return { overview, latestBoardSeq, members, tasks: mapTasks(ctx.agentTeams.listTasks(m.root)) };
          }
        }
      },
    });
  }

  ctx.effect(() => ctx.tools.include({
    get(name, scope) {
      const tool = defs.get(name);
      if (!tool) return undefined;
      return scope === undefined || isTeamEnabled(ctx, scope) ? tool : undefined;
    },
    getAll(scope) {
      if (scope === undefined) return [...defs.values()];
      return isTeamEnabled(ctx, scope) ? [...defs.values()] : [];
    },
  }));

  ctx.effect(() => ctx.tools.guard(exec => {
    if (defs.has(exec.name) && !isTeamEnabled(ctx, exec.agent)) return BOARD_ONLY_DENIAL;
    if (exec.name === 'send_message' && board.unifiedMessagingEnabled() && isTeamEnabled(ctx, exec.agent)) {
      return SEND_MESSAGE_DENIAL;
    }
    return undefined;
  }));

  const restricted = new Map();
  const clearRestriction = agent => {
    const dispose = restricted.get(agent);
    if (!dispose) return;
    restricted.delete(agent);
    try { dispose(); } catch { /* agent scope may already be closing */ }
  };
  const reconcile = agent => {
    if (!agent || board.board.life.signal.aborted) return;
    const shouldDeny = board.unifiedMessagingEnabled() && isTeamEnabled(ctx, agent);
    if (shouldDeny) {
      if (restricted.has(agent)) return;
      try {
        const dispose = agent.ctx?.tools?.restrict?.({ deny: ['send_message'] });
        if (typeof dispose === 'function') restricted.set(agent, dispose);
      } catch { /* guard still enforces unified messaging if scope is closing */ }
    } else {
      clearRestriction(agent);
    }
  };
  const reconcileAll = () => {
    for (const agent of ctx.agents.list()) reconcile(agent);
  };

  ctx.on('agent/created', ({ agent }) => { reconcile(agent); });
  ctx.on('subagent/start', ({ id }) => {
    const agent = ctx.agents.get(id);
    if (agent) reconcile(agent);
  });
  ctx.on('session/event', (_session, event) => {
    if (event?.type === 'team/mode') reconcileAll();
  }, { global: true });
  ctx.on('agent/disposed', ({ agent }) => {
    clearRestriction(agent);
    reconcileAll();
  });
  ctx.effect(() => () => {
    for (const agent of [...restricted.keys()]) clearRestriction(agent);
  });
  reconcileAll();

  ctx.effect(() => ctx.systemPrompt.context({
    name: 'local:team-board',
    order: 976,
    required: true,
    interpolate: false,
    text: ({ agent } = {}) => {
      const member = board.membership(agent);
      if (!member) return '';
      const { latestBoardSeq, overview } = board.state(member.id);
      const messaging = board.unifiedMessagingEnabled()
        ? 'Use board_post with @target (e.g. @lead or @<agent-name>) for directed handoffs instead of send_message.'
        : 'Use board_post with @target for directed handoffs.';
      return `Swarm discussion board: latestBoardSeq=${latestBoardSeq}; goal=${JSON.stringify(overview.goal.slice(0, 240))}. Read before replying; ${messaging} Progress milestones do not complete Team tasks. For interfaces, charts or prototypes, save a PNG/JPG/WebP in the workspace and attach it with team_progress_update({snapshot:{path,caption}}) or board_post({message,images:[{path,caption}]}) so the user can see the result.`;
    },
  }));

  return { reconcileAll };
}
