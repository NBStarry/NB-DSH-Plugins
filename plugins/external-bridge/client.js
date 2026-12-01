window.__ModuleLoader__.load({
  id: '@local/dsh-external-bridge',
  factory(require) {
    const React = require('react');
    const { createPortal } = require('react-dom');
    const h = React.createElement;
    const NS = 'local-external-bridge';
    const SOURCE = 'plugin:@local/dsh-external-bridge';
    const API = '/api/external-bridge';

    const dictionaries = {
      zh: {
        nav: '外部会话控制桥',
        headerDesc: '允许本机受控 MCP 客户端指挥你显式授权的 DSH 会话（默认 steer、可中止失控回合、可代审审批），绝不允许新建会话。',
        badgePrefix: '来自外部 MCP',
        triggerOff: '外部控制',
        triggerOn: '外部已授权',
        panelTitle: '当前会话的外部控制授权',
        bridgeOffHint: '全局桥接尚未开启。请先到「设置 → 外部会话控制桥」开启总开关。',
        ineligibleHint: '只有普通未归档的主会话允许外部控制（不支持 subagent 或已归档会话）。',
        authorizedStatus: '已授权外部控制（持续有效，直到你手动撤销）',
        unauthorizedStatus: '未授权（外部 MCP 无法看到或操作本会话）',
        authorizeBtn: '显式授权本会话',
        revokeBtn: '撤销本会话授权',
        allowApproval: '允许外部代为审批工具调用与交互提问',
        scopeHint: '仅授权会话对外部可见；外部可默认 steer 发指令、读取输出、中止失控回合及处理审批，但不能新建会话。',
        globalEnable: '启用私有 Unix Socket 桥接',
        globalEnableHint: '仅监听本机私有 Unix 套接字（0700 目录 / 0600 套接字），不开放任何 TCP 端口。关闭或卸载立即断开。',
        enableBridge: '开启桥接',
        disableBridge: '关闭桥接',
        statusListening: '已监听',
        statusStopped: '已停止',
        socketLabel: '私有套接字路径',
        endpointLabel: 'Endpoint 文件路径',
        tokenLabel: '当前桥接 Token',
        tokenSet: '已配置（前缀：{prefix}…）',
        tokenUnset: '尚未生成（开启桥接后自动生成）',
        rotateToken: '轮换 Token',
        rotateHint: '轮换后立即写入 0600 独立文件，旧 Token 立刻失效，MCP 无需重启。',
        mcpTitle: 'Antigravity MCP 配置（mcp_config.json）',
        mcpHint: '不含明文密钥；复制到 ~/.gemini/config/mcp_config.json 即可让 Antigravity 接入。',
        copy: '复制配置',
        copied: '已复制',
        sessionsTitle: '已显式授权的会话',
        sessionsEmpty: '暂无已授权会话。请在目标会话顶栏点击「外部控制」进行逐会话授权。',
        revokeAll: '一键撤销全部授权',
        revokeOne: '撤销',
        approvalAllowed: '允许代审',
        approvalDenied: '禁止代审',
        pendingTitle: '当前挂起的审批 / 提问',
        pendingNone: '无挂起项',
        auditTitle: '最近外部调用审计',
        auditEmpty: '暂无外部调用记录。',
        refresh: '刷新',
        close: '关闭',
        loading: '正在读取状态…',
        error: '操作失败',
        status_running: '运行中',
        status_idle: '空闲',
        status_persisted: '已休眠',
      },
      en: {
        nav: 'External session bridge',
        headerDesc: 'Allow a local MCP client to steer, cancel, inspect, and approve explicitly authorized DSH sessions. Never creates new sessions.',
        badgePrefix: 'From external MCP',
        triggerOff: 'External',
        triggerOn: 'External ON',
        panelTitle: 'External control for this session',
        bridgeOffHint: 'Global bridge is currently off. Enable it under Settings → External session bridge.',
        ineligibleHint: 'Only ordinary non-archived sessions can be authorized (subagents and archived sessions are blocked).',
        authorizedStatus: 'Authorized for external control (persists until manually revoked)',
        unauthorizedStatus: 'Not authorized (invisible and unreachable to external MCP)',
        authorizeBtn: 'Authorize this session',
        revokeBtn: 'Revoke authorization',
        allowApproval: 'Allow external agent to decide tool approvals & questions',
        scopeHint: 'Only authorized sessions are visible. External MCP defaults to steer, may cancel runaway turns and resolve approvals, and can never create new sessions.',
        globalEnable: 'Enable private Unix socket bridge',
        globalEnableHint: 'Listens only on a private local Unix socket (0700 dir / 0600 socket) with no TCP ports. Disabling closes immediately.',
        enableBridge: 'Enable bridge',
        disableBridge: 'Disable bridge',
        statusListening: 'Listening',
        statusStopped: 'Stopped',
        socketLabel: 'Private socket path',
        endpointLabel: 'Endpoint file path',
        tokenLabel: 'Bridge token',
        tokenSet: 'Configured (prefix: {prefix}…)',
        tokenUnset: 'Not generated yet (created on enable)',
        rotateToken: 'Rotate token',
        rotateHint: 'Writes a new 0600 token file immediately; old tokens stop working at once.',
        mcpTitle: 'Antigravity MCP config (mcp_config.json)',
        mcpHint: 'Contains no plaintext secret; add to ~/.gemini/config/mcp_config.json.',
        copy: 'Copy config',
        copied: 'Copied',
        sessionsTitle: 'Explicitly authorized sessions',
        sessionsEmpty: 'No authorized sessions yet. Open a session and click "External" in its header to authorize it.',
        revokeAll: 'Revoke all sessions',
        revokeOne: 'Revoke',
        approvalAllowed: 'Approvals ON',
        approvalDenied: 'Approvals OFF',
        pendingTitle: 'Pending approvals / questions',
        pendingNone: 'None',
        auditTitle: 'Recent external audit log',
        auditEmpty: 'No external calls recorded yet.',
        refresh: 'Refresh',
        close: 'Close',
        loading: 'Loading status…',
        error: 'Operation failed',
        status_running: 'Running',
        status_idle: 'Idle',
        status_persisted: 'Persisted',
      },
    };

    const css = `
.eb-root{color:var(--dsw-alias-label-primary);max-width:760px;font-size:13px;line-height:1.6;display:flex;flex-direction:column;gap:14px}
.eb-root *{box-sizing:border-box}
.eb-card{border:1px solid var(--dsw-alias-border-l1);border-radius:12px;padding:16px;background:var(--dsw-alias-bg-layer-1);display:flex;flex-direction:column;gap:10px}
.eb-row{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.eb-title{margin:0;font-size:15px;font-weight:600}
.eb-muted{color:var(--dsw-alias-label-secondary);font-size:12px;margin:0}
.eb-code{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;overflow-wrap:anywhere;background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l1);border-radius:8px;padding:8px 10px;margin:0;white-space:pre-wrap}
.eb-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:32px;padding:4px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;cursor:pointer}
.eb-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2)}
.eb-btn:disabled{opacity:.45;cursor:not-allowed}
.eb-btn-primary{border-color:var(--dsw-alias-brand-primary);font-weight:600}
.eb-btn-danger{border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}
.eb-pill{display:inline-flex;align-items:center;gap:6px;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:600;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base)}
.eb-dot{width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-label-secondary)}
.eb-pill[data-on=true] .eb-dot{background:var(--dsw-alias-state-success-primary)}
.eb-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px}
.eb-item{border:1px solid var(--dsw-alias-border-l1);border-radius:8px;padding:10px;background:var(--dsw-alias-bg-base);display:flex;flex-direction:column;gap:6px}
.eb-alert{color:var(--dsw-alias-state-error-primary);font-size:12px;margin:0}
.eb-check{display:flex;align-items:center;gap:8px;font-size:12px;cursor:pointer}
`;

    async function apiFetch(path, options = {}) {
      const res = await fetch(`${API}${path}`, {
        credentials: 'same-origin',
        cache: 'no-store',
        ...options,
        headers: {
          accept: 'application/json',
          ...(options.body ? { 'content-type': 'application/json' } : {}),
          ...(options.headers ?? {}),
        },
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data || data.ok !== true) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      return data;
    }

    const chatEventDefinition = {
      kind: 'external-bridge-input',
      target: 'chat',
      match(event) {
        return event.type === 'user/message' && event.surfaceOp === 'append' && event.data?.source?.kind === SOURCE
          ? { id: String(event.data.id), role: 'start', exclusive: true }
          : null;
      },
      start(_context, match) {
        const event = match.event;
        return {
          kind: 'user',
          messageId: event.data.id,
          seq: event.seq,
          time: event.time,
          content: event.data.content,
          source: event.data.source,
        };
      },
      update(context) { return context.state; },
      buildViewNode(context) {
        if (!context.state) return null;
        const location = context.start?.location ?? context.matches[0]?.location ?? { kind: 'unresolved' };
        return {
          key: context.key,
          id: context.id,
          target: 'chat',
          kind: 'user',
          anchorSeq: context.state.seq,
          location,
          visibility: 'visible',
          groupTree: location.kind === 'step' && location.step.step === 1 ? 'exchange' : 'input',
          data: context.state,
        };
      },
    };

    function formatTime(ms) {
      try {
        return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      } catch {
        return '';
      }
    }

    function SessionHeaderControl({ sessionId, t }) {
      const [open, setOpen] = React.useState(false);
      const [info, setInfo] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const [error, setError] = React.useState('');
      const [position, setPosition] = React.useState(null);
      const triggerRef = React.useRef(null);
      const panelRef = React.useRef(null);
      const aliveRef = React.useRef(true);
      const busyRef = React.useRef(false);
      const panelId = React.useId();

      const refresh = React.useCallback(async () => {
        if (!sessionId) return;
        try {
          const data = await apiFetch(`/session?sessionId=${encodeURIComponent(sessionId)}`);
          if (aliveRef.current) {
            setInfo(data);
            setError('');
          }
        } catch (err) {
          if (aliveRef.current) setError(err.message || t('error'));
        }
      }, [sessionId]);

      React.useEffect(() => {
        aliveRef.current = true;
        void refresh();
        return () => { aliveRef.current = false; };
      }, [refresh]);

      React.useEffect(() => {
        if (!open) return;
        function reposition() {
          if (!triggerRef.current) return;
          const rect = triggerRef.current.getBoundingClientRect();
          const width = Math.min(360, Math.max(240, window.innerWidth - 16));
          const top = Math.min(Math.max(8, rect.bottom + 6), Math.max(8, window.innerHeight - 180));
          const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8));
          setPosition({ left, top, width });
        }
        function onPointerDown(event) {
          if (!panelRef.current?.contains(event.target) && !triggerRef.current?.contains(event.target)) {
            setOpen(false);
          }
        }
        function onKeyDown(event) {
          if (event.key === 'Escape') {
            event.preventDefault();
            setOpen(false);
            triggerRef.current?.focus();
          }
        }
        reposition();
        void refresh();
        window.addEventListener('resize', reposition);
        document.addEventListener('pointerdown', onPointerDown);
        document.addEventListener('keydown', onKeyDown);
        return () => {
          window.removeEventListener('resize', reposition);
          document.removeEventListener('pointerdown', onPointerDown);
          document.removeEventListener('keydown', onKeyDown);
        };
      }, [open, refresh]);

      const mutate = async (payload) => {
        if (busyRef.current || !sessionId) return;
        busyRef.current = true;
        setBusy(true);
        setError('');
        try {
          await apiFetch('/sessions/authorize', {
            method: 'POST',
            body: JSON.stringify({ sessionId, ...payload }),
          });
          await refresh();
        } catch (err) {
          if (aliveRef.current) setError(err.message || t('error'));
        } finally {
          busyRef.current = false;
          if (aliveRef.current) setBusy(false);
        }
      };

      const authorized = info?.authorized === true;
      return h(React.Fragment, null,
        h('button', {
          ref: triggerRef,
          type: 'button',
          'aria-expanded': open,
          'aria-controls': panelId,
          'aria-haspopup': 'dialog',
          onClick: () => setOpen((v) => !v),
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: '4px 8px',
            border: authorized ? '1px solid var(--dsw-alias-state-success-primary)' : 0,
            borderRadius: 6,
            background: authorized ? 'var(--dsw-alias-bg-layer-2)' : 'transparent',
            color: authorized ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-label-secondary)',
            font: 'inherit',
            fontSize: 12,
            whiteSpace: 'nowrap',
            cursor: 'pointer',
          },
        },
        h('span', { 'aria-hidden': true }, authorized ? '●' : '○'),
        h('span', null, t(authorized ? 'triggerOn' : 'triggerOff'))),
        open && position && createPortal(
          h('section', {
            id: panelId,
            ref: panelRef,
            role: 'dialog',
            tabIndex: -1,
            'aria-label': t('panelTitle'),
            style: {
              position: 'fixed',
              zIndex: 1100,
              left: position.left,
              top: position.top,
              width: position.width,
              boxSizing: 'border-box',
              padding: 14,
              borderRadius: 12,
              background: 'var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-2))',
              border: '1px solid var(--dsw-alias-border-l1)',
              color: 'var(--dsw-alias-label-primary)',
              fontSize: 13,
              lineHeight: 1.5,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              boxShadow: '0 10px 28px rgba(0,0,0,.2)',
            },
          },
          h('strong', null, t('panelTitle')),
          !info && !error && h('div', { style: { color: 'var(--dsw-alias-label-secondary)' } }, t('loading')),
          info && !info.enabled && h('div', { style: { color: 'var(--dsw-alias-state-warn-primary)', fontSize: 12 } }, t('bridgeOffHint')),
          info && !info.eligible && h('div', { style: { color: 'var(--dsw-alias-state-error-primary)', fontSize: 12 } }, t('ineligibleHint')),
          info && info.eligible && h(React.Fragment, null,
            h('div', { style: { fontSize: 12, color: authorized ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-label-secondary)' } },
              t(authorized ? 'authorizedStatus' : 'unauthorizedStatus')),
            authorized && h('label', { style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer' } },
              h('input', {
                type: 'checkbox',
                checked: info.allowApproval === true,
                disabled: busy,
                onChange: (e) => mutate({ authorized: true, allowApproval: e.target.checked }),
              }),
              h('span', null, t('allowApproval'))),
            h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary)' } }, t('scopeHint')),
            h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
              h('button', {
                type: 'button',
                disabled: busy,
                onClick: () => mutate({ authorized: !authorized, allowApproval: authorized ? undefined : true }),
                style: {
                  padding: '6px 12px',
                  borderRadius: 8,
                  border: `1px solid ${authorized ? 'var(--dsw-alias-state-error-primary)' : 'var(--dsw-alias-brand-primary)'}`,
                  background: 'var(--dsw-alias-bg-base)',
                  color: authorized ? 'var(--dsw-alias-state-error-primary)' : 'var(--dsw-alias-label-primary)',
                  font: 'inherit',
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: 'pointer',
                },
              }, t(authorized ? 'revokeBtn' : 'authorizeBtn')),
              h('button', {
                type: 'button',
                onClick: () => setOpen(false),
                style: {
                  padding: '6px 10px',
                  borderRadius: 8,
                  border: '1px solid var(--dsw-alias-border-l2)',
                  background: 'transparent',
                  color: 'var(--dsw-alias-label-secondary)',
                  font: 'inherit',
                  fontSize: 12,
                  cursor: 'pointer',
                },
              }, t('close')))),
          error && h('div', { role: 'alert', style: { color: 'var(--dsw-alias-state-error-primary)', fontSize: 12 } }, error)),
          document.body));
    }

    function SettingsPanel({ ctx, t }) {
      React.useSyncExternalStore((fn) => ctx.locale.subscribe(fn), () => ctx.locale.getSnapshot());
      const [data, setData] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const [error, setError] = React.useState('');
      const [copied, setCopied] = React.useState(false);
      const aliveRef = React.useRef(true);
      const busyRef = React.useRef(false);

      const load = React.useCallback(async () => {
        try {
          const next = await apiFetch('/status');
          if (aliveRef.current) {
            setData(next);
            setError('');
          }
        } catch (err) {
          if (aliveRef.current) setError(err.message || t('error'));
        }
      }, []);

      React.useEffect(() => {
        aliveRef.current = true;
        void load();
        const timer = setInterval(() => {
          if (document.visibilityState !== 'hidden') void load();
        }, 5000);
        return () => {
          aliveRef.current = false;
          clearInterval(timer);
        };
      }, [load]);

      const post = async (path, body = {}) => {
        if (busyRef.current) return;
        busyRef.current = true;
        setBusy(true);
        setError('');
        try {
          const next = await apiFetch(path, { method: 'POST', body: JSON.stringify(body) });
          if (aliveRef.current) setData(next);
        } catch (err) {
          if (aliveRef.current) setError(err.message || t('error'));
        } finally {
          busyRef.current = false;
          if (aliveRef.current) setBusy(false);
        }
      };

      const copySnippet = async () => {
        if (!data?.mcpConfigSnippet) return;
        try {
          await navigator.clipboard.writeText(JSON.stringify(data.mcpConfigSnippet, null, 2));
          if (aliveRef.current) {
            setCopied(true);
            setTimeout(() => { if (aliveRef.current) setCopied(false); }, 2000);
          }
        } catch {
          /* ignore */
        }
      };

      const tokenText = data?.tokenConfigured
        ? t('tokenSet').replace('{prefix}', data.tokenPrefix || '****')
        : t('tokenUnset');

      return h('div', { className: 'eb-root' },
        h('style', null, css),
        h('div', { className: 'eb-row' },
          h('div', null,
            h('h2', { style: { margin: '0 0 4px', fontSize: 20, fontWeight: 600 } }, t('nav')),
            h('p', { className: 'eb-muted' }, t('headerDesc'))),
          h('div', { className: 'eb-row' },
            data && h('span', { className: 'eb-pill', 'data-on': String(data.listening === true) },
              h('span', { className: 'eb-dot', 'aria-hidden': true }),
              t(data.listening ? 'statusListening' : 'statusStopped')),
            h('button', { type: 'button', className: 'eb-btn', disabled: busy, onClick: () => void load() }, t('refresh')))),
        error && h('p', { className: 'eb-alert', role: 'alert' }, error),
        !data && !error && h('p', { className: 'eb-muted' }, t('loading')),
        data && h(React.Fragment, null,
          h('section', { className: 'eb-card' },
            h('div', { className: 'eb-row' },
              h('div', null,
                h('h3', { className: 'eb-title' }, t('globalEnable')),
                h('p', { className: 'eb-muted' }, t('globalEnableHint'))),
              h('button', {
                type: 'button',
                className: `eb-btn ${data.enabled ? 'eb-btn-danger' : 'eb-btn-primary'}`,
                disabled: busy,
                onClick: () => post('/toggle', { enabled: !data.enabled }),
              }, t(data.enabled ? 'disableBridge' : 'enableBridge'))),
            data.serverError && h('p', { className: 'eb-alert', role: 'alert' }, data.serverError),
            h('div', null,
              h('p', { className: 'eb-muted' }, t('socketLabel')),
              h('pre', { className: 'eb-code' }, data.socketPath)),
            h('div', null,
              h('p', { className: 'eb-muted' }, t('endpointLabel')),
              h('pre', { className: 'eb-code' }, data.endpointPath)),
            h('div', { className: 'eb-row' },
              h('div', null,
                h('p', { className: 'eb-muted' }, `${t('tokenLabel')}: ${tokenText}`),
                h('p', { className: 'eb-muted' }, t('rotateHint'))),
              h('button', { type: 'button', className: 'eb-btn', disabled: busy, onClick: () => post('/token/rotate') }, t('rotateToken')))),

          h('section', { className: 'eb-card' },
            h('div', { className: 'eb-row' },
              h('div', null,
                h('h3', { className: 'eb-title' }, t('mcpTitle')),
                h('p', { className: 'eb-muted' }, t('mcpHint'))),
              h('button', { type: 'button', className: 'eb-btn', onClick: copySnippet }, t(copied ? 'copied' : 'copy'))),
            h('pre', { className: 'eb-code' }, JSON.stringify(data.mcpConfigSnippet, null, 2))),

          h('section', { className: 'eb-card' },
            h('div', { className: 'eb-row' },
              h('h3', { className: 'eb-title' }, `${t('sessionsTitle')} (${data.authorizedSessions.length})`),
              data.authorizedSessions.length > 0 && h('button', {
                type: 'button',
                className: 'eb-btn eb-btn-danger',
                disabled: busy,
                onClick: () => post('/sessions/revoke-all'),
              }, t('revokeAll'))),
            data.authorizedSessions.length === 0
              ? h('p', { className: 'eb-muted' }, t('sessionsEmpty'))
              : h('ul', { className: 'eb-list' },
                data.authorizedSessions.map((item) => h('li', { key: item.sessionId, className: 'eb-item' },
                  h('div', { className: 'eb-row' },
                    h('div', null,
                      h('strong', null, item.title || item.sessionId),
                      h('div', { className: 'eb-muted' }, `${item.sessionId} · ${t(`status_${item.status}`)}`)),
                    h('div', { className: 'eb-row' },
                      h('label', { className: 'eb-check' },
                        h('input', {
                          type: 'checkbox',
                          checked: item.allowApproval === true,
                          disabled: busy,
                          onChange: (e) => post('/sessions/authorize', {
                            sessionId: item.sessionId,
                            authorized: true,
                            allowApproval: e.target.checked,
                          }),
                        }),
                        t(item.allowApproval ? 'approvalAllowed' : 'approvalDenied')),
                      h('button', {
                        type: 'button',
                        className: 'eb-btn eb-btn-danger',
                        disabled: busy,
                        onClick: () => post('/sessions/authorize', { sessionId: item.sessionId, authorized: false }),
                      }, t('revokeOne')))))))),

          h('section', { className: 'eb-card' },
            h('h3', { className: 'eb-title' }, `${t('pendingTitle')} (${(data.pending?.approvals?.length || 0) + (data.pending?.questions?.length || 0)})`),
            (data.pending?.approvals?.length || 0) + (data.pending?.questions?.length || 0) === 0
              ? h('p', { className: 'eb-muted' }, t('pendingNone'))
              : h('ul', { className: 'eb-list' },
                ...(data.pending?.approvals || []).map((item) => h('li', { key: `a-${item.approvalId}`, className: 'eb-item' },
                  h('strong', null, `Approval · ${item.toolName}`),
                  h('span', { className: 'eb-muted' }, `${item.sessionId.slice(0, 18)}${item.reason ? ` · ${item.reason}` : ''}`))),
                ...(data.pending?.questions || []).map((item) => h('li', { key: `q-${item.questionRequestId}`, className: 'eb-item' },
                  h('strong', null, `Question · ${item.questions?.length || 0}`),
                  h('span', { className: 'eb-muted' }, item.sessionId.slice(0, 18)))))),

          h('section', { className: 'eb-card' },
            h('h3', { className: 'eb-title' }, t('auditTitle')),
            data.audit.length === 0
              ? h('p', { className: 'eb-muted' }, t('auditEmpty'))
              : h('ul', { className: 'eb-list' },
                data.audit.slice(0, 20).map((entry, idx) => h('li', { key: `${entry.at}-${idx}`, className: 'eb-muted' },
                  `${formatTime(entry.at)} · ${entry.ok ? 'OK' : 'DENIED'} · ${entry.action}${entry.sessionId ? ` · ${entry.sessionId.slice(0, 18)}` : ''}${entry.detail ? ` (${entry.detail})` : ''}`))))));
    }

    return {
      inject: ['slots', 'locale', 'uiConversation'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, dictionaries), 'external-bridge: locale');
        const t = ctx.locale.bind(NS);

        ctx.effect(() => ctx.uiConversation.events.register(chatEventDefinition), 'external-bridge: chat event');

        function ExternalMessageBadge({ matched }) {
          React.useSyncExternalStore((fn) => ctx.locale.subscribe(fn), () => ctx.locale.getSnapshot());
          const mode = matched?.mode === 'followup' ? 'followup' : 'steer';
          return h('div', {
            'data-external-bridge-source': mode,
            style: {
              fontSize: '12px',
              lineHeight: '18px',
              color: 'var(--dsw-alias-brand-primary)',
              marginBottom: '4px',
              fontWeight: 500,
            },
          }, `${t('badgePrefix')} · ${mode}`);
        }

        ctx.slots.inject('conversation.chat.user.before', () => ctx.slots.register({
          name: 'conversation.chat.user.before',
          select: (owner) => (owner.kind === 'user' && owner.source?.kind === SOURCE ? owner.source : null),
        }, ExternalMessageBadge));

        ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({
          name: 'conversation.session.header.actions',
          id: 'external-bridge-session-auth',
          order: 18,
          locale: NS,
        }, (props) => h(SessionHeaderControl, { ...props, key: props.sessionId })));

        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'external-bridge',
          order: 78,
          locale: NS,
          label: () => t('nav'),
        }, () => h(SettingsPanel, { ctx, t })));
      },
    };
  },
});
