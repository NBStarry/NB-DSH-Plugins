// Native DSH 0.3.0 hierarchy classification and Team-mode-scoped guards.
import { delegationDepthOf } from '@deepseek-ai/dsh-subagent';
import { isTeamEnabled, resolveMember, sameRef } from '../board/team-runtime.js';

const validDepth = n => Number.isSafeInteger(n) && n >= 0 && !Object.is(n, -0);

function readDepth(agent) {
  try {
    const value = delegationDepthOf(agent);
    if (validDepth(value)) return value;
  } catch { /* fall through to header/options check */ }
  const stored = agent?.session?.header?.delegationDepth;
  const runtime = agent?.options?.subagentDepth;
  if ((stored !== undefined && !validDepth(stored)) || (runtime !== undefined && !validDepth(runtime))) return null;
  return Math.max(stored ?? 0, runtime ?? 0);
}

export function classify(ctx, agent) {
  try {
    if (!agent || typeof agent.id !== 'string' || !sameRef(ctx.agents.get(agent.id), agent) || !agent.session?.header) {
      return { kind: 'unknown', depth: null };
    }
    const depth = readDepth(agent);
    if (depth === null) return { kind: 'unknown', depth: null };
    const member = resolveMember(ctx, agent);
    if (!member) return { kind: 'unknown', depth };
    if (member.role === 'lead' && sameRef(member.root, agent) && depth === 0) return { kind: 'root', depth: 0 };
    if (member.role === 'teammate' && depth === 1) return { kind: 'level1', depth: 1 };
    if (member.role === 'teammate' && depth >= 2) return { kind: 'descendant', depth };
    return { kind: 'unknown', depth };
  } catch {
    return { kind: 'unknown', depth: null };
  }
}

export function delegationState(ctx, agent) {
  const identity = classify(ctx, agent);
  const service = ctx.get?.('subagents') ?? ctx.subagents;
  let defaultMaxDepth = null;
  let capacity = null;
  if (service && typeof service.resolveMaxDepth === 'function') {
    try {
      const value = service.resolveMaxDepth();
      if (validDepth(value)) defaultMaxDepth = value;
    } catch { /* unknown */ }
  }
  if (service && typeof service.capacityOf === 'function' && agent) {
    try {
      capacity = service.capacityOf(agent);
    } catch { /* unavailable */ }
  }
  return {
    ...identity,
    defaultMaxDepth,
    ...(capacity ? { capacity } : {}),
    eligible: identity.kind !== 'unknown' && defaultMaxDepth !== null && identity.depth !== null && identity.depth < defaultMaxDepth,
  };
}

export function guardDecision(ctx, blocked, denial, exec) {
  if (!isTeamEnabled(ctx, exec.agent)) return undefined;
  if (blocked.includes(exec.name)) return denial;
  return undefined;
}
