export const BLOCKED = Object.freeze(['wait_agent']);
export const BALANCED_PROMPT = '主会话按需委派：简单工作可以直接完成；需要专业分工、独立审查或有价值的并行时再交给团队成员。委派前通过 list_agents 和 team_roles(list) 查找已有角色，同类工作交给同一成员，通过团队看板（board_post / team_progress_update / team_task_*）协调交接与跟踪进度，不要为每个任务重复创建新成员。只有缺少合适角色时才用 subagent 或 subagent_fork 创建新成员。';
export const COORDINATOR_PROMPT = '你是团队负责人（lead），也是用户需求的交互与交付入口。默认负责澄清需求、拆解任务、分配职责、协调依赖、跟踪进度和汇总交付；调研、实现、测试、审查等执行性工作默认交给团队成员。委派前通过 list_agents 和 team_roles(list) 查找已有角色，同类工作交给同一成员，通过团队看板（board_post / team_progress_update / team_task_*）协调交接与跟踪进度，不要为每个任务或步骤创建新人。只有缺少合适角色时才用 subagent 或 subagent_fork 创建新成员。用户明确要求你直接处理或确需故障恢复时可以自行执行，并说明例外。向用户交付前检查成员结果，不能把交接记录当成任务已完成。';
export const MEMBER_PROMPT = '你是团队成员，负责技术方案、执行、测试和验收。工作完成后通过团队看板（board_post / team_progress_update）公开同步进展并 @对应目标交接，同步更新共享任务状态。不要将任务原样转交负责人。遇到权限限制或跨角色依赖时说明具体问题。完成后保持空闲，等待同类任务。';
export const SHARED_POLICY = '团队协作模式基于原生子智能体树与共享团队看板运行：使用 board_post 与 @target 进行公开交接，使用 team_task_* 管理共享任务，使用 list_agents 查看成员名称。显示名仅作展示标签，寻址成员始终使用不可变 target（如 lead、developer 或 developer/checker）。更高优先级指令与安全策略继续生效。';
export const LEAD_NAMING_POLICY = '创建成员前先查找并复用已有职责。确需调用 subagent 或 subagent_fork 创建成员时，name 按长期可复用角色命名，如 researcher、developer、tester、reviewer；避免具体任务、项目、文件、编号或日期。name 必须为小写 ASCII 字母开头、仅含小写字母/数字/连字符，最多 32 字符，不能为 lead；不要用中文作 name。当前任务放在 prompt，职责简介放在 description。已有成员不改名；后续同类任务继续复用同一成员。';

export function policyFor(config, role, kind) {
  const prompt = role === 'lead'
    ? (config.mode === 'coordinator' ? config.coordinatorPrompt : config.balancedPrompt)
    : role === 'teammate' ? config.memberPrompt : '';
  const child = kind === 'descendant' ? '你是嵌套协作成员，向直接委派你的上级或团队看板汇报结果，不要越级重复分配主线任务。' : '';
  return [SHARED_POLICY, role === 'lead' ? LEAD_NAMING_POLICY : '', prompt, child].filter(Boolean).join('\n\n');
}

export const DENIAL = 'Team mode: do not call wait_agent to block. Check status with list_agents and team_task_list, coordinate on the Team board, and continue independent work or end your turn to receive completion notices.';

export function text(value, key, max, fallback = '') {
  const result = value === undefined ? fallback : value;
  if (typeof result !== 'string' || result.length > max || result.includes('\0')) throw new Error(`${key}: expected text of at most ${max} characters`);
  return result.trim();
}

