import { safeText } from './push-content.js';

const MAX_MEMBERS = 32;
const MAX_TASKS = 32;
const validId = id => typeof id === 'string' && id.length > 0 && id.length <= 256 && id.trim() === id;
export const validTarget = name => typeof name === 'string' && name.length <= 64 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name);
export const teamHeader = (h, s) => !!h && h.id === s.memberId && h.origin === 'subagent' && h.parentSession === s.sessionId && (h.delegationDepth === undefined || h.delegationDepth === 1);

export function createTeamAccess(ctx, { assertAuthorized, isArchived, isOrdinaryHeader, isOrdinaryLiveAgent, bridgeError }) {
  // Only resolve can mint cold proof. Copying a scope must not copy its proof.
  const cold = new WeakMap();
  const forbidden = () => bridgeError('FORBIDDEN', 'Team identity is not eligible', 403);
  const unavailable = () => bridgeError('TEAM_UNAVAILABLE', 'Team service unavailable', 503);
  const absent = () => bridgeError('NOT_FOUND', 'No matching Team member', 404);
  const notTeam = () => bridgeError('NOT_A_TEAM', 'Session has no Team', 404);
  const teammateRow = (r, id) => r?.role === 'teammate' && validId(r.id) && r.id !== id && validTarget(r.name);
  function taskBoard(root) {
    try {
      const board = root.teams.listTasks?.(root.lead);
      if (Array.isArray(board)) return board;
    } catch { /* the task board is optional */ }
    return null;
  }
  const abort = signal => { if (signal?.aborted) throw bridgeError('ABORTED', 'Team read cancelled', 499); };
  function serviceRead(read) {
    try { return read(); } catch { throw unavailable(); }
  }

  function roster(sessionId) {
    assertAuthorized(sessionId);
    if (isArchived(sessionId)) throw forbidden();
    const lead = ctx.agents.get(sessionId);
    if (lead && (!isOrdinaryLiveAgent(lead, sessionId) || !isOrdinaryHeader(lead.session.header, sessionId))) throw forbidden();
    const teams = serviceRead(() => ctx.get ? ctx.get('agentTeams') : ctx.agentTeams);
    if (!teams) return { reason: 'team_unavailable' };
    if (!lead) return { reason: 'lead_not_live' };
    const m = serviceRead(() => teams.tryMembership(lead));
    if (!m) return { reason: 'no_team' };
    if (m.root !== lead || m.role !== 'lead' || !validId(m.id) || !validTarget(m.name)) throw forbidden();
    const rows = serviceRead(() => teams.listMembers(lead));
    if (!Array.isArray(rows) || rows.filter(r => r?.role === 'lead' || r?.id === sessionId || r?.name === m.name).length !== 1 ||
        !rows.some(r => r?.id === sessionId && r.role === 'lead' && r.name === m.name && ['running', 'inactive'].includes(r.status))) throw forbidden();
    return { teams, lead, teamId: m.id, leadName: m.name, rows };
  }

  function member(root, target) {
    if (root.reason) throw root.reason === 'no_team' ? notTeam() : unavailable();
    if (!validTarget(target)) throw bridgeError('INVALID_REQUEST', 'Invalid teammate target');
    const rows = root.rows.filter(row => row?.name === target);
    if (!rows.length || rows[0].role === 'lead') throw absent();
    const row = rows[0];
    if (rows.length !== 1 || row.role !== 'teammate' || !validId(row.id) || row.id === root.lead.id ||
        root.rows.filter(r => r?.id === row.id).length !== 1 || !['running', 'inactive'].includes(row.status) || isArchived(row.id)) throw forbidden();
    const scope = Object.freeze({ sessionId: root.lead.id, memberId: row.id, target, teamId: root.teamId });
    const agent = ctx.agents.get(row.id);
    if (agent) {
      const m = serviceRead(() => root.teams.tryMembership(agent));
      if (m?.role !== 'teammate' || m.root !== root.lead || m.id !== root.teamId || m.name !== target ||
          agent.id !== row.id || agent.session?.id !== row.id || !teamHeader(agent.session.header, scope) || (agent.options?.subagentDepth !== undefined && agent.options.subagentDepth !== 1)) throw forbidden();
    } else if (row.status !== 'inactive') throw forbidden();
    return { scope, agent, lead: root.lead, teams: root.teams };
  }

  function scope(agent) {
    try {
      if (!agent || !validId(agent.id) || ctx.agents.get(agent.id) !== agent) return null;
      const parent = agent.session?.header?.parentSession;
      if (!validId(parent) || !teamHeader(agent.session.header, { memberId: agent.id, sessionId: parent })) return null;
      const root = roster(parent);
      if (root.reason) return null;
      const row = root.rows.find(r => r?.id === agent.id);
      if (!row) return null;
      const binding = member(root, row.name);
      return binding.agent === agent ? binding.scope : null;
    } catch { return null; }
  }

  async function resolve(sessionId, target, signal, readEvents = false) {
    abort(signal);
    const start = member(roster(sessionId), target);
    if (start.agent) return start;
    let obs;
    try { obs = await ctx.sessionQuery.observeSession(start.scope.memberId, { signal, projectionMode: 'none' }); }
    catch { abort(signal); throw absent(); }
    try {
      abort(signal);
      const b = member(roster(sessionId), target);
      if (b.lead !== start.lead || b.scope.memberId !== start.scope.memberId || b.scope.teamId !== start.scope.teamId ||
          !teamHeader(obs.header, b.scope) || (!b.agent && obs.source !== 'prepared')) throw forbidden();
      if (!b.agent) cold.set(b.scope, b.lead);
      return readEvents && !b.agent ? { ...b, events: (obs.events ?? []).slice(obs.inheritedEventCount ?? 0) } : b;
    } finally { obs[Symbol.dispose]?.(); }
  }

  function check(s, { allowColdRoster = false } = {}) {
    try {
      const b = member(roster(s.sessionId), s.target);
      if (b.scope.memberId !== s.memberId || b.scope.teamId !== s.teamId) return false;
      const proof = cold.get(s);
      return !!b.agent || allowColdRoster || proof === b.lead;
    } catch { return false; }
  }

  function leadName(scope) {
    try {
      const root = roster(scope.sessionId), b = member(root, scope.target);
      return b.agent && b.scope.memberId === scope.memberId && b.scope.teamId === scope.teamId ? root.leadName : null;
    } catch { return null; }
  }

  async function status(sessionId, signal) {
    abort(signal);
    const root = roster(sessionId);
    if (root.reason === 'team_unavailable') throw unavailable();
    if (root.reason === 'no_team') throw notTeam();
    if (root.reason) return { sessionId, isTeam: 'unknown', leadLive: false, members: [], tasks: [], tasksSupported: false };
    // Only inspect a bounded prefix, never session history. Revalidate after the last await.
    const rows = root.rows.filter(r => r?.role === 'teammate');
    const verified = [];
    for (const r of rows.slice(0, MAX_MEMBERS)) {
      try {
        const b = await resolve(sessionId, r.name, signal);
        if (b.lead === root.lead && b.scope.memberId === r.id && b.scope.teamId === root.teamId) verified.push(b);
      } catch (error) { if (!['FORBIDDEN', 'INVALID_REQUEST', 'NOT_FOUND'].includes(error.code)) throw error; }
    }
    abort(signal);
    const final = roster(sessionId);
    if (final.lead !== root.lead || final.teamId !== root.teamId) throw forbidden();
    const members = [];
    for (const b of verified) {
      if (!check(b.scope)) continue;
      const row = final.rows.find(r => r?.id === b.scope.memberId);
      const agent = ctx.agents.get(b.scope.memberId);
      let current;
      try { current = agent?.model?.current?.(); } catch { /* older or unavailable model state */ }
      const field = (value, fallback) => safeText(typeof value === 'string' && value.trim() ? value : fallback, 100);
      members.push({ target: b.scope.target, memberId: b.scope.memberId, role: 'teammate', status: row.status, live: !!agent,
        model: field(current?.model, row.model), provider: field(current?.provider, row.provider), description: safeText(row.description, 200) });
    }
    const board = taskBoard(final);
    if (!final.rows.some(r => teammateRow(r, sessionId)) && !board?.length) throw notTeam();
    const tasks = (board ?? []).filter(t => !t?.archived && validId(t?.id) && ['pending', 'in_progress', 'completed'].includes(t.status));
    return { sessionId, isTeam: true, leadLive: true, teamId: final.teamId, members, tasksSupported: board !== null,
      tasks: tasks.slice(0, MAX_TASKS).map(t => ({ id: t.id, status: t.status, subject: safeText(t.subject, 120), ready: t.ready === true,
        ...(members.some(m => m.target === t.ownerName) && { owner: t.ownerName }) })),
      truncated: rows.length > MAX_MEMBERS || tasks.length > MAX_TASKS };
  }
  function hasTeam(sessionId) {
    try {
      const r = roster(sessionId);
      return !!r.lead && (r.rows.some(row => teammateRow(row, sessionId)) || !!taskBoard(r)?.length);
    } catch { return false; }
  }
  return { scope, resolve, check, status, hasTeam, leadName };
}
