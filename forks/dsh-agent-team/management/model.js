import { parentAgentOptionsForDelegation } from '@deepseek-ai/dsh-subagent';
import { listMembers, resolveMember, sameRef } from '../board/team-runtime.js';

function object(value, allowed, required = []) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a JSON object.');
  for (const key of Object.keys(value)) if (!allowed.includes(key)) throw new Error(`Unknown field: ${key}`);
  for (const key of required) if (!Object.hasOwn(value, key)) throw new Error(`Missing field: ${key}`);
}
function id(value, name) {
  if (typeof value !== 'string' || !value || value.length > 256 || value.trim() !== value || /[\p{Cc}\p{Cf}]/u.test(value)) {
    throw new Error(`${name}: expected a non-empty identifier (max 256 characters).`);
  }
  return value;
}
function selection(value) {
  if (value === null) return null;
  object(value, ['provider', 'model', 'reasoningEffort'], ['provider', 'model']);
  const result = { provider: id(value.provider, 'provider'), model: id(value.model, 'model') };
  if (value.reasoningEffort !== undefined) result.reasoningEffort = id(value.reasoningEffort, 'reasoningEffort');
  return result;
}
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function parentRouteOf(agent) {
  try {
    const inherited = parentAgentOptionsForDelegation(agent);
    if (inherited?.provider && inherited?.model) {
      return { provider: inherited.provider, model: inherited.model };
    }
  } catch { /* fall through */ }
  try {
    const current = agent?.model?.current?.();
    if (current?.provider && current?.model) {
      return { provider: current.provider, model: current.model };
    }
  } catch { /* unavailable */ }
  return undefined;
}

