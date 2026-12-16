// Unified configuration page for @local/dsh-agent-team-fork#fork-board (DSH 0.3.0 single-row bundle).
import * as R from 'react';
const h = R.createElement;

const zh = {
  save: '保存设定',
  saving: '正在保存…',
  policySummary: '新会话的团队默认设置、讨论区通信、团队管理与协作提示词',
  policyTogglesHeading: '核心功能开关',
  policyPromptsHeading: '协作模式与提示词',
  defaultTeamEnabled: '新建会话默认开启团队',
  defaultTeamEnabledDesc: '仅对新建根会话和普通分支生效。保留手动开启或关闭的选择，不影响恢复的历史会话或子 Agent。',
  unifiedBoardMessaging: '讨论区统一通信（隐藏私发 send_message）',
  unifiedBoardMessagingDesc: '启用团队协作时，将成员间通信统一路由至共享讨论区（board_post），并隐藏直接私发工具 send_message。关闭后允许同时使用 send_message。',
  managementEnabled: '启用团队管理、角色设定与协作提示词',
  managementEnabledDesc: '启用团队角色管理（team_roles）、协作模式提示词、成员模型切换（team_member_model）与异常汇报。关闭后不影响新会话默认设置、团队看板与视觉进展。',
  managementDisabledNote: '团队管理当前已关闭；下方协作模式与提示词设定将在重新开启后生效。',
  policyMode: '主会话工作模式',
  coordinator: '默认团队执行（主会话负责协调）',
  balanced: '按需委派（主会话也直接执行）',
  coordinatorPrompt: '默认协调模式 · 负责人提示词',
  balancedPrompt: '按需委派模式 · 负责人提示词',
  memberPrompt: '团队成员通用提示词',
  policyHint: '负责人和执行成员分别使用自己的提示词，避免互相转交任务。提示词保存后在下一次模型步骤生效，不唤醒成员，不清空会话。',
  policyGuard: '除新会话默认设置外，其余设置仅在启用「智能体团队协作」的会话中生效。成员深度与并发上限由内置子智能体设置控制。',
  policyReset: '全部恢复继承默认值',
  policyDiscard: '放弃本页修改',
  policyUnavailable: '配置尚未加载或插件未启用。',
  policyConflict: '配置已在其他页面更改；请放弃本页修改后重新编辑。',
  policyFailed: '保存未被接受，修改已保留。',
  policySaved: '设置已保存。',
};

const en = {
  save: 'Save settings',
  saving: 'Saving…',
  policySummary: 'Team defaults for new sessions, board messaging, team management, and coordination prompts',
  policyTogglesHeading: 'Feature switches',
  policyPromptsHeading: 'Coordination mode & prompts',
  defaultTeamEnabled: 'Enable Agent Teamwork by default for new sessions',
  defaultTeamEnabledDesc: 'Applies to new root sessions and ordinary forks only. Resumed sessions, explicit on or off choices, and subagents are unaffected.',
  unifiedBoardMessaging: 'Unified Swarm Board messaging',
  unifiedBoardMessagingDesc: 'Route Team-mode inter-agent messages through the shared Discussion Board (board_post) and hide direct send_message. Turn off to allow direct send_message alongside the Board.',
  managementEnabled: 'Enable team management, roles & coordination prompts',
  managementEnabledDesc: 'Enable team roles (team_roles), coordination prompts, member model switching (team_member_model), and failure reporting. Turning this off does not change new session defaults, the Team Board, or Visual Progress.',
  managementDisabledNote: 'Team management is currently turned off; the mode and prompt settings below take effect once re-enabled.',
  policyMode: 'Main conversation mode',
  coordinator: 'Team executes by default; main conversation coordinates',
  balanced: 'Delegate as needed; main conversation may execute',
  coordinatorPrompt: 'Coordinator mode · Lead prompt',
  balancedPrompt: 'On-demand mode · Lead prompt',
  memberPrompt: 'Shared teammate prompt',
  policyHint: 'Leads and teammates receive distinct prompts to avoid delegation loops. Saved prompts apply on the next model step without waking members or clearing conversations.',
  policyGuard: 'Except for the new session default, these settings apply only when Agent Teamwork is enabled. Nesting depth and concurrency limits follow the built-in Subagent settings.',
  policyReset: 'Restore all inherited defaults',
  policyDiscard: 'Discard page edits',
  policyUnavailable: 'Configuration has not loaded or the plugin is disabled.',
  policyConflict: 'Settings changed elsewhere. Discard these edits and edit again.',
  policyFailed: 'Save was not accepted; your edits were kept.',
  policySaved: 'Settings saved.',
};

