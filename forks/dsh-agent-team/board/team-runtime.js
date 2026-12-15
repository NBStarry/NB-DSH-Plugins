/** Shared native DSH 0.3.0 Agent Teams + Subagents adapter used by Board and Management. */
import { targetPattern } from './contract.js';

const CORDIS_ORIGINAL = Symbol.for('cordis.original');

export function unwrapCordis(value) {
  return value && typeof value === 'object' && CORDIS_ORIGINAL in value ? value[CORDIS_ORIGINAL] : value;
}

export function sameRef(a, b) {
  return a === b || unwrapCordis(a) === unwrapCordis(b);
}

function isExpectedSubagentAbsence(error) {
  const code = error?.code;
  return code === 'UNAUTHORIZED' || code === 'CONTINUATION_UNAVAILABLE';
}

export function isTeamEnabled(ctx, agent) {
  if (!agent || typeof agent.id !== 'string' || !sameRef(ctx.agents.get(agent.id), agent)) return false;
  try {
    return ctx.agentTeams.isEnabled(agent) === true;
  } catch (error) {
    if (isExpectedSubagentAbsence(error)) return false;
    throw error;
  }
}

export function resolveMember(ctx, agent) {
  if (!agent || typeof agent.id !== 'string' || !sameRef(ctx.agents.get(agent.id), agent)) return undefined;
  try {
    const root = ctx.subagents.rootOf(agent);
    if (!root || !sameRef(ctx.agents.get(root.id), root)) return undefined;
    if (ctx.agentTeams.isEnabled(root) !== true) return undefined;
    const names = ctx.subagents.namesOf(agent);
    const self = typeof names?.self === 'string' && names.self.length <= 128 && targetPattern.test(names.self)
      ? names.self
      : (sameRef(root, agent) ? 'lead' : undefined);
    if (!self) return undefined;
    return {
      id: root.id,
      root,
      name: self,
      role: sameRef(root, agent) ? 'lead' : 'teammate',
      ...(names?.parent === undefined ? {} : { parentName: names.parent }),
    };
  } catch (error) {
    if (isExpectedSubagentAbsence(error)) return undefined;
    throw error;
  }
}

export function modelFromAgent(agent) {
  try {
    const sel = agent?.model?.current?.();
    if (sel && typeof sel.provider === 'string' && sel.provider && typeof sel.model === 'string' && sel.model) {
      return { model: `${sel.provider}/${sel.model}` };
    }
  } catch { /* model accessor unavailable */ }
  return {};
}

function validMemberName(entry) {
  const candidate = entry.path ?? entry.id;
  if (typeof candidate === 'string' && candidate.length > 0 && candidate.length <= 128 && targetPattern.test(candidate)) {
    return candidate;
  }
  if (typeof entry.id === 'string' && entry.id.length > 0 && entry.id.length <= 128 && targetPattern.test(entry.id)) {
    return entry.id;
  }
  return undefined;
}

export async function listMembers(ctx, rootId, signal) {
  const leadAgent = ctx.agents.get(rootId);
  const members = [{
    id: rootId,
    name: 'lead',
    role: 'lead',
    status: leadAgent?.status === 'running' ? 'running' : 'inactive',
    ...modelFromAgent(leadAgent),
  }];
  const descendants = await ctx.subagents.listDescendants(rootId, signal);
  for (const entry of descendants) {
    if (entry?.kind !== 'child' || entry.mode !== 'continuable') continue;
    const name = validMemberName(entry);
    if (!name) continue;
    const live = ctx.agents.get(entry.id);
    // Use live agent.status for turn activity; entry.activity in 0.3.0 reflects session residency.
    members.push({
      id: entry.id,
      name,
      role: 'teammate',
      status: live?.status === 'running' ? 'running' : 'inactive',
      ...(entry.parentId ? { parentId: entry.parentId } : {}),
      ...(entry.label ? { description: entry.label } : {}),
      ...modelFromAgent(live),
    });
  }
  return members;
}

export function mapTasks(tasks) {
  return (tasks ?? []).map(task => {
    const ownerName = task.ownerName || task.ownerId;
    return {
      id: task.id,
      revision: task.revision,
      subject: task.subject || task.id,
      description: task.description ?? '',
      status: task.status,
      blockedBy: [...(task.blockedBy ?? [])],
      writeScopes: [...(task.writeScopes ?? [])],
      ...(ownerName ? { ownerName } : {}),
      ready: Boolean(task.ready),
      writeScopeWarnings: [...(task.writeScopeWarnings ?? [])],
      archived: task.archived ?? false,
      ...(task.archivedAt === undefined ? {} : { archivedAt: task.archivedAt }),
    };
  });
}
