import { createElement as h, useRef, useState } from 'react';

const ns = 'codex-settings';
const flags = ['fastDefaultForNewSessions', 'fastInheritSubagents', 'overloadRetry'];
const timeout = 'accountsFirstSnapshotTimeoutMs';
const zh = {
  fastDefaultForNewSessions: '新建空白根会话默认开启 Fast', defaultHint: '仅对 Codex 请求生效，优先处理可能额外消耗额度。',
  fastInheritSubagents: '子代理和团队成员继承 Fast', inheritHint: '跟随根会话实时切换，除非成员已有单独设置。',
  overloadRetry: '识别可重试的 Codex 瞬态错误', retryHint: '只标记特定过载和 WebSocket 错误，重试次数由宿主决定。',
  accountsFirstSnapshotTimeoutMs: '账号首次加载超时（毫秒）', timeoutHint: '下次加载时生效，范围 1–120000。',
  save: '保存', saved: '已保存', pending: '正在保存…', cancel: '撤销更改', unavailable: '当前无法编辑插件设置。',
  error: '未保存。请撤销更改，核对最新设置后重试。', title: 'Codex 设置',
};
const en = {
  fastDefaultForNewSessions: 'Default to Fast in new blank sessions', defaultHint: 'Priority processing applies to Codex only and may use extra credits.',
  fastInheritSubagents: 'Share Fast with subagents and teammates', inheritHint: 'Follow the root session unless a member has an explicit selection.',
  overloadRetry: 'Classify transient Codex failures', retryHint: 'Only exact overload and WebSocket failures are included. Host retry limits still apply.',
  accountsFirstSnapshotTimeoutMs: 'First account snapshot timeout (ms)', timeoutHint: 'Applies on the next load. Enter 1–120000.',
  save: 'Save', saved: 'Saved', pending: 'Saving…', cancel: 'Discard changes', unavailable: 'Settings are unavailable for editing.',
  error: 'Not saved. Discard changes and review the latest settings before retrying.', title: 'Codex settings',
};

const css = `
.codex-settings label{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:16px 0;border-bottom:1px solid var(--dsw-alias-border-l3);font-size:14px;font-weight:500}
.codex-settings small{display:block;margin-top:4px;color:var(--dsw-alias-label-secondary);font-size:12px;font-weight:400}
.codex-settings input[type=checkbox]{appearance:auto;width:18px;height:18px;accent-color:var(--dsw-alias-state-business-primary);cursor:pointer}
.codex-settings input[type=number],.codex-settings button{font:inherit;color:inherit;border:1px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-module-platform);border-radius:7px;padding:6px 12px}
.codex-settings input[type=number]{width:100px;min-width:78px}
.codex-settings footer{display:flex;align-items:center;flex-wrap:wrap;gap:12px;margin:20px 0;font-size:13px}
.codex-settings button{cursor:pointer}
.codex-settings button[type=submit]{background:var(--dsw-alias-label-primary);color:var(--dsw-alias-bg-module-platform)}
.codex-settings :disabled{opacity:.55;cursor:default}
`;

function Settings({ view, form, t }) {
  const [draft, setDraft] = useState(null);
  const [status, setStatus] = useState('');
  const saving = useRef(false);
  if (view !== 'page') return null;
  if (!form?.state.value) return h('p', null, t('unavailable'));
  const current = draft ?? form.state;
  const disabled = !form.state.writable || status === 'pending';
  const ops = [...flags, timeout].flatMap(key => {
    const value = current.value[key];
    return value === form.state.value[key] ? [] : [{ op: 'set', path: [key], value }];
  });
  const field = (name, hint) => {
    const numeric = name === timeout;
    return h('label', { key: name },
      h('span', null, t(name), h('small', null, t(hint))),
      h('input', { name, disabled, 'aria-label': t(name),
        ...numeric ? { type: 'number', min: 1, max: 120000, step: 1, required: true, value: current.value[name] }
          : { type: 'checkbox', checked: current.value[name] },
        onChange({ target }) {
          const input = numeric ? (target.value === '' ? '' : target.valueAsNumber) : target.checked;
          setDraft({ revision: current.revision, value: { ...current.value, [name]: input } });
          setStatus('');
        },
      }));
  };
  async function submit(event) {
    event.preventDefault();
    if (disabled || saving.current || !ops.length || !event.currentTarget.reportValidity()) return;
    saving.current = true;
    setStatus('pending');
    try {
      const accepted = await form.mutate(ops, current.revision);
      if (accepted) setDraft(null);
      setStatus(accepted ? 'saved' : 'error');
    } catch (_error) {
      setStatus('error');
    } finally {
      saving.current = false;
    }
  }
  return h('form', { className: 'codex-settings', 'aria-label': t('title'), onSubmit: submit },
    h('style', null, css),
    field(flags[0], 'defaultHint'), field(flags[1], 'inheritHint'), field(flags[2], 'retryHint'), field(timeout, 'timeoutHint'),
    h('footer', null,
      h('button', { type: 'submit', disabled: disabled || !ops.length }, t('save')),
      draft && h('button', { type: 'button', disabled, onClick() { setDraft(null); setStatus(''); } }, t('cancel')),
      h('span', { role: 'status' }, !form.state.writable ? t('unavailable') : status && t(status))));
}

export function registerSettings(ctx) {
  ctx.effect(() => ctx.locale.register(ns, { zh, en }));
  ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
    name: 'plugins.row.config', key: '@nbstarry/dsh-codex#nbstarry-codex', locale: ns,
  }, Settings));
}
