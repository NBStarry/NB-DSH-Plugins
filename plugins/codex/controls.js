import * as React from 'react';

export const inject = ['slots', 'locale', 'sessions', 'remote', 'remote.commands', 'modelDirectories'];

const h = React.createElement;
const ns = 'codex-controls';
const slot = 'conversation.input.right';

const zh = {
  fast: 'Fast',
  fastOn: 'Codex Fast：已开启（点击关闭）',
  fastOff: 'Codex Fast：已关闭（点击开启）',
  priority: '使用 Codex 优先处理，可能产生额外用量费用。',
  inherit: '子代理会继承 Fast 设置。',
  separate: '子代理不会继承 Fast 设置。',
  persistent: '持续',
  persistentOn: 'Codex 持续模式：已开启（点击关闭）',
  persistentOff: 'Codex 持续模式：已关闭（点击开启）',
  deadline: '当前截止',
  busy: '切换中…',
  failed: '切换失败',
  unavailable: '命令不可用',
  malformed: '返回格式无效',
};

const en = {
  fast: 'Fast',
  fastOn: 'Codex Fast: ON (click to turn off)',
  fastOff: 'Codex Fast: OFF (click to turn on)',
  priority: 'Use Codex priority processing. Additional usage costs may apply.',
  inherit: 'Subagents inherit the Fast setting.',
  separate: 'Subagents do not inherit the Fast setting.',
  persistent: 'Persistent',
  persistentOn: 'Codex Persistent Mode: ON (click to turn off)',
  persistentOff: 'Codex Persistent Mode: OFF (click to turn on)',
  deadline: 'Deadline',
  busy: 'Updating…',
  failed: 'Toggle failed',
  unavailable: 'Command unavailable',
  malformed: 'Invalid response',
};

const css = [
  '.codex-toggle{display:inline-flex;align-items:center;gap:5px;height:28px;padding:0 8px;border-radius:var(--dsw-radius-sm,6px);border:1px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary);font-size:12px;font-weight:500;line-height:18px;cursor:pointer;outline:none;white-space:nowrap;user-select:none;transition:background .12s ease,color .12s ease,border-color .12s ease}',
  '.codex-toggle:focus-visible{box-shadow:0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary))}',
  '@media (hover:hover){.codex-toggle:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}}',
  '.codex-toggle:disabled{opacity:.6;cursor:wait}',
  '.codex-toggle[data-active="true"]{color:var(--dsw-alias-state-business-primary);background:var(--dsw-alias-interactive-bg-hover);background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 12%,transparent);border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 32%,transparent)}',
  '@media (hover:hover){.codex-toggle[data-active="true"]:hover:not(:disabled){background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 18%,transparent)}}',
  '.codex-toggle[data-error="true"]{color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary)}',
  '.codex-toggle-icon{flex:none;display:block}',
  '@media (max-width:640px){.codex-toggle-label{display:none}.codex-toggle{padding:0 6px}}',
  '@media (prefers-reduced-motion:reduce){.codex-toggle{transition:none}}',
].join('\n');

function parseCommandPayload(response, mode, t) {
  if (!response?.ok) throw new Error(response?.error?.message || t('failed'));
  const result = response.value?.result;
  if (!result) throw new Error(t('unavailable'));
  if (result.kind === 'error') throw new Error(result.text || t('failed'));
  let payload;
  try {
    payload = JSON.parse(result.text);
  } catch {
    throw new Error(t('malformed'));
  }
  const enabled = payload?.state?.enabled;
  if (payload?.ok !== true || (typeof enabled !== 'boolean' && !(mode === 'fast' && enabled === null))) {
    throw new Error(t('malformed'));
  }
  return payload.state;
}

