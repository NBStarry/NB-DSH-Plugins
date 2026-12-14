window.__ModuleLoader__.load({
  id: '@local/dsh-codex-persistent',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const ns = 'codex-persistent';
    const cssTagId = '@local/dsh-codex-persistent/PersistentToggle.css';

    const zh = {
      label: '持续',
      onTitle: 'Codex 持续模式：已开启（点击关闭）',
      offTitle: 'Codex 持续模式：已关闭（点击开启）',
      deadline: '当前截止',
      busy: '切换中…',
      failed: '切换失败',
      unavailable: '持续模式命令不可用',
      malformed: '返回格式无效',
    };

    const en = {
      label: 'Persistent',
      onTitle: 'Codex Persistent Mode: ON (click to turn off)',
      offTitle: 'Codex Persistent Mode: OFF (click to turn on)',
      deadline: 'Deadline',
      busy: 'Updating…',
      failed: 'Toggle failed',
      unavailable: 'Persistent command unavailable',
      malformed: 'Invalid response',
    };

    const css = [
      '.cp-toggle{display:inline-flex;align-items:center;gap:5px;height:28px;padding:0 8px;border-radius:var(--dsw-radius-sm,6px);border:1px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary);font-size:12px;font-weight:500;line-height:18px;cursor:pointer;outline:none;white-space:nowrap;user-select:none;transition:background .12s ease,color .12s ease,border-color .12s ease}',
      '.cp-toggle:focus-visible{box-shadow:0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary))}',
      '@media (hover:hover){.cp-toggle:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}}',
      '.cp-toggle:disabled{opacity:.6;cursor:wait}',
      '.cp-toggle[data-active="true"]{color:var(--dsw-alias-state-business-primary);background:var(--dsw-alias-interactive-bg-hover);background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 12%,transparent);border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 32%,transparent)}',
      '@media (hover:hover){.cp-toggle[data-active="true"]:hover:not(:disabled){background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 18%,transparent)}}',
      '.cp-toggle[data-error="true"]{color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary)}',
      '.cp-toggle-icon{flex:none;display:block}',
      '@media (max-width:640px){.cp-toggle-label{display:none}.cp-toggle{padding:0 6px}}',
    ].join('\n');

    function ensureStyle() {
      if (typeof document === 'undefined' || !document.head) return;
      if (document.querySelector(`style[data-plugin-css=${JSON.stringify(cssTagId)}]`) !== null) return;
      const tag = document.createElement('style');
      tag.dataset.plugin = '@local/dsh-codex-persistent';
      tag.dataset.pluginCss = cssTagId;
      tag.textContent = css;
      document.head.appendChild(tag);
    }

    function isCodexAstra(selection) {
      return selection?.provider === 'openai-codex' && selection?.model === 'gpt-6.3-astra';
    }

    function parseCommandPayload(response, t) {
      if (!response?.ok) {
        throw new Error(response?.error?.message || t('failed'));
      }
      const result = response.value?.result;
      if (!result) throw new Error(t('unavailable'));
      if (result.kind === 'error') throw new Error(result.text || t('failed'));
      let payload;
      try {
        payload = JSON.parse(result.text);
      } catch {
        throw new Error(t('malformed'));
      }
      if (payload?.ok !== true || !payload.state || typeof payload.state.enabled !== 'boolean') {
        throw new Error(t('malformed'));
      }
      return payload.state;
    }

    function InfinityIcon() {
      return h('svg', {
        className: 'cp-toggle-icon',
        width: 15,
        height: 15,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 2,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
      },
      h('path', {
        d: 'M18.178 8c5.096 0 5.096 8 0 8-5.095 0-7.133-8-12.739-8-4.585 0-4.585 8 0 8 5.606 0 7.644-8 12.74-8z',
      }));
    }

    function PersistentToggle({ sessionId, isRoot, directory, execute, useSessions, useProjection, t }) {
      const translate = typeof t === 'function' ? t : (key => zh[key] ?? key);
      const translateRef = React.useRef(translate);
      const executeRef = React.useRef(execute);
      translateRef.current = translate;
      executeRef.current = execute;
      const store = directory?.store;
      const subscribe = React.useCallback(fn => store ? store.subscribe(fn) : () => {}, [store]);
      const getSnapshot = React.useCallback(() => store ? store.getSnapshot() : null, [store]);
      const modelState = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

      const projDirect = useProjection?.('codexPersistent');
      const projFallbackModel = useProjection?.('modelSelection')?.next;
      const projSubagent = useProjection?.('subagent');
      const sessProjection = useSessions?.(s => s?.projectionsBySession?.[sessionId]?.values?.codexPersistent);
      const sessFallbackModel = useSessions?.(s => s?.projectionsBySession?.[sessionId]?.values?.modelSelection?.next);
      const sessSubagent = useSessions?.(s => s?.projectionsBySession?.[sessionId]?.values?.subagent);

      const projection = projDirect !== undefined ? projDirect : sessProjection;
      const fallbackModel = projFallbackModel !== undefined ? projFallbackModel : sessFallbackModel;
      const hasSubagentProjection = Boolean(projSubagent !== undefined ? projSubagent : sessSubagent);

      const selection = modelState?.current ?? fallbackModel ?? null;
      const isSubagent = !isRoot || hasSubagentProjection || projection?.isSubagent === true
        || (projection !== undefined && projection !== null && projection.eligible === false);
      const visible = Boolean(sessionId) && !isSubagent && isCodexAstra(selection);

      const [fallback, setFallback] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const [error, setError] = React.useState('');

      const activeSessionRef = React.useRef(sessionId);
      const inFlightRef = React.useRef(false);
      const toggleControllerRef = React.useRef(null);
      activeSessionRef.current = sessionId;

      React.useEffect(() => {
        ensureStyle();
      }, []);

      React.useEffect(() => {
        if (isRoot) directory?.load?.();
      }, [isRoot, directory]);

      React.useEffect(() => {
        setFallback(null);
        setError('');
        setBusy(false);
        inFlightRef.current = false;
        return () => {
          toggleControllerRef.current?.abort();
          toggleControllerRef.current = null;
        };
      }, [sessionId]);

      const hasProjection = projection !== undefined && projection !== null;
      React.useEffect(() => {
        if (!visible || hasProjection) return;
        const controller = new AbortController();
        const requestedSession = sessionId;
        executeRef.current('status', controller.signal, translateRef.current)
          .then(state => {
            if (controller.signal.aborted || activeSessionRef.current !== requestedSession) return;
            setFallback({ sessionId: requestedSession, state });
          })
          .catch(() => {});
        return () => {
          controller.abort();
        };
      }, [visible, sessionId, hasProjection]);

      if (!visible) return null;

      const currentState = projection ?? (fallback?.sessionId === sessionId ? fallback.state : undefined);
      const enabled = currentState?.enabled === true;
      const deadlineAt = currentState?.deadlineAt;
      const deadlineLabel = typeof deadlineAt === 'number' && Number.isFinite(deadlineAt)
        ? ` · ${translate('deadline')}: ${new Date(deadlineAt).toISOString().slice(0, 16).replace('T', ' ')} UTC`
        : '';
      const baseTitle = `${enabled ? translate('onTitle') : translate('offTitle')}${enabled ? deadlineLabel : ''}`;
      const accessibleTitle = error ? `${baseTitle} (${error})` : busy ? translate('busy') : baseTitle;

      async function onToggle() {
        if (inFlightRef.current) return;
        const requestedSession = sessionId;
        const nextAction = enabled ? 'off' : 'on';
        inFlightRef.current = true;
        setBusy(true);
        setError('');
        const controller = new AbortController();
        toggleControllerRef.current = controller;
        try {
          const state = await execute(nextAction, controller.signal, translate);
          if (controller.signal.aborted || activeSessionRef.current !== requestedSession) return;
          setFallback({ sessionId: requestedSession, state });
        } catch (cause) {
          if (controller.signal.aborted || activeSessionRef.current !== requestedSession) return;
          setError(cause instanceof Error && cause.message ? cause.message : translate('failed'));
        } finally {
          if (toggleControllerRef.current === controller) toggleControllerRef.current = null;
          inFlightRef.current = false;
          if (activeSessionRef.current === requestedSession) setBusy(false);
        }
      }

      return h('button', {
        type: 'button',
        className: 'cp-toggle',
        'data-testid': 'codex-persistent-toggle',
        'data-active': enabled ? 'true' : 'false',
        'data-error': error ? 'true' : 'false',
        'aria-pressed': enabled,
        'aria-busy': busy,
        'aria-label': accessibleTitle,
        title: accessibleTitle,
        disabled: busy,
        onClick: onToggle,
      },
      h(InfinityIcon),
      h('span', { className: 'cp-toggle-label' }, translate('label')));
    }

    return {
      inject: ['slots', 'locale', 'sessions', 'remote', 'remote.commands', 'modelDirectories'],
      apply(ctx) {
        ensureStyle();
        ctx.effect(() => ctx.locale.register(ns, { zh, en }));
        ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
          name: 'conversation.input.right',
          id: 'codex-persistent',
          order: 10,
          locale: ns,
          inject(sessionId) {
            const isRoot = ctx.sessions.subagentAddress(sessionId) === undefined;
            let directory = null;
            if (isRoot) {
              try {
                directory = ctx.modelDirectories.directoryFor(sessionId);
              } catch {
                directory = null;
              }
            }
            return {
              sessionId,
              isRoot,
              directory,
              execute: async (action, signal, translate) => {
                const response = await ctx.remote.commands.execute(
                  sessionId,
                  `/persistent ${JSON.stringify({ action })}`,
                  [],
                  signal,
                );
                return parseCommandPayload(response, translate);
              },
            };
          },
        }, props => h(PersistentToggle, { ...props, key: props.sessionId })));
      },
    };
  },
});
