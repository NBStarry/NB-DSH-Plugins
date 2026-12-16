import Schema from '@deepseek-ai/schemastery';
import { COORDINATOR_PROMPT, BALANCED_PROMPT, MEMBER_PROMPT } from './core.js';

// Unified single-row volatile configuration for @local/dsh-agent-team-fork.
// Updating these references takes effect live without restarting TeamBoard or
// dropping active watch streams.
export const Config = Schema.object({
  defaultTeamEnabled: Schema.boolean().default(true)
    .description('新建根会话（含普通分支）时默认自动开启「智能体团队协作」；不影响恢复的历史会话、已手动关闭的会话与子 Agent。').volatile(),
  unifiedBoardMessaging: Schema.boolean().default(true)
    .description('启用团队模式时将成员间消息统一收敛至共享团队看板（board_post），隐藏并拦截直接 send_message。不影响普通会话。').volatile(),
  managementEnabled: Schema.boolean().default(true)
    .description('启用团队管理扩展（可编辑成员角色、协调模式提示词、成员模型切换、失败上报与防阻塞守卫）。仅对启用「智能体团队协作」的会话生效。').volatile(),
  mode: Schema.union(['coordinator', 'balanced']).default('coordinator')
    .description('主会话工作模式：coordinator 默认协调并委派执行；balanced 按需委派。仅在启用「智能体团队协作」的会话中生效。').volatile(),
  coordinatorPrompt: Schema.string().max(12000).default(COORDINATOR_PROMPT)
    .description('默认协调模式的负责人提示词。仅应用于启用团队模式的 Lead，可编辑或恢复继承默认值。').volatile(),
  balancedPrompt: Schema.string().max(12000).default(BALANCED_PROMPT)
    .description('按需委派模式的负责人提示词。仅应用于启用团队模式的 Lead。').volatile(),
  memberPrompt: Schema.string().max(12000).default(MEMBER_PROMPT)
    .description('团队成员通用提示词。两个模式下都应用于启用团队模式的执行成员，不应用于 Lead。').volatile(),
});

const readField = (field, fallback) => (field && typeof field.get === 'function' ? field.get() : (field ?? fallback));

export function readBooleanConfig(config, key, fallback = true) {
  return Boolean(readField(config?.[key], fallback));
}

export function readPolicyConfig(config) {
  return {
    mode: readField(config?.mode, 'coordinator'),
    coordinatorPrompt: readField(config?.coordinatorPrompt, COORDINATOR_PROMPT),
    balancedPrompt: readField(config?.balancedPrompt, BALANCED_PROMPT),
    memberPrompt: readField(config?.memberPrompt, MEMBER_PROMPT),
  };
}
