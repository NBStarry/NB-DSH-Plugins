import { safeText } from './push-content.js';

const MAX_MEMBERS = 32;
const MAX_TASKS = 32;
const validId = id => typeof id === 'string' && id.length > 0 && id.length <= 256 && id.trim() === id;
export const validTarget = name => typeof name === 'string' && name.length <= 64 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name);
export const teamHeader = (h, s) => !!h && h.id === s.memberId && h.origin === 'subagent' && h.parentSession === s.sessionId && (h.delegationDepth === undefined || h.delegationDepth === 1);

export function createTeamAccess(ctx, { assertAuthorized, isArchived, isOrdinaryHeader, isOrdinaryLiveAgent, bridgeError }) {
  const cold = new WeakMap();
  const forbidden = () => bridgeError('FORBIDDEN', 'Team identity is not eligible', 403);
  const unavailable = () => bridgeError('TEAM_UNAVAILABLE', 'Team service unavailable', 503);
  const absent = () => bridgeError('NOT_FOUND', 'No matching Team member', 404);
  const abort = signal => { if (signal?.aborted) throw bridgeError('ABORTED', 'Team read cancelled', 499); };
  const CORDIS_ORIGINAL = Symbol.for('cordis.original');
  const service = name => ctx.get ? ctx.get(name) : ctx[name];
  const rawService = svc => {
    let cur = svc;
    while (cur && typeof cur === 'object' && cur[CORDIS_ORIGINAL] && cur[CORDIS_ORIGINAL] !== cur) cur = cur[CORDIS_ORIGINAL];
    return cur;
  };
  function taskBoard(lead) {
    try {
      const board = service('agentTeams')?.listTasks?.(lead);
      if (Array.isArray(board)) return board;
    } catch { /* The task board is optional. */ }
    return null;
  }

  function root(sessionId) {
    assertAuthorized(sessionId);
    const lead = ctx.agents.get(sessionId);
    const teams = service('subagents');
    if (!teams) throw unavailable();
    if (!lead) return null;
    if (!isOrdinaryLiveAgent(lead, sessionId) || !isOrdinaryHeader(lead.session.header, sessionId)) throw forbidden();
    try {
      const { self, parent } = teams.namesOf(lead);
      if (teams.rootOf(lead) === lead && validTarget(self) && parent === undefined) return { teams, lead, leadName: self };
    } catch { /* A detached agent has no runtime owner. */ }
    throw forbidden();
  }

  function current(owner) {
    const now = root(owner.lead.id);
    if (now?.lead !== owner.lead || rawService(now.teams) !== rawService(owner.teams) || now.leadName !== owner.leadName) throw forbidden();
  }

  async function roster(owner, signal) {
    abort(signal);
    const { teams, lead } = owner;
    let rows;
    try { rows = await teams.listDescendants(lead.id, signal); }
    catch { abort(signal); throw unavailable(); }
    abort(signal); current(owner);
    if (!Array.isArray(rows)) throw unavailable();
    // Labels describe the task. Only catalog names address direct children.
    return rows.filter(r => r?.kind === 'child' && r.mode === 'continuable' && r.parentId === lead.id && r.depth === 1 &&
      validId(r.id) && r.id !== lead.id && validTarget(r.name) && r.name !== owner.leadName && r.name !== r.id &&
      (r.path === undefined || r.path === r.name) && ['running', 'inactive'].includes(r.activity));
  }

  function member(rows, target) {
    const matches = rows.filter(r => r.name === target);
    if (!matches.length) throw absent();
    if (matches.length !== 1 || rows.filter(r => r.id === matches[0].id).length !== 1) throw forbidden();
    return matches[0];
  }

  // Event and interaction hooks must authenticate synchronously, without a cached roster.
  function scope(agent) {
    try {
      if (!agent || !validId(agent.id) || ctx.agents.get(agent.id) !== agent || agent.session?.id !== agent.id ||
          (agent.options?.subagentDepth !== undefined && agent.options.subagentDepth !== 1)) return null;
      const sessionId = agent.session.header?.parentSession;
      if (!validId(sessionId) || !teamHeader(agent.session.header, { memberId: agent.id, sessionId }) || isArchived(agent.id)) return null;
      const { teams, lead, leadName } = root(sessionId);
      const { self, parent } = teams.namesOf(agent);
      if (teams.rootOf(agent) !== lead || !validTarget(self) || self === leadName || self === agent.id || parent !== leadName) return null;
      return Object.freeze({ sessionId, memberId: agent.id, target: self, teamId: sessionId });
    } catch { return null; }
  }

  function check(s, { allowColdRoster = false } = {}) {
    try {
      const owner = root(s.sessionId);
      if (!owner || s.teamId !== s.sessionId || isArchived(s.memberId)) return false;
      const agent = ctx.agents.get(s.memberId);
      if (!agent) return cold.get(s) === owner.lead || allowColdRoster;
      const live = scope(agent);
      return live?.sessionId === s.sessionId && live.memberId === s.memberId && live.target === s.target;
    } catch { return false; }
  }

  async function resolve(sessionId, target, signal = new AbortController().signal, readEvents = false, listing) {
    abort(signal);
    const owner = listing?.owner ?? root(sessionId);
    if (!owner) throw unavailable();
    const { lead, teams } = owner;
    const row = member(listing?.rows ?? await roster(owner, signal), target);
    const s = Object.freeze({ sessionId, memberId: row.id, target, teamId: sessionId });
    const verify = async () => {
      let id;
      try { id = await teams.resolveName(lead, target, signal); }
      catch { abort(signal); throw unavailable(); }
      abort(signal); current(owner);
      if (id !== row.id || isArchived(id)) throw forbidden();
      const agent = ctx.agents.get(id);
      if (agent ? !check(s) : row.activity !== 'inactive') throw forbidden();
      return { scope: s, agent, lead, teams };
    };
    const start = await verify();
    if (start.agent) return start;
    let obs;
    try { obs = await ctx.sessionQuery.observeSession(row.id, { signal, projectionMode: listing ? 'all' : 'none' }); }
    catch { abort(signal); throw absent(); }
    try {
      const binding = await verify();
      if (!teamHeader(obs.header, s) || (!binding.agent && obs.source !== 'prepared')) throw forbidden();
      if (binding.agent) return binding;
      cold.set(s, lead);
      if (listing) binding.model = obs.projections?.values?.modelSelection?.next;
      if (readEvents) {
        const events = obs.events;
        if (!Array.isArray(events)) throw bridgeError('UNAVAILABLE', 'Session observation does not expose events', 502);
        binding.events = events.slice(obs.inheritedEventCount ?? 0);
      }
      return binding;
    } finally { obs[Symbol.dispose]?.(); }
  }

  function leadName(s) {
    try { return check(s) ? root(s.sessionId).leadName : null; } catch { return null; }
  }

  async function status(sessionId, signal) {
    abort(signal);
    const owner = root(sessionId);
    if (!owner) return { sessionId, isTeam: 'unknown', leadLive: false, members: [], tasks: [], tasksSupported: false };
    const rows = await roster(owner, signal), verified = [];
    for (const row of rows.slice(0, MAX_MEMBERS)) {
      try { verified.push(await resolve(sessionId, row.name, signal, false, { owner, rows })); }
      catch (error) { if (!['FORBIDDEN', 'NOT_FOUND'].includes(error.code)) throw error; }
    }
    const final = verified.length ? await roster(owner, signal) : rows;
    const members = [];
    for (const b of verified) {
      const s = b.scope;
      if (!check(s)) continue;
      const row = final.find(r => r.id === s.memberId && r.name === s.target);
      if (!row || final.filter(r => r.name === s.target || r.id === s.memberId).length !== 1) continue;
      const agent = ctx.agents.get(row.id);
      let selected;
      try { selected = agent?.model?.current?.() ?? b.model; } catch { /* The live model may not yet be selected. */ }
      const field = (value, fallback) => safeText(typeof value === 'string' && value.trim() ? value : fallback, 100);
      members.push({ target: s.target, memberId: row.id, role: 'teammate', status: row.activity, live: !!agent,
        model: field(selected?.model, row.model), provider: field(selected?.provider, row.provider), description: safeText(row.label, 200) });
    }
    const board = taskBoard(owner.lead);
    if (!final.length && !board?.length) throw bridgeError('NOT_A_TEAM', 'Session has no Team', 404);
    const tasks = (board ?? []).filter(t => !t?.archived && validId(t?.id) && ['pending', 'in_progress', 'completed'].includes(t.status));
    return { sessionId, isTeam: true, leadLive: true, teamId: sessionId, members, tasksSupported: board !== null,
      tasks: tasks.slice(0, MAX_TASKS).map(t => ({ id: t.id, status: t.status, subject: safeText(t.subject, 120), ready: t.ready === true,
        ...(members.some(m => m.target === t.ownerName && (!t.ownerId || t.ownerId === m.memberId)) && { owner: t.ownerName }) })),
      truncated: final.length > MAX_MEMBERS || tasks.length > MAX_TASKS };
  }
  async function hasTeam(sessionId, signal) {
    try {
      const owner = root(sessionId);
      return !!owner && (!!(await roster(owner, signal)).length || !!taskBoard(owner.lead)?.length);
    } catch { abort(signal); return false; }
  }
  return { scope, resolve, check, status, hasTeam, leadName };
}
