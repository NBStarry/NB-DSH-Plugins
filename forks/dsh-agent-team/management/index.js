import { z } from 'zod';
import { isTeamEnabled, listMembers, resolveMember } from '../board/team-runtime.js';
import { createRoleManager, BLOCKED, policyFor, DENIAL } from './core.js';
import { Config, readPolicyConfig } from './config.js';
import { TEAM_MODEL_TOOL, createTeamModelManager } from './model.js';
import { classify, delegationState, guardDecision } from './hierarchy.js';
import { createCoordinationManager, coordinationBoundary } from './coordination.js';
import { createFailureReporter } from './failures.js';
export { Config } from './config.js';

const WAIT_POLICY = '不要调用 wait_agent 阻塞等待。用 list_agents 和 team_task_list 查看状态后继续独立工作；成员完成会以消息自动送达，确需等待时结束当前回合等待通知。';
const FAILURE_POLICY = '收到成员失败上报后，先向用户说明谁出错、错误原因及已知影响；不要静默忽略或只记日志，等待用户指示或按已有授权处理。用户询问团队状态时，若成员有 lastFailure，主动说明谁出错、错误原因及已知影响，不要只报 running/inactive。';
const TEAM_ONLY_TOOL_DENIAL = 'This Team management tool is only available when Agent Teamwork mode is enabled.';
const LEAD_ONLY_TOOL_DENIAL = 'Only the Team Lead in an active Agent Teamwork session may call this tool.';

const roleParameters = {
  type: 'object',
  additionalProperties: false,
  required: ['action'],
  properties: {
    action: { type: 'string', enum: ['list', 'update'] },
    target: { type: 'string', description: 'Immutable teammate target from list; required for update.' },
    expectedRevision: { type: 'integer', minimum: 0, description: 'Revision returned by list; required for update.' },
    displayName: { type: 'string', maxLength: 64, description: 'Editable display label; does not rename the message target.' },
    description: { type: 'string', maxLength: 200, description: 'New responsibility summary.' },
    instructions: { type: 'string', maxLength: 4000, description: 'Full replacement role instructions. Empty clears them. Takes effect on the next model request without waking the member.' },
  },
};

const roleRecordSchema = z.object({
  teamId: z.string(),
  target: z.string(),
  memberId: z.string(),
  displayName: z.string().min(1).max(64),
  description: z.string().max(200),
  instructions: z.string().max(4000),
  revision: z.number().int().min(1),
  updatedAt: z.number(),
}).strict();

/**
 * Mount the Team management subsystem inside the owning `fork-board` fiber.
 * Returns an idempotent async `dispose()` handle that cleanly unwinds all
 * management tools, guards, per-agent restrictions, prompts, commands,
 * listeners, and `local_team_roles` storage without disturbing `teamBoard`.
 */