const booleanKeys = new Set(['defaultTeamEnabled', 'unifiedBoardMessaging', 'managementEnabled']);
const policyKeys = [...booleanKeys, 'mode', 'coordinatorPrompt', 'balancedPrompt', 'memberPrompt'];

const policyCss = `
.local-team-policy{font:inherit;color:var(--dsw-alias-label-primary);max-width:760px}
.local-team-policy p{margin:0 0 12px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.local-team-policy h3{margin:20px 0 10px;font-size:13px;font-weight:600;line-height:20px;color:var(--dsw-alias-label-primary)}
.local-team-policy .ltp-card{display:flex;flex-direction:column;border:.5px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-1);overflow:hidden}
.local-team-policy .ltp-toggle{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;padding:12px 14px;cursor:pointer;margin:0}
.local-team-policy .ltp-toggle+.ltp-toggle{border-top:.5px solid var(--dsw-alias-border-l2)}
.local-team-policy .ltp-toggle-text{display:flex;flex-direction:column;gap:3px;min-width:0}
.local-team-policy .ltp-toggle-title{font-size:13px;font-weight:500;line-height:19px;color:var(--dsw-alias-label-primary)}
.local-team-policy .ltp-toggle-desc{font-size:12px;line-height:17px;color:var(--dsw-alias-label-secondary)}
.local-team-policy .ltp-switch{flex:none;width:16px;height:16px;margin:2px 0 0;accent-color:var(--dsw-alias-state-business-primary);cursor:pointer}
.local-team-policy .ltp-switch:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.local-team-policy .ltp-note{margin:10px 0 4px;padding:8px 11px;border-radius:8px;background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.local-team-policy .ltp-field{display:grid;gap:6px;margin-top:16px;font-size:13px;font-weight:500;line-height:20px;color:var(--dsw-alias-label-primary)}
.local-team-policy select,.local-team-policy textarea{box-sizing:border-box;width:100%;min-width:0;border:.5px solid var(--dsw-alias-border-l3,var(--dsw-alias-border-l2));border-radius:10px;background:var(--dsw-specific-input-major,var(--dsw-alias-bg-layer-1));color:var(--dsw-alias-label-primary);font:inherit;font-weight:400;padding:8px 10px;outline:none}
.local-team-policy select{height:36px;padding:0 10px}
.local-team-policy textarea{min-height:152px;resize:vertical;line-height:21px}
.local-team-policy select:focus,.local-team-policy textarea:focus{border-color:var(--dsw-alias-state-business-primary);box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-alias-state-business-primary) 16%,transparent)}
.local-team-policy footer{display:flex;justify-content:flex-end;flex-wrap:wrap;gap:8px;margin-top:20px}
.local-team-policy button{height:34px;padding:0 14px;border:0;border-radius:10px;background:transparent;color:inherit;font:inherit;font-size:13px;font-weight:500;cursor:pointer}
.local-team-policy button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-1))}
.local-team-policy button[type=submit]{background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-brand-primary));color:var(--dsw-alias-label-primary-foreground,var(--dsw-alias-bg-base))}
.local-team-policy button[type=submit]:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover,var(--dsw-alias-brand-primary))}
.local-team-policy button:disabled,.local-team-policy fieldset:disabled{opacity:.5;cursor:default}
.local-team-policy button:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.local-team-policy [role=alert]{color:var(--dsw-alias-state-error-primary)}
.local-team-policy [role=status]{color:var(--dsw-alias-state-success-primary)}
`;

function fieldValue(source, key) {
  if (booleanKeys.has(key)) return source?.[key] !== false;
  return source?.[key];
}

function PolicyConfig({ view, form, t }) {
  if (view === 'summary') return h('span', null, t('policySummary'));
  return h(PolicyEditor, { form, t });
}