export function createTeamModelManager(ctx) {
  let chain = Promise.resolve();
  const lifetime = new AbortController();

  function requireLead(caller) {
    if (lifetime.signal.aborted) throw new Error('Team model control is closed.');
    if (!caller || !sameRef(ctx.agents.get(caller.id), caller)) throw new Error('Caller is no longer the exact live Agent.');
    const membership = resolveMember(ctx, caller);
    if (!membership || membership.role !== 'lead' || !sameRef(membership.root, caller)) {
      throw new Error('Only the exact Team Lead in an active Agent Teamwork session can select a member model.');
    }
    return membership;
  }

  function readRoutePolicy(caller) {
    const parentRoute = parentRouteOf(caller);
    const service = ctx.get?.('subagentModelSelection');
    if (service && typeof service.allowedRoutes === 'function') {
      const allowed = service.allowedRoutes();
      if (allowed !== undefined) {
        return {
          status: 'allowed',
          explicitSelection: true,
          routes: allowed.map(r => ({ provider: r.provider, model: r.model })),
          ...(parentRoute ? { parentRoute } : {}),
          source: 'settings',
        };
      }
      return {
        status: 'disabled',
        explicitSelection: false,
        routes: parentRoute ? [parentRoute] : [],
        ...(parentRoute ? { parentRoute } : {}),
        source: 'parent-route',
        reason: 'subagentModelSelection is disabled in Host settings; only the parent route is permitted.',
      };
    }
    return {
      status: 'unconfigured',
      explicitSelection: false,
      routes: parentRoute ? [parentRoute] : [],
      ...(parentRoute ? { parentRoute } : {}),
      source: 'parent-route',
      reason: 'subagentModelSelection service is not mounted; only the parent route is permitted.',
    };
  }

  function assertAuthorized(caller, next) {
    const policy = readRoutePolicy(caller);
    if (policy.routes.some(r => r.provider === next.provider && r.model === next.model)) return policy;
    throw new Error(`Model selection "${next.provider}/${next.model}" is not authorized (${policy.status}): ${policy.reason ?? 'requested route is not in allowedModels'}`);
  }

  async function resolveTeammate(caller, target, signal) {
    const membership = requireLead(caller);
    const members = await listMembers(ctx, membership.id, signal);
    const member = members.find(row => row.role === 'teammate' && row.name === target);
    if (!member) throw new Error('Unknown teammate target. Use list_agents or team_roles(list).');
    if (member.status === 'failed' || member.status === 'provisioning') throw new Error('Cannot select a failed or provisioning member.');
    return { membership, member };
  }

  async function inspect(caller, target, signal) {
    signal.throwIfAborted();
    const found = await resolveTeammate(caller, target, signal);
    const child = ctx.agents.get(found.member.id);
    if (child) {
      const current = child.model?.current?.() ?? null;
      return { ...found, child, current: current ? selection(current) : null };
    }
    const query = ctx.get?.('sessionQuery');
    if (!query) throw new Error('Member is cold (not live); cold observation service is unavailable.');
    const observation = await query.observeSession(found.member.id, { signal, projectionMode: 'all' });
    try {
      signal.throwIfAborted();
      const view = observation.projections?.values?.modelSelection;
      if (!view || !Object.hasOwn(view, 'next')) throw new Error('Cold member modelSelection projection is unavailable.');
      const current = view.next ? selection(view.next) : null;
      return { ...found, child: null, current, asOfSeq: observation.cursor };
    } finally {
      observation[Symbol.dispose]();
    }
  }

  function operate(caller, args, signal) {
    const fields = ['action', 'target', 'expectedSelection', 'provider', 'model', 'reasoningEffort', 'wake'];
    object(args, fields, ['action', 'target']);
    id(args.target, 'target');
    if (!['status', 'routes', 'set'].includes(args.action)) throw new Error('action must be status, routes or set.');
    if (args.action !== 'set' && Object.keys(args).some(key => !['action', 'target'].includes(key))) {
      throw new Error('status/routes accept only action and target.');
    }
    if (args.action === 'set') {
      object(args, fields, ['provider', 'model']);
      if (Object.hasOwn(args, 'expectedSelection')) selection(args.expectedSelection);
      selection({
        provider: args.provider,
        model: args.model,
        ...(args.reasoningEffort === undefined ? {} : { reasoningEffort: args.reasoningEffort }),
      });
      if (args.wake !== undefined && typeof args.wake !== 'boolean') throw new Error('wake must be boolean.');
    }
    const request = structuredClone(args);
    const combined = AbortSignal.any([lifetime.signal, ...(signal ? [signal] : [])]);
    const work = async () => {
      if (request.action === 'routes') {
        const found = await resolveTeammate(caller, request.target, combined);
        const policy = readRoutePolicy(caller);
        return { ...policy, target: request.target, memberId: found.member.id, live: !!ctx.agents.get(found.member.id), writable: false };
      }
      if (request.action === 'status') {
        const start = await inspect(caller, request.target, combined);
        return {
          target: request.target,
          memberId: start.member.id,
          selection: start.current,
          live: !!start.child,
          ...(!start.child ? { asOfSeq: start.asOfSeq, requiresWake: false } : {}),
        };
      }
      const next = selection({
        provider: request.provider,
        model: request.model,
        ...(request.reasoningEffort === undefined ? {} : { reasoningEffort: request.reasoningEffort }),
      });
      assertAuthorized(caller, next);
      let start;
      if (Object.hasOwn(request, 'expectedSelection')) {
        start = await inspect(caller, request.target, combined);
        const expected = selection(request.expectedSelection);
        if (!equal(start.current, expected)) throw new Error('Model selection changed. Read status again before switching.');
      } else {
        start = await resolveTeammate(caller, request.target, combined);
      }
      const selected = await ctx.subagents.selectModel(start.member.id, next, { kind: 'ancestor', agent: caller }, combined);
      return {
        applied: true,
        saved: true,
        memberId: start.member.id,
        target: request.target,
        selection: selected,
        effective: 'next-unprepared-model-step',
        wokeMember: false,
        changedGlobalDefault: false,
        durability: 'flushed',
      };
    };
    const nextRun = chain.then(work);
    chain = nextRun.catch(() => {});
    return nextRun;
  }

  return {
    operate,
    close() {
      lifetime.abort(new Error('Team model control unloaded.'));
      return chain;
    },
  };
}

export const TEAM_MODEL_TOOL = {
  name: 'team_member_model',
  host: 'independent',
  description: 'Read or change an existing teammate model (live or cold, without waking) after the user requests it. Lead only; preserves context and global defaults.',
  parameters: {
    type: 'object',
    additionalProperties: false,
    required: ['action', 'target'],
    properties: {
      action: { type: 'string', enum: ['status', 'routes', 'set'] },
      target: { type: 'string', description: 'Immutable teammate target in this Team (from list_agents or team_roles).' },
      provider: { type: 'string', description: 'LLM provider ID; required for set.' },
      model: { type: 'string', description: 'Exact advertised model ID; required for set.' },
      reasoningEffort: { type: 'string', description: 'Explicit supported effort; omission means model default.' },
      wake: { type: 'boolean', description: 'Optional backward-compatibility flag; DSH 0.3.0 updates cold members without waking.' },
    },
  },
};