function Toggle({ mode, projection, execute, t, inherit }) {
  const fast = mode === 'fast';
  const [fallback, setFallback] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const probe = React.useRef(null);
  const pending = React.useRef(null);
  const missing = projection == null;

  React.useEffect(() => {
    if (!missing || pending.current) return;
    const controller = new AbortController();
    probe.current = controller;
    execute(mode, 'status', controller.signal, t).then(state => {
      if (!controller.signal.aborted) setFallback(state);
    }).catch(() => { /* A missing projection can still arrive from the session feed. */ });
    return () => controller.abort();
  }, [missing, mode, execute, t]);
  React.useEffect(() => () => pending.current?.abort(), []);

  const state = projection ?? fallback;
  const enabled = state?.enabled === true;
  let title = t(mode + (enabled ? 'On' : 'Off'));
  if (fast) {
    title += `
${t('priority')} ${t(inherit ? 'inherit' : 'separate')}`;
  } else if (enabled && Number.isFinite(state.deadlineAt)) {
    const utc = new Date(state.deadlineAt).toISOString().slice(0, 16).replace('T', ' ');
    title += ` · ${t('deadline')}: ${utc} UTC`;
  }
  if (error) title += ` (${error})`;
  if (busy) title = `${t(mode)} · ${t('busy')}`;

  async function onToggle() {
    if (pending.current) return;
    probe.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError('');
    try {
      const next = await execute(mode, enabled ? 'off' : 'on', controller.signal, t);
      if (!controller.signal.aborted) setFallback(next);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause?.message || t('failed'));
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return h('button', {
    type: 'button',
    className: 'codex-toggle',
    'data-testid': `codex-${mode}-toggle`,
    'data-active': String(enabled),
    'data-error': String(Boolean(error)),
    'aria-pressed': enabled,
    'aria-busy': busy,
    'aria-label': title,
    title,
    disabled: busy,
    onClick: onToggle,
  },
  h('svg', {
    className: 'codex-toggle-icon', width: 15, height: 15, viewBox: '0 0 24 24',
    fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round',
    strokeLinejoin: 'round', 'aria-hidden': true,
  }, h('path', {
    d: fast
      ? 'M14 2 4 14h7l-1 8 10-12h-7z'
      : 'M18.178 8c5.096 0 5.096 8 0 8-5.095 0-7.133-8-12.739-8-4.585 0-4.585 8 0 8 5.606 0 7.644-8 12.74-8z',
  })),
  h('span', { className: 'codex-toggle-label' }, t(mode)));
}

function useValue({ useProjection, useSessions, sessionId }, key) {
  const direct = useProjection(key);
  const cached = useSessions(s => s.projectionsBySession[sessionId]?.values[key]);
  return direct === undefined ? cached : direct;
}

function Controls(props) {
  const { sessionId, isRoot, useDirectory, useInherit, load, execute, t } = props;
  const inherit = useInherit(value => value ?? true);
  const persistent = useValue(props, 'codexPersistent');
  const fast = useValue(props, 'codexFast');
  const subagent = useValue(props, 'subagent');
  const model = useValue(props, 'modelSelection');
  const selection = useDirectory(s => s.current) ?? model?.next;
  // Team members are continuable subagents. Team mode alone does not exclude the lead.
  const root = sessionId && isRoot && !subagent && !persistent?.isSubagent && persistent?.eligible !== false;
  React.useEffect(() => {
    if (root) load();
  }, [root, load]);
  if (!root || selection?.provider !== 'openai-codex') return null;

  return h(React.Fragment, null,
    h('style', null, css),
    h(Toggle, { key: `fast:${sessionId}`, mode: 'fast', projection: fast, execute, t, inherit }),
    selection.model === 'gpt-6.3-astra' && h(Toggle, {
      key: `persistent:${sessionId}`, mode: 'persistent', projection: persistent, execute, t,
    }));
}

function fixed(value) {
  return { getSnapshot: () => value, subscribe: () => () => {} };
}

export function apply(ctx, { fastInheritSubagents = true } = {}) {
  const inherit = typeof fastInheritSubagents === 'boolean' ? fixed(fastInheritSubagents) : fastInheritSubagents;
  ctx.effect(() => ctx.locale.register(ns, { zh, en }));
  ctx.slots.inject(slot, () => ctx.slots.register({
    name: slot, id: 'codex-controls', order: 10, locale: ns,
    inject(sessionId) {
      const isRoot = ctx.sessions.subagentAddress(sessionId) === undefined;
      let directory;
      if (isRoot) {
        try {
          directory = ctx.modelDirectories.directoryFor(sessionId);
        } catch { /* Use modelSelection when the binding is not yet available. */ }
      }
      return {
        isRoot,
        hooks: { directory: directory?.store ?? fixed({ current: null }), inherit },
        load: () => directory?.load().catch(() => { /* The model selector surfaces directory errors. */ }),
        async execute(mode, action, signal, t) {
          const input = mode === 'fast' ? `/fast ${action} --json` : `/persistent ${JSON.stringify({ action })}`;
          const result = await ctx.remote.commands.execute(sessionId, input, [], signal);
          return parseCommandPayload(result, mode, t);
        },
      };
    },
  }, Controls));
}