function PolicyEditor({ form, t }) {
  const [edits, setEdits] = R.useState(null);
  const [busy, setBusy] = R.useState(false);
  const [error, setError] = R.useState('');
  const [saved, setSaved] = R.useState(false);
  const state = form?.state;
  if (state?.status !== 'ready' || !state.value) return h('p', null, t('policyUnavailable'));
  const values = edits?.value ?? state.value;
  const conflict = edits !== null && edits.revision !== state.revision;
  const changedKeys = edits ? policyKeys.filter(key => fieldValue(edits.value, key) !== fieldValue(state.value, key)) : [];
  const hasChanges = changedKeys.length > 0;
  const unifiedOn = fieldValue(values, 'unifiedBoardMessaging');
  const managementOn = fieldValue(values, 'managementEnabled');

  const change = (key, value) => {
    setEdits(old => {
      const next = { ...(old?.value ?? state.value), [key]: value };
      const dirty = policyKeys.some(k => fieldValue(next, k) !== fieldValue(state.value, k));
      return dirty ? { value: next, revision: old?.revision ?? state.revision } : null;
    });
    setSaved(false);
    setError('');
  };

  const submit = async reset => {
    if (busy || !state.writable || (!reset && (!hasChanges || conflict))) return;
    setBusy(true);
    setSaved(false);
    setError('');
    try {
      const ops = (reset ? policyKeys : changedKeys)
        .map(key => reset ? { op: 'unset', path: [key] } : { op: 'set', path: [key], value: fieldValue(edits.value, key) });
      if (!ops.length) { setEdits(null); return; }
      const accepted = await form.mutate(ops, reset ? state.revision : edits.revision);
      if (!accepted) { setError(t('policyFailed')); return; }
      setEdits(null);
      setSaved(true);
    } catch (e) { setError(e.message || t('policyFailed')); }
    finally { setBusy(false); }
  };

  const leadField = values.mode === 'coordinator' ? 'coordinatorPrompt' : 'balancedPrompt';
  return h('form', { className: 'local-team-policy', onSubmit: e => { e.preventDefault(); submit(false); } },
    h('style', null, policyCss),
    h('p', null, t('policyHint')),
    h('p', null, t('policyGuard')),
    conflict && h('p', { role: 'alert' }, t('policyConflict')),
    error && h('p', { role: 'alert' }, error),
    saved && h('p', { role: 'status' }, t('policySaved')),
    h('fieldset', { disabled: busy || !state.writable, style: { padding: 0, border: 0, margin: 0 } },
      h('h3', null, t('policyTogglesHeading')),
      h('div', { className: 'ltp-card' },
        h('label', { className: 'ltp-toggle' },
          h('span', { className: 'ltp-toggle-text' },
            h('span', { className: 'ltp-toggle-title' }, t('defaultTeamEnabled')),
            h('span', { className: 'ltp-toggle-desc' }, t('defaultTeamEnabledDesc'))),
          h('input', {
            type: 'checkbox', role: 'switch', className: 'ltp-switch',
            checked: fieldValue(values, 'defaultTeamEnabled'),
            onChange: e => change('defaultTeamEnabled', e.target.checked),
          })),
        h('label', { className: 'ltp-toggle' },
          h('span', { className: 'ltp-toggle-text' },
            h('span', { className: 'ltp-toggle-title' }, t('unifiedBoardMessaging')),
            h('span', { className: 'ltp-toggle-desc' }, t('unifiedBoardMessagingDesc'))),
          h('input', {
            type: 'checkbox', role: 'switch', className: 'ltp-switch',
            checked: unifiedOn,
            onChange: e => change('unifiedBoardMessaging', e.target.checked),
          })),
        h('label', { className: 'ltp-toggle' },
          h('span', { className: 'ltp-toggle-text' },
            h('span', { className: 'ltp-toggle-title' }, t('managementEnabled')),
            h('span', { className: 'ltp-toggle-desc' }, t('managementEnabledDesc'))),
          h('input', {
            type: 'checkbox', role: 'switch', className: 'ltp-switch',
            checked: managementOn,
            onChange: e => change('managementEnabled', e.target.checked),
          }))),
      h('h3', null, t('policyPromptsHeading')),
      !managementOn && h('p', { className: 'ltp-note' }, t('managementDisabledNote')),
      h('fieldset', { disabled: !managementOn, style: { padding: 0, border: 0, margin: 0 } },
        h('label', { className: 'ltp-field' }, t('policyMode'),
          h('select', { value: values.mode ?? 'coordinator', disabled: !managementOn, onChange: e => change('mode', e.target.value) },
            h('option', { value: 'coordinator' }, t('coordinator')),
            h('option', { value: 'balanced' }, t('balanced')))),
        h('label', { className: 'ltp-field' }, t(leadField),
          h('textarea', { value: values[leadField] ?? '', maxLength: 12000, rows: 8, disabled: !managementOn, onChange: e => change(leadField, e.target.value) })),
        h('label', { className: 'ltp-field' }, t('memberPrompt'),
          h('textarea', { value: values.memberPrompt ?? '', maxLength: 12000, rows: 6, disabled: !managementOn, onChange: e => change('memberPrompt', e.target.value) }))),
      h('footer', null,
        h('button', { type: 'button', disabled: hasChanges, onClick: () => submit(true) }, t('policyReset')),
        h('button', { type: 'button', disabled: !hasChanges, onClick: () => { setEdits(null); setError(''); setSaved(false); } }, t('policyDiscard')),
        h('button', { type: 'submit', disabled: !hasChanges || conflict }, t(busy ? 'saving' : 'save')))));
}

export { PolicyConfig, zh as managementZh, en as managementEn };