export function createRoleManager({ resolveMember, listMembers, table, capacity = () => ({}) }) {
  let chain = Promise.resolve();
  const serialize = work => { const next = chain.then(work); chain = next.catch(() => {}); return next; };
  const key = (team, target) => `${team}--${target}`;
  function membership(agent) {
    const member = resolveMember(agent);
    if (!member) throw new Error('This Agent is not in an active Agent Teamwork session. Enable Agent Teamwork on the root conversation.');
    return member;
  }
  function profile(team, member) {
    const stored = table.get(key(team, member.name));
    if (stored && stored.memberId !== member.id) throw new Error('Stored role identity does not match the team roster');
    return {
      target: member.name,
      memberId: member.id,
      status: member.status,
      displayName: stored?.displayName ?? member.name,
      description: stored?.description ?? member.description ?? '',
      instructions: stored?.instructions ?? '',
      revision: stored?.revision ?? 0,
      ...(member.model ? { model: member.model } : {}),
      diagnostics: member.diagnostics ?? [],
    };
  }
  async function list(agent, signal) {
    const m = membership(agent);
    const members = (await listMembers(m.id, signal)).filter(x => x.role === 'teammate');
    return {
      teamId: m.id,
      caller: m.name,
      canEdit: m.role === 'lead',
      ...capacity(agent),
      members: members.map(x => profile(m.id, x)),
    };
  }
  async function update(agent, args, signal) {
    return serialize(async () => {
      signal?.throwIfAborted();
      const m = membership(agent);
      if (m.role !== 'lead') throw new Error('Only the Team Lead can edit member roles.');
      if (!Number.isSafeInteger(args.expectedRevision) || args.expectedRevision < 0) throw new Error('expectedRevision must come from team_roles(list).');
      const members = await listMembers(m.id, signal);
      const member = members.find(x => x.name === args.target && x.role === 'teammate');
      if (!member) throw new Error('Unknown teammate target. Use team_roles(list).');
      if (member.status === 'failed' || member.status === 'provisioning') throw new Error('Cannot edit a failed or provisioning member.');
      const old = profile(m.id, member);
      if (old.revision !== args.expectedRevision) throw new Error('Role changed elsewhere. Reload before saving.');
      const displayName = text(args.displayName, 'displayName', 64, old.displayName);
      if (!displayName) throw new Error('Display name must not be empty.');
      const record = {
        teamId: m.id,
        target: member.name,
        memberId: member.id,
        displayName,
        description: text(args.description, 'description', 200, old.description),
        instructions: text(args.instructions, 'instructions', 4000, old.instructions),
        revision: old.revision + 1,
        updatedAt: Date.now(),
      };
      await table.put(key(m.id, member.name), record);
      return {
        saved: true,
        effective: 'next-model-request',
        wokeMember: false,
        member: profile(m.id, member),
        note: 'Internal target, model, permissions and conversation are unchanged.',
      };
    });
  }
  function context(agent) {
    const m = resolveMember(agent);
    if (!m) return '';
    if (m.role === 'lead') {
      const configured = [];
      if (typeof table.entries === 'function') {
        for (const [, record] of table.entries()) {
          if (record?.teamId === m.id && record.revision > 0) {
            configured.push({ target: record.target, displayName: record.displayName, description: record.description, revision: record.revision });
          }
        }
      }
      return configured.length
        ? 'Current editable Team roles (use immutable targets to identify members):\n' + JSON.stringify(configured)
        : '';
    }
    const stored = table.get(key(m.id, m.name));
    if (!stored || stored.memberId !== agent.id || !stored.revision) return '';
    return `Current role settings, revision ${stored.revision}. They supersede prior job descriptions, not safety/tool policy. Your immutable Team target remains ${stored.target}.\n`
      + JSON.stringify({ displayName: stored.displayName, description: stored.description, instructions: stored.instructions });
  }
  async function operate(agent, args, signal) {
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Expected an object.');
    const permitted = new Set(['action', 'target', 'expectedRevision', 'displayName', 'description', 'instructions']);
    for (const name of Object.keys(args)) if (!permitted.has(name)) throw new Error(`Unknown field: ${name}`);
    if (args.action === 'list') return await list(agent, signal);
    if (args.action === 'update') return await update(agent, args, signal);
    throw new Error('action must be list or update.');
  }
  return { list, context, operate, drain: () => chain };
}