export async function mountManagement(ctx, config = Config({})) {
  let closing = false;
  let disposed = false;
  let manager;
  const disposers = [];
  const restricted = new Map();
  const track = fn => { if (typeof fn === 'function') disposers.push(fn); };

  const clearRestriction = agent => {
    const dispose = restricted.get(agent);
    if (!dispose) return;
    restricted.delete(agent);
    try { dispose(); } catch { /* scope may already be closing */ }
  };

  let domain;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    closing = true;
    for (const agent of [...restricted.keys()]) clearRestriction(agent);
    for (const fn of disposers.splice(0).reverse()) {
      try { await fn(); } catch { /* best-effort unwind */ }
    }
    if (domain) {
      const target = domain;
      domain = undefined;
      try { await manager?.drain(); } finally { await target.close(); }
    }
  };

  try {
    domain = await ctx.storageDomain.open({
      name: 'local_team_roles',
      version: 1,
      layout: 'per-record',
      tables: { members: { valueSchema: roleRecordSchema } },
    });

    const coordination = createCoordinationManager(ctx, config);
    const failures = createFailureReporter(ctx);
    const modelManager = createTeamModelManager(ctx);
    track(() => failures.close());
    track(() => modelManager.close());

    manager = createRoleManager({
      resolveMember: agent => resolveMember(ctx, agent),
      listMembers: (rootId, signal) => listMembers(ctx, rootId, signal),
      table: domain.table('members'),
      capacity: agent => {
        try {
          const cap = ctx.subagents.capacityOf(agent);
          return { limit: cap.limit, activeTeammates: cap.running };
        } catch {
          return { limit: ctx.subagents.maxActiveSubagents ?? null };
        }
      },
    });

    async function hierarchyStatus(agent, signal) {
      if (classify(ctx, agent).kind !== 'root') throw new Error('Only the exact Team Lead can inspect hierarchy status.');
      const members = await listMembers(ctx, agent.id, signal);
      const rows = members.map(row => {
        const live = ctx.agents.get(row.id);
        const lastFailure = row.role === 'teammate' ? failures.snapshot(agent, row.id) : undefined;
        return {
          target: row.name,
          status: row.status,
          ...(row.parentId ? { parentId: row.parentId } : {}),
          ...(live ? delegationState(ctx, live) : { kind: 'unknown', depth: null, eligible: false }),
          ...(lastFailure ? { lastFailure } : {}),
        };
      });
      return {
        mode: readPolicyConfig(config).mode,
        boundary: coordinationBoundary,
        caller: delegationState(ctx, agent),
        members: rows,
      };
    }

    const jsonOutput = { schema: {}, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] };
    const leadOnlyTools = new Set(['team_coordination_mode', 'team_hierarchy_status', 'team_member_model']);
    const defs = new Map([
      ['team_roles', {
        name: 'team_roles',
        host: 'independent',
        description: 'Read editable Team member roles, or update an existing member’s display name, responsibility and instructions. Updates require the Lead and preserve conversation, model, permissions and immutable target. They do not wake the member.',
        parameters: roleParameters,
        output: jsonOutput,
        async execute(args, exec) {
          if (!exec.agent || !isTeamEnabled(ctx, exec.agent)) throw new Error(TEAM_ONLY_TOOL_DENIAL);
          return await manager.operate(exec.agent, args, exec.signal);
        },
      }],
      ['team_coordination_mode', {
        name: 'team_coordination_mode',
        host: 'independent',
        description: 'Read or change the profile-wide Lead coordination mode on explicit user request. Changes preserve custom prompts; Lead only.',
        parameters: {
          type: 'object',
          additionalProperties: false,
          required: ['action'],
          properties: {
            action: { type: 'string', enum: ['status', 'set'] },
            mode: { type: 'string', enum: ['coordinator', 'balanced'], description: 'Required for set.' },
            expectedMode: { type: 'string', enum: ['coordinator', 'balanced'], description: 'Current mode from status; required for set.' },
          },
        },
        output: jsonOutput,
        async execute(args, exec) {
          if (!exec.agent || classify(ctx, exec.agent).kind !== 'root') throw new Error(LEAD_ONLY_TOOL_DENIAL);
          return await coordination.operate(exec.agent, args, exec.signal);
        },
      }],
      ['team_hierarchy_status', {
        name: 'team_hierarchy_status',
        host: 'independent',
        description: 'Read hierarchy, Team status and this plugin run’s last observed member failure, if any. Lead only; does not change configuration or wake agents.',
        parameters: { type: 'object', additionalProperties: false, properties: {} },
        output: jsonOutput,
        isConcurrencySafe: () => true,
        async execute(_args, exec) {
          if (!exec.agent || classify(ctx, exec.agent).kind !== 'root') throw new Error(LEAD_ONLY_TOOL_DENIAL);
          return await hierarchyStatus(exec.agent, exec.signal);
        },
      }],
      [TEAM_MODEL_TOOL.name, {
        ...TEAM_MODEL_TOOL,
        output: jsonOutput,
        async execute(args, exec) {
          if (!exec.agent || classify(ctx, exec.agent).kind !== 'root') throw new Error(LEAD_ONLY_TOOL_DENIAL);
          return await modelManager.operate(exec.agent, args, exec.signal);
        },
      }],
    ]);

    const visibleFor = (toolName, scope) => {
      if (scope === undefined) return true;
      if (leadOnlyTools.has(toolName)) return classify(ctx, scope).kind === 'root';
      return isTeamEnabled(ctx, scope);
    };

    track(ctx.tools.include({
      get(toolName, scope) {
        const tool = defs.get(toolName);
        if (!tool) return undefined;
        return visibleFor(toolName, scope) ? tool : undefined;
      },
      getAll(scope) {
        if (scope === undefined) return [...defs.values()];
        return [...defs.values()].filter(tool => visibleFor(tool.name, scope));
      },
    }));

    track(ctx.tools.guard(exec => {
      const blocked = guardDecision(ctx, BLOCKED, DENIAL, exec);
      if (blocked !== undefined) return blocked;
      if (defs.has(exec.name)) {
        if (leadOnlyTools.has(exec.name) && classify(ctx, exec.agent).kind !== 'root') return LEAD_ONLY_TOOL_DENIAL;
        if (!isTeamEnabled(ctx, exec.agent)) return TEAM_ONLY_TOOL_DENIAL;
      }
      return undefined;
    }));

    const reconcileWaitRestriction = agent => {
      if (!agent || closing) return;
      if (isTeamEnabled(ctx, agent)) {
        if (restricted.has(agent)) return;
        try {
          const undo = agent.ctx?.tools?.restrict?.({ deny: [...BLOCKED] });
          if (typeof undo === 'function') restricted.set(agent, undo);
        } catch { /* guard still enforces wait_agent denial */ }
      } else {
        clearRestriction(agent);
      }
    };
    const reconcileAll = () => {
      for (const agent of ctx.agents.list()) reconcileWaitRestriction(agent);
    };

    track(ctx.on('session/event', (session, event) => {
      failures.observe(session, event);
      if (event?.type === 'team/mode') reconcileAll();
    }, { global: true }));
    track(ctx.on('agent/status', event => failures.status(event)));
    track(ctx.on('agent/created', ({ agent }) => { reconcileWaitRestriction(agent); }));
    track(ctx.on('subagent/start', ({ id }) => {
      const agent = ctx.agents.get(id);
      if (agent) reconcileWaitRestriction(agent);
    }));
    track(ctx.on('agent/disposed', ({ agent }) => {
      failures.disposeAgent(agent);
      clearRestriction(agent);
      reconcileAll();
    }));
    reconcileAll();

    track(ctx.systemPrompt.section({
      name: 'local:team-only',
      order: 970,
      interpolate: false,
      text: ({ agent } = {}) => {
        const member = resolveMember(ctx, agent);
        if (!member) return '';
        const kind = classify(ctx, agent).kind;
        return `${policyFor(readPolicyConfig(config), member.role, kind)}\n\n${WAIT_POLICY}${kind === 'root' ? `\n\n${FAILURE_POLICY}` : ''}`;
      },
    }));

    track(ctx.systemPrompt.context({
      name: 'local:team-role',
      order: 975,
      required: true,
      interpolate: false,
      text: ({ agent } = {}) => manager.context(agent),
    }));

    const commands = ctx.get?.('commands') ?? ctx.commands;
    if (commands && typeof commands.register === 'function') {
      track(commands.register({
        name: 'team-hierarchy',
        description: 'Read current hierarchy identities and live Team status (no changes).',
        async handler({ agent, signal }) {
          try {
            return { kind: 'success', text: JSON.stringify(await hierarchyStatus(agent, signal)) };
          } catch (error) { return { kind: 'error', text: error.message }; }
        },
      }));

      track(commands.register({
        name: 'team-roles',
        description: 'Read or edit persistent Team member role settings (JSON).',
        input: { hint: '{"action":"list"} or {"action":"update","target":"researcher","expectedRevision":0,"displayName":"调研员"}' },
        async handler({ agent, rawInput, signal }) {
          try {
            const value = await manager.operate(agent, rawInput.trim() ? JSON.parse(rawInput) : { action: 'list' }, signal);
            return { kind: 'success', text: JSON.stringify(value) };
          } catch (error) { return { kind: 'error', text: error.message }; }
        },
      }));

      track(commands.register({
        name: 'team-model',
        description: 'Inspect or change a teammate model (live or cold, without waking).',
        input: { hint: '{"action":"status","target":"reviewer"} or {"action":"set","target":"reviewer","provider":"...","model":"..."}' },
        async handler({ agent, rawInput, signal }) {
          try {
            const result = await modelManager.operate(agent, JSON.parse(rawInput), signal);
            return { kind: result.saved === false || result.error ? 'error' : 'success', text: JSON.stringify(result) };
          } catch (error) { return { kind: 'error', text: error.message }; }
        },
      }));
    }

    return { dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}
