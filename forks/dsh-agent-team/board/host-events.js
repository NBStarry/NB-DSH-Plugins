import { targetPattern } from './contract.js';
import { createActivityTracker } from './core.js';

const spawnTools = new Set(['subagent', 'subagent_fork']);

export function trackBoardEvents(ctx, membership, feed, brief, lifeSignal) {
  const trackers = new Map();
  const roots = new Map();
  function remember(agent, teamId) { roots.set(agent.id, { agent, teamId }); }
  function notifyTree(rootId) {
    feed.changed(rootId);
    for (const [id, entry] of roots) {
      if (entry.teamId === rootId && id !== rootId) feed.changed(id);
    }
    for (const agent of ctx.agents.list()) {
      if (agent.id === rootId) continue;
      try {
        if (ctx.subagents.rootOf(agent)?.id === rootId) feed.changed(agent.id);
      } catch { /* independent or closing agent */ }
    }
  }
  function observe(agent, event) {
    const m = membership(agent);
    if (!m) return;
    remember(agent, m.id);
    const tracker = trackers.get(m.id) ?? createActivityTracker();
    trackers.set(m.id, tracker);
    if (tracker.observe(agent.id, event)) feed.changed(m.id);
  }
  function created(agent) {
    const m = membership(agent);
    if (m) {
      remember(agent, m.id);
      feed.changed(m.id);
    }
    if (agent.id !== m?.id) feed.changed(agent.id);
  }
  function subagentLifecycle({ id, parentSessionId }) {
    const child = ctx.agents.get(id);
    if (child) created(child);
    else feed.changed(id);
    const parent = ctx.agents.get(parentSessionId);
    const pm = parent ? membership(parent) : undefined;
    if (pm) feed.changed(pm.id);
    else if (parentSessionId) {
      const entry = roots.get(parentSessionId);
      if (entry) feed.changed(entry.teamId);
      else feed.changed(parentSessionId);
    }
  }
  ctx.on('agent/created', ({ agent }) => { created(agent); });
  ctx.on('agent/status', ({ agent, status }) => observe(agent, { type: 'agent/status', data: { status } }));
  ctx.on('subagent/start', info => { subagentLifecycle(info); });
  ctx.on('subagent/end', info => { subagentLifecycle(info); });
  ctx.on('session/event', (session, event) => {
    if (event?.type === 'team/mode') {
      const agent = ctx.agents.get(session.id);
      if (agent?.session === session) {
        const m = membership(agent);
        if (m) remember(agent, m.id);
      }
      notifyTree(session.id);
      return;
    }
    const agent = ctx.agents.get(session.id);
    if (agent?.session === session) observe(agent, event);
  }, { global: true });
  ctx.on('agent/disposed', ({ agent }) => {
    const entry = roots.get(agent.id);
    if (entry?.agent !== agent) return;
    roots.delete(agent.id);
    if (entry.teamId === agent.id) trackers.delete(entry.teamId);
    else trackers.get(entry.teamId)?.remove(agent.id);
    feed.changed(entry.teamId);
    if (agent.id !== entry.teamId) feed.changed(agent.id);
  });
  for (const agent of ctx.agents.list()) created(agent);

  // Record one spawn brief per newly activated continuable teammate without sending another message.
  ctx.on('tools/result', (exec, result) => {
    if (!spawnTools.has(exec.name) || result.isError) return;
    const caller = exec.agent;
    const m = membership(caller);
    if (!m) return;
    const value = result.value, args = exec.arguments;
    if (value?.kind !== 'activation' || typeof value.name !== 'string' || typeof args?.prompt !== 'string') return;
    void (async () => {
      if (lifeSignal?.aborted) return;
      const targetId = await ctx.subagents.resolveName(caller, value.name, lifeSignal);
      const descendants = await ctx.subagents.listDescendants(m.id, lifeSignal);
      const entry = descendants.find(d => d.kind === 'child' && d.mode === 'continuable' && d.id === targetId);
      if (!entry) return;
      const target = entry.path ?? entry.id;
      if (typeof target !== 'string' || target.length > 128 || !targetPattern.test(target)) return;
      await brief(caller, targetId, target, args);
    })().catch(() => ctx.logger.warn('Team Board: failed to record spawn brief.'));
  }, { global: true });

  return (teamId, members) => {
    const rows = (trackers.get(teamId) ?? createActivityTracker()).snapshot(members.map(m => m.id));
    for (const m of members) {
      if (!rows[m.id].updatedAt) rows[m.id].running = m.status === 'running';
    }
    return rows;
  };
}
