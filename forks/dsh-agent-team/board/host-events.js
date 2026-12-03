import { createActivityTracker } from './core.js';

const spawnTools = new Set(['spawn_teammate', 'spawn_teammate_with_model']);

export function trackBoardEvents(ctx, membership, feed, brief) {
  const trackers = new WeakMap();
  const roots = new Map();
  function remember(agent, root) { roots.set(agent.id, { agent, root }); }
  function observe(agent, event) {
    const m = membership(agent);
    if (!m) return;
    remember(agent, m.root);
    const tracker = trackers.get(m.root) ?? createActivityTracker();
    trackers.set(m.root, tracker);
    if (tracker.observe(agent.id, event)) feed.changed(m.root);
  }
  function created(agent) {
    const m = membership(agent);
    if (m) { remember(agent, m.root); feed.changed(m.root); }
  }
  ctx.on('agent/created', ({ agent }) => { created(agent); });
  ctx.on('agent/status', ({ agent, status }) => observe(agent, { type: 'agent/status', data: { status } }));
  ctx.on('session/event', (session, event) => {
    const agent = ctx.agents.get(session.id);
    if (agent?.session === session) observe(agent, event);
  });
  ctx.on('agent/disposed', ({ agent }) => {
    const entry = roots.get(agent.id);
    if (entry?.agent !== agent) return;
    roots.delete(agent.id);
    trackers.get(entry.root)?.remove(agent.id);
    feed.changed(entry.root);
  });
  for (const agent of ctx.agents.list()) created(agent);

  // The final outcome contains the actual invocation arguments and structured result.
  ctx.on('tools/result', (exec, result) => {
    if (!spawnTools.has(exec.name) || result.isError || membership(exec.agent)?.role !== 'lead') return;
    if (exec.name === 'spawn_teammate_with_model' && result.value?.created !== true) return;
    const row = result.value?.member, target = row?.target ?? row?.name, args = exec.arguments;
    if (row?.role !== 'teammate' || target !== args?.name || typeof args?.prompt !== 'string') return;
    const member = ctx.agentTeams.listMembers(exec.agent).find(m => m.role === 'teammate' && m.name === target);
    const id = row.id ?? result.value?.memberId;
    if (!member || (id !== undefined && id !== member.id)) return;
    void brief(exec.agent, member.id, target, args).catch(() => ctx.logger.warn('Team Board: failed to record spawn brief.'));
  });
  return (root, members) => {
    const rows = (trackers.get(root) ?? createActivityTracker()).snapshot(members.map(m => m.id));
    for (const m of members) {
      const agent = ctx.agents.get(m.id);
      if (agent) remember(agent, root);
      if (!rows[m.id].updatedAt) rows[m.id].running = m.status === 'running';
    }
    return rows;
  };
}
