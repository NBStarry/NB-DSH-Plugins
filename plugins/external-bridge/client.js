window.__ModuleLoader__.load({
  id: '@local/dsh-external-bridge',
  factory(require) {
    const React = require('react');
    const { createPortal } = require('react-dom');
    const h = React.createElement;
    const NS = 'local-external-bridge';
    const SOURCE = 'plugin:@local/dsh-external-bridge';
    const API = '/api/external-bridge';
    const FOCUS_KEY = 'dsh.external-bridge.agyFocus';
    const SHOW_ALL_KEY = FOCUS_KEY + '.showAll';

    const dictionaries = {
      zh: {
        nav: '外部会话控制桥',
        focusLock: '锁定到 AGY 会话',
        focusAll: '显示全部会话',
        focusResume: '返回 AGY 聚焦',
        focusExit: '退出 AGY 锁定',
        focusSwitch: '切换 AGY 会话',
        focusRebind: '改绑',
        focusTitle: 'AGY 聚焦',
        focusHint: '仅筛选当前标签页；不改变访问权限或授权。',
        focusTarget: 'AGY 会话',
        focusChoose: '请选择 AGY 会话',
        focusManual: 'AGY 会话 ID',
        focusEmpty: '没有绑定到此 AGY 会话的 DSH 会话。可以新建会话，再从其顶栏授权并绑定。',
        focusOpen: '打开会话',
        focusCurrent: '当前',
        focusCurrentSession: '当前会话',
        focusViewingOther: '当前打开',
        focusUnauthorizedSession: '未授权会话',
        focusNew: '新建会话',
        focusSession: '已授权的 DSH 会话',
        focusSelectSession: '请选择要绑定的 DSH 会话',
        focusOtherProject: '其他项目',
        focusBind: '绑定',
        focusUnbind: '解除绑定',
        focusForce: '确认改绑',
        focusConflict: '该 DSH 会话已绑定到：',
        focusReplaceWith: '新绑定目标：',
        focusConfirmText: '改绑后，原 AGY 会话不再是此 DSH 会话的绑定目标。',
        focusAuthorizeBind: '授权时同时绑定 AGY 会话',
        focusUnbound: '不绑定',
        focusBound: '已绑定 AGY',
        focusCancel: '取消',
        headerDesc: '允许本机受控 MCP 客户端指挥你显式授权的 DSH 会话（默认 steer、可中止失控回合、可代审审批），绝不允许新建会话。',
        badgePrefix: '来自外部 MCP',
        agyBadge: '来自 Antigravity',
        recentPeers: '最近联系的 AGY 会话',
        noPeers: '暂无联系记录',
        onlineRelays: '在线中继',
        noRelays: '暂无在线中继',
        surface_app: '应用',
        surface_cli: '命令行',
        surface_ide: 'IDE',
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
        pipeEnable: '启用本机命名管道桥接',
        globalEnableHint: '仅监听本机私有 Unix 套接字（0700 目录 / 0600 套接字），不开放任何 TCP 端口。关闭或卸载立即断开。',
        pipeEnableHint: '仅监听本机 Windows 命名管道，不开放 TCP 端口。关闭或卸载后立即断开。',
        enableBridge: '开启桥接',
        disableBridge: '关闭桥接',
        statusListening: '已监听',
        statusStopped: '已停止',
        socketLabel: '私有套接字路径',
        pipeLabel: '本机命名管道路径',
        endpointLabel: 'Endpoint 文件路径',
        tokenLabel: '当前桥接 Token',
        tokenSet: '已配置',
        pushTitle: '推送到 Antigravity 会话',
        pushStart: '立即启用全局推送',
        pushStop: '立即关闭全局推送',
        rowStart: '立即使用全局设置',
        rowStop: '立即关闭本会话推送',
        switchHint: '开关立即生效，仅使用已保存的设置，不会保存下方草稿。',
        appliedEnabled: '推送总开关',
        appliedMode: '已保存的传输方式',
        onValue: '已开启',
        offValue: '已关闭',
        pausedLabel: '暂停的投递渠道',
        yesValue: '是',
        noValue: '否',
        CONNECT_UNAVAILABLE: 'agentapi 未能建立连接，消息尚未投递。',
        LEASE_UNUSED: 'sidecar 未打开投递通道，租约已过期。消息尚未投递。',
        pushHint: '启用后可将所选通知发回派单的 AGY 会话。replyTo 指定原会话；使用原路回推无需填写全局或逐会话的静态目标。',
        pushMode: '传输方式',
        direct: '直连（direct）',
        sidecar: '伴随进程（sidecar）',
        transportHint: '直连需要 DSH 继承 AGY 环境。独立启动的桌面端请选择 sidecar，并在目标 AGY 环境中启动它。',
        agentapiPath: 'agentapi 可执行文件路径（以 / 或 ~/ 开头）',
        windowsAgentapiPath: 'agentapi 路径（如 C:\\Tools\\agentapi.bat 或 ~/bin/agentapi.exe）',
        defaultConversationId: '默认静态 AGY 目标 ID（可选）',
        eventsLabel: '推送事件',
        turnEnd: '回合结束',
        approvalRequest: '审批请求',
        questionRequest: '交互提问',
        sessionPush: '本会话推送',
        inherit: '使用全局设置',
        off: '关闭本会话推送',
        conversationId: '本会话的静态 AGY 目标 ID（可选）',
        idFormat: '最多 128 个字符，以英文字母或数字开头，其余可用英文字母、数字、点、下划线、冒号或连字符。',
        pushSave: '保存推送设置',
        pushDiscard: '放弃草稿',
        pushSaved: '推送设置已保存。',
        pushFailed: '推送设置未保存。请检查配置和会话授权后重试。',
        pushReady: '此会话允许原路回推。能否投递取决于对应的 AGY 连接。',
        pushNotReady: '此会话不允许原路回推。请检查桥接、推送和会话开关。',
        sidecarTitle: 'AGY sidecar 配置（sidecar.json）',
        sidecarHint: '将片段保存到 ~/.gemini/config/sidecars/dsh-external-bridge-push/sidecar.json，然后在 AGY 的 Automations → Sidecars 中手动启用。无需复制任何密钥。',
        copyFailed: '未能复制。请手动复制下方片段。',
        pushStatus: '推送状态',
        queueLength: '队列长度',
        backoffUntil: '退避至',
        lastSuccessAt: '最近成功',
        lastError: '最近错误',
        INVALID_JOB: 'agentapi 路径、目标、标题或消息无效。',
        MISSING_ENV: '可能缺少 ANTIGRAVITY_LS_ADDRESS 或 ANTIGRAVITY_CSRF_TOKEN。请在 Antigravity 中启动 sidecar，不要复制认证值。',
        CLI_NOT_FOUND: '找不到 agentapi。请检查可执行文件路径。',
        CLI_DENIED: '没有执行 agentapi 的权限。',
        SPAWN_BUSY: '本机资源不足，agentapi 未能启动。',
        CLI_FAILED: 'agentapi 返回错误，无法确认是否已投递。',
        DELIVERY_UNKNOWN: '无法确定是否已投递，请先检查目标会话再重发。',
        ABORTED: '已取消投递。已被接收的消息无法撤回。',
        CURSOR_UNAVAILABLE: '推送游标不可用。',
        CURSOR_FULL: '推送游标已达容量上限。',
        QUEUE_FULL: '推送队列已满。',
        recent: '最近投递',
        pushEmpty: '暂无投递记录。',
        sent: '已发送',
        retry: '待重试',
        failed: '失败',
        cancelled: '已取消',
        dropped: '已丢弃',
        auditOk: '成功',
        auditDenied: '拒绝',
        approval: '审批',
        question: '提问',
        tokenUnset: '尚未生成（开启桥接后自动生成）',
        rotateToken: '轮换 Token',
        rotateHint: '轮换后立即写入 0600 独立文件，旧 Token 立刻失效，MCP 无需重启。',
        windowsRotateHint: '轮换后立即更新 Token 文件，旧 Token 立刻失效，MCP 无需重启。',
        mcpTitle: 'Antigravity MCP 配置（mcp_config.json）',
        mcpHint: '不含明文密钥；复制到 ~/.gemini/config/mcp_config.json 即可让 Antigravity 接入。',
        copy: '复制配置',
        copied: '已复制',
        webLogin: '本机 Web 浏览器登录',
        webLoginHint: '在 Antigravity 内置浏览器（+ → 浏览器）中粘贴并打开一次，之后即可直接打开 agy-dsh 聚焦链接。会话 Cookie 默认有效期为 30 天。',
        webLoginWarning: '链接包含本机登录凭据，请勿分享。',
        webLoginCopy: '复制本机登录链接',
        webLoginCopying: '正在复制…',
        webLoginFailed: '无法复制登录链接。请检查本机 Web 服务和剪贴板权限后重试。',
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
        focusLock: 'Lock to AGY conversation',
        focusAll: 'Show all sessions',
        focusResume: 'Back to AGY focus',
        focusExit: 'Exit AGY lock',
        focusSwitch: 'Switch AGY conversation',
        focusRebind: 'Rebind',
        focusTitle: 'AGY focus',
        focusHint: 'Filters this tab only. It does not change access or authorization.',
        focusTarget: 'AGY conversation',
        focusChoose: 'Choose an AGY conversation',
        focusManual: 'AGY conversation ID',
        focusEmpty: 'No DSH sessions are bound to this AGY conversation. Start a new session, then authorize and bind it from its header.',
        focusOpen: 'Open session',
        focusCurrent: 'Current',
        focusCurrentSession: 'Current session',
        focusViewingOther: 'Viewing',
        focusUnauthorizedSession: 'Unauthorized session',
        focusNew: 'New session',
        focusSession: 'Authorized DSH session',
        focusSelectSession: 'Choose a DSH session to bind',
        focusOtherProject: 'Other projects',
        focusBind: 'Bind',
        focusUnbind: 'Unbind',
        focusForce: 'Confirm rebind',
        focusConflict: 'This DSH session is already bound to:',
        focusReplaceWith: 'New binding:',
        focusConfirmText: 'Rebinding replaces the previous AGY conversation for this DSH session.',
        focusAuthorizeBind: 'Bind an AGY conversation when authorizing',
        focusUnbound: 'Do not bind',
        focusBound: 'Bound to AGY',
        focusCancel: 'Cancel',
        headerDesc: 'Allow a local MCP client to steer, cancel, inspect, and approve explicitly authorized DSH sessions. Never creates new sessions.',
        badgePrefix: 'From external MCP',
        agyBadge: 'From Antigravity',
        recentPeers: 'Recent AGY conversations',
        noPeers: 'No recent contacts',
        onlineRelays: 'Online relays',
        noRelays: 'No relays online',
        surface_app: 'App',
        surface_cli: 'CLI',
        surface_ide: 'IDE',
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
        pipeEnable: 'Enable Windows named pipe bridge',
        globalEnableHint: 'Listens only on a private local Unix socket (0700 dir / 0600 socket) with no TCP ports. Disabling closes immediately.',
        pipeEnableHint: 'Listens only on a local Windows named pipe, with no TCP ports. Disabling or unloading disconnects clients immediately.',
        enableBridge: 'Enable bridge',
        disableBridge: 'Disable bridge',
        statusListening: 'Listening',
        statusStopped: 'Stopped',
        socketLabel: 'Private socket path',
        pipeLabel: 'Local named pipe path',
        endpointLabel: 'Endpoint file path',
        tokenLabel: 'Bridge token',
        tokenSet: 'Configured',
        pushTitle: 'Push to an Antigravity conversation',
        pushStart: 'Enable global push now',
        pushStop: 'Disable global push now',
        rowStart: 'Use global settings now',
        rowStop: 'Disable push for this session now',
        switchHint: 'Switches apply immediately using saved settings. Changes below remain drafts.',
        appliedEnabled: 'Global push switch',
        appliedMode: 'Applied transport',
        onValue: 'On',
        offValue: 'Off',
        pausedLabel: 'Paused delivery channels',
        yesValue: 'Yes',
        noValue: 'No',
        CONNECT_UNAVAILABLE: 'agentapi could not connect. The message was not delivered.',
        LEASE_UNUSED: 'The lease expired before the sidecar opened the delivery channel. The message was not delivered.',
        pushHint: 'Send selected notifications back to the originating AGY conversation identified by replyTo. Neither a global nor a per-session static destination is required for replies.',
        pushMode: 'Transport',
        direct: 'Direct',
        sidecar: 'Sidecar',
        transportHint: 'Direct requires DSH to inherit the AGY environment. For a standalone desktop, choose sidecar and start it in the target AGY environment.',
        agentapiPath: 'agentapi executable path (starting with / or ~/)',
        windowsAgentapiPath: 'agentapi path (e.g. C:\\Tools\\agentapi.bat or ~/bin/agentapi.exe)',
        defaultConversationId: 'Default static AGY destination ID (optional)',
        eventsLabel: 'Events to send',
        turnEnd: 'Turn ended',
        approvalRequest: 'Approval request',
        questionRequest: 'Question request',
        sessionPush: 'Push for this session',
        inherit: 'Use global settings',
        off: 'Off for this session',
        conversationId: 'Static AGY destination ID for this session (optional)',
        idFormat: 'Up to 128 characters. Start with an ASCII letter or number; dots, underscores, colons and hyphens are also allowed after it.',
        pushSave: 'Save push settings',
        pushDiscard: 'Discard changes',
        pushSaved: 'Push settings saved.',
        pushFailed: 'Push settings were not saved. Check the configuration and session authorization, then retry.',
        pushReady: 'Replies to the originating AGY conversation are permitted. Delivery depends on a matching AGY connection.',
        pushNotReady: 'Replies are disabled for this session. Check the bridge, push and session switches.',
        sidecarTitle: 'AGY sidecar config (sidecar.json)',
        sidecarHint: 'Save this snippet to ~/.gemini/config/sidecars/dsh-external-bridge-push/sidecar.json, then enable it manually under AGY Automations → Sidecars. No secrets are needed in the file.',
        copyFailed: 'Copy failed. Select and copy the snippet below.',
        pushStatus: 'Push status',
        queueLength: 'Queue length',
        backoffUntil: 'Backoff until',
        lastSuccessAt: 'Last success',
        lastError: 'Last error',
        INVALID_JOB: 'Invalid agentapi path, destination, title or message.',
        MISSING_ENV: 'ANTIGRAVITY_LS_ADDRESS or ANTIGRAVITY_CSRF_TOKEN may be missing. Start the sidecar from Antigravity; do not copy credentials.',
        CLI_NOT_FOUND: 'agentapi executable not found. Check its configured path.',
        CLI_DENIED: 'Permission to execute agentapi was denied.',
        SPAWN_BUSY: 'Local resources unavailable before agentapi started.',
        CLI_FAILED: 'agentapi returned an error. Delivery was not confirmed.',
        DELIVERY_UNKNOWN: 'Delivery outcome unknown. Check the destination before resending.',
        ABORTED: 'Delivery cancelled. An already accepted message cannot be recalled.',
        CURSOR_UNAVAILABLE: 'Push cursor unavailable.',
        CURSOR_FULL: 'Push cursor capacity reached.',
        QUEUE_FULL: 'Push queue is full.',
        recent: 'Recent deliveries',
        pushEmpty: 'No deliveries yet.',
        sent: 'Sent',
        retry: 'Retry scheduled',
        failed: 'Failed',
        cancelled: 'Cancelled',
        dropped: 'Dropped',
        auditOk: 'OK',
        auditDenied: 'Denied',
        approval: 'Approval',
        question: 'Question',
        tokenUnset: 'Not generated yet (created on enable)',
        rotateToken: 'Rotate token',
        rotateHint: 'Writes a new 0600 token file immediately; old tokens stop working at once.',
        windowsRotateHint: 'Replaces the token file and invalidates the old token immediately. No MCP restart is needed.',
        mcpTitle: 'Antigravity MCP config (mcp_config.json)',
        mcpHint: 'Contains no plaintext secret; add to ~/.gemini/config/mcp_config.json.',
        copy: 'Copy config',
        copied: 'Copied',
        webLogin: 'Local Web browser login',
        webLoginHint: 'Open the copied link once in Antigravity’s built-in browser (+ → Browser). Then agy-dsh focus links open directly. The session cookie lasts 30 days by default.',
        webLoginWarning: 'This link contains local login credentials. Do not share it.',
        webLoginCopy: 'Copy local login link',
        webLoginCopying: 'Copying…',
        webLoginFailed: 'Could not copy the login link. Check the local Web server and clipboard permissions, then try again.',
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
.eb-root{overflow-wrap:anywhere}
.eb-form,.eb-field{display:grid;gap:6px;min-width:0}
.eb-form{border:0;margin:0;padding:0;gap:10px}
.eb-field input,.eb-field select{width:100%;min-width:0;padding:6px 8px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit}
.eb-events{display:flex;gap:12px;flex-wrap:wrap;min-width:0;margin:0;border:1px solid var(--dsw-alias-border-l1);border-radius:8px}
.eb-row.eb-start{justify-content:flex-start}
.eb-stats{display:grid;gap:8px 16px;grid-template-columns:repeat(auto-fit,minmax(min(140px,100%),1fr));margin:0}
.eb-stats dd{margin:0}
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
.eb-focus{max-height:100%;overflow:auto;min-width:0;padding:8px;gap:8px}
.eb-focus .eb-btn{max-width:100%;overflow-wrap:anywhere}
.eb-focus-chooser{width:min(390px,calc(100% - 24px));max-height:calc(100dvh - 24px);box-sizing:border-box;overflow:auto;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);border-radius:12px}
.eb-focus-chooser::backdrop{background:var(--dsw-alias-bg-overlay)}
.eb-focus-entry{margin:4px;min-width:30px}
:is(div,section):has(>.eb-focus-rail),:is(div,section):has(>*>.eb-focus-rail){flex-direction:column;align-items:center;gap:4px}
.eb-focus-rail{display:grid;place-items:center;flex:none;width:36px;height:36px;margin:4px 2px;padding:0;border:0;border-radius:var(--dsw-radius-md,12px);background:transparent;color:var(--dsw-alias-label-primary);cursor:pointer}
.eb-focus-rail[data-locked]{color:var(--dsw-alias-brand-primary);background:color-mix(in srgb,var(--dsw-alias-brand-primary) 12%,transparent)}
.eb-focus-rail:hover{background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-2))}
.eb-focus-rail:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}
.eb-focus-list{gap:6px}
.eb-focus-list .eb-item{padding:8px}
.eb-focus-list .eb-item[data-active=true]{border-color:var(--dsw-alias-brand-primary);box-shadow:inset 3px 0 0 var(--dsw-alias-brand-primary);background:color-mix(in srgb,var(--dsw-alias-brand-primary) 8%,transparent)}
.eb-pill[data-active=true]{color:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary);background:color-mix(in srgb,var(--dsw-alias-brand-primary) 10%,transparent)}
.eb-focus button:focus-visible,.eb-focus select:focus-visible,.eb-focus-chooser :is(button,input,select):focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
@media(pointer:coarse){.eb-focus .eb-btn,.eb-focus-entry,.eb-focus-chooser .eb-btn{min-height:44px}}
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
        throw Object.assign(new Error(data?.error || `HTTP ${res.status}`), { code: data?.code, status: res.status, boundTo: data?.boundTo });
      }
      return data;
    }

    function agyId(value) {
      return typeof value === 'string' && value.length <= 128 && /^[A-Za-z0-9]/.test(value)
        && !/[^A-Za-z0-9._:-]/.test(value) ? value : '';
    }

    function hashFocus() {
      const values = new URLSearchParams(window.location.hash.slice(1)).getAll('agy');
      return values.length ? (values.length === 1 ? agyId(values[0]) : '') : null;
    }

    function storedFocus(key) {
      try { return agyId(window.sessionStorage.getItem(key)); }
      catch { return ''; }
    }

    function saveFocus(key, id) {
      try {
        if (id) window.sessionStorage.setItem(key, id);
        else window.sessionStorage.removeItem(key);
      } catch { /* Storage is optional; in-memory and URL state still apply. */ }
    }

    function writeFocusHash(id) {
      const current = hashFocus();
      if (id ? current === id : current === null) return;
      // Leave unrelated fragment segments byte-for-byte unchanged.
      const fields = window.location.hash.slice(1).split('&').filter(part => part && !new URLSearchParams(part).has('agy'));
      if (id) fields.push('agy=' + encodeURIComponent(id));
      const next = window.location.pathname + window.location.search + (fields.length ? '#' + fields.join('&') : '');
      window.history.replaceState(window.history.state, '', next);
    }

    const noopSubscribe = () => () => {};
    const noSessionList = () => null;

    function createActiveSession() {
      let current = null;
      const listeners = new Set();
      const publish = () => { for (const listener of listeners) listener(); };
      return {
        get: () => current?.sessionId ?? null,
        subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
        enter(sessionId) {
          const previous = current?.sessionId;
          const entry = current = { sessionId };
          if (previous !== sessionId) publish();
          return () => {
            // A replaced header can unmount after its successor has mounted.
            if (current !== entry) return;
            current = null;
            publish();
          };
        },
      };
    }

    function isBridgeSnapshot(next) {
      return next?.ok === true && Array.isArray(next.authorizedSessions) && Array.isArray(next.agyConversations);
    }

    function mergeSessionInfo(previous, next, sessionId) {
      const row = next.authorizedSessions.find(item => item.sessionId === sessionId);
      return { ...previous, enabled: next.enabled ?? previous.enabled, listening: next.listening ?? previous.listening,
        authorized: Boolean(row), allowApproval: row?.allowApproval ?? true, authorizedAt: row?.authorizedAt ?? null,
        boundTo: previous.eligible ? row?.boundTo ?? null : null, sessionPush: row?.push ?? null,
        live: row?.live ?? null, status: row?.status ?? null, agyConversations: next.agyConversations,
        pushEnabled: previous.eligible && row?.pushEnabled === true, recentPeers: previous.eligible ? row?.recentPeers ?? [] : [] };
    }

    function createFocusState() {
      let locked = hashFocus() ?? storedFocus(FOCUS_KEY);
      let shown = Boolean(locked && storedFocus(SHOW_ALL_KEY) !== locked);
      let revision = 0;
      const listeners = new Set();
      const bindingListeners = new Set();
      const update = (id, visible) => {
        saveFocus(FOCUS_KEY, id);
        saveFocus(SHOW_ALL_KEY, id && !visible ? id : '');
        if (locked === id && shown === visible) return;
        locked = id;
        shown = visible;
        ++revision;
        for (const listener of listeners) listener();
      };
      update(locked, shown);
      return {
        get: () => shown ? locked : '',
        getLocked: () => locked,
        getRevision: () => revision,
        subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
        onHashChange() {
          const id = hashFocus() ?? '';
          if (id !== locked) update(id, Boolean(id));
        },
        set(id) {
          const valid = agyId(id);
          if (!valid) return;
          writeFocusHash(valid);
          update(valid, true);
        },
        showAll() { update(locked, false); },
        resume() { if (locked) update(locked, true); },
        exit() { writeFocusHash(''); update('', false); },
        bindingChanged(origin, snapshot) {
          const next = isBridgeSnapshot(snapshot) ? snapshot : undefined;
          for (const item of bindingListeners) if (item.owner !== origin) item.refresh(next);
        },
        onBindingChanged(owner, refresh) {
          const item = { owner, refresh };
          bindingListeners.add(item);
          return () => bindingListeners.delete(item);
        },
      };
    }

    const rowId = row => row?.id ?? row?.conversationId ?? '';
    const rowTitle = row => row?.title && row.title !== rowId(row) ? row.title : '';

    function agyLabel(row, peers = []) {
      const id = rowId(row);
      const title = rowTitle(row);
      if (!title) return id;
      const collisions = peers.filter(peer => rowId(peer) !== id && rowTitle(peer) === title);
      if (!collisions.length) return title;
      let length = Math.min(8, id.length);
      while (length < id.length && collisions.some(peer => rowId(peer).slice(0, length) === id.slice(0, length))) ++length;
      return title + ' · ' + id.slice(0, length);
    }

    function agyFullLabel(row) {
      const id = rowId(row);
      const title = rowTitle(row);
      return title ? title + ' · ' + id : id;
    }

    function AgyLabel({ row, peers }) {
      return h('span', { title: agyFullLabel(row) }, agyLabel(row, peers));
    }

    function bindingPayload(id, rows) {
      const candidate = rows?.find(row => row.id === id);
      return { conversationId: id, ...(candidate?.title ? { title: candidate.title } : {}),
        ...(['app', 'cli', 'ide'].includes(candidate?.surface) ? { surface: candidate.surface } : {}) };
    }

    function AgySelect({ rows, selected, setSelected, fallbackId, caption, empty, disabled, t }) {
      const byId = new Map((rows ?? []).filter(row => agyId(row.id)).map(row => [row.id, row]));
      if (fallbackId && !byId.has(fallbackId)) byId.set(fallbackId, { id: fallbackId });
      const options = [...byId.values()];
      return h('label', { className: 'eb-field' }, t(caption), h('select', {
        value: selected, disabled, onChange: (event) => setSelected(event.target.value),
        title: selected ? agyFullLabel(byId.get(selected)) : undefined,
      }, h('option', { value: '' }, t(empty)), options.map(row =>
        h('option', { key: row.id, value: row.id, title: agyFullLabel(row) }, agyLabel(row, options)))));
    }

    function useBridgeStatus(focus) {
      const [data, setData] = React.useState(null);
      const [error, setError] = React.useState('');
      const [pending, setPending] = React.useState(true);
      const controller = React.useRef(null);
      const sequence = React.useRef(0);
      const owner = React.useRef(null);
      const invalidate = React.useCallback(() => {
        controller.current?.abort();
        controller.current = null;
        setPending(false);
        return ++sequence.current;
      }, []);
      const accept = React.useCallback((next, expected) => {
        if (sequence.current !== expected) return;
        setData(next);
        setError('');
      }, []);
      const reload = React.useCallback(async () => {
        ++sequence.current;
        controller.current?.abort();
        const request = controller.current = new AbortController();
        setPending(true);
        try {
          const next = await apiFetch('/status', { signal: request.signal });
          if (!request.signal.aborted) { setData(next); setError(''); }
        } catch (cause) {
          if (!request.signal.aborted) setError(cause.message);
        } finally {
          if (!request.signal.aborted) { controller.current = null; setPending(false); }
        }
      }, []);
      React.useEffect(() => {
        const dispose = focus.onBindingChanged(owner, next => {
          if (next) accept(next, invalidate());
          else void reload();
        });
        void reload();
        return () => { ++sequence.current; controller.current?.abort(); dispose(); };
      }, [focus, reload, accept, invalidate]);
      return { data, error, pending, reload, invalidate, accept, owner };
    }

    function FocusEntry({ wide, focus, t }) {
      const active = React.useSyncExternalStore(focus.subscribe, focus.get);
      const locked = React.useSyncExternalStore(focus.subscribe, focus.getLocked);
      const [open, setOpen] = React.useState(false);
      const trigger = React.useRef(null);
      const text = t(active ? 'focusAll' : locked ? 'focusResume' : 'focusLock');
      return h(React.Fragment, null,
        h('button', { type: 'button', className: wide ? 'eb-btn eb-focus-entry' : 'eb-focus-rail', ref: trigger, title: text, 'aria-label': text,
          'data-locked': !wide && locked ? '' : undefined,
          onClick: () => active ? focus.showAll() : locked ? focus.resume() : setOpen(true) }, wide ? text
          : h('svg', { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.75,
            strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: 'false' },
            h('path', { d: 'M8 3H5a2 2 0 0 0-2 2v3m13-5h3a2 2 0 0 1 2 2v3M3 16v3a2 2 0 0 0 2 2h3m13-5v3a2 2 0 0 1-2 2h-3' }),
            h('circle', { cx: 12, cy: 12, r: 3 }))),
        wide && locked && !active && h('button', { type: 'button', className: 'eb-btn eb-focus-entry', title: t('focusExit'), 'aria-label': t('focusExit'),
          onClick: focus.exit }, t('focusExit')),
        open && !locked && h(FocusChooser, { focus, trigger, t, close: () => setOpen(false) }));
    }

    function FocusChooser({ focus, trigger, t, close }) {
      const dialog = React.useRef(null);
      const [selected, setSelected] = React.useState('');
      const [manual, setManual] = React.useState('');
      const { data, error, pending, reload } = useBridgeStatus(focus);
      const title = React.useId();
      React.useLayoutEffect(() => {
        const element = dialog.current;
        element.showModal();
        return () => { if (element.open) element.close(); trigger.current?.focus(); };
      }, [trigger]);
      const target = manual.trim() ? agyId(manual.trim()) : selected;
      return h('dialog', { ref: dialog, className: 'eb-focus-chooser', 'aria-labelledby': title,
        onCancel: event => { event.preventDefault(); close(); } },
        h('form', { className: 'eb-root', onSubmit: event => { event.preventDefault(); if (target) { focus.set(target); close(); } } },
          h('h2', { id: title, className: 'eb-title' }, t('focusLock')),
          h('p', { className: 'eb-muted' }, t('focusHint')),
          pending && h('p', { role: 'status', className: 'eb-muted' }, t('loading')),
          error && h('div', { className: 'eb-row' }, h('p', { role: 'alert', className: 'eb-alert' }, error),
            h('button', { type: 'button', className: 'eb-btn', onClick: reload }, t('refresh'))),
          h(AgySelect, { rows: data?.agyConversations, selected, setSelected, caption: 'focusTarget', empty: 'focusChoose', t }),
          h('label', { className: 'eb-field' }, t('focusManual'), h('input', { value: manual, maxLength: 128, spellCheck: false,
            title: t('idFormat'), onChange: event => setManual(event.target.value) })),
          h('div', { className: 'eb-row eb-start' }, h('button', { type: 'submit', className: 'eb-btn eb-btn-primary', disabled: !target }, t('focusLock')),
            h('button', { type: 'button', className: 'eb-btn', onClick: close }, t('focusCancel')))));
    }

    function FocusedSidebar({ focus, activeSession, uiWorkspace, sessions, wide, useSectionScroller, useRemoteAccess, useWorkspaces, t }) {
      const id = React.useSyncExternalStore(focus.subscribe, focus.get);
      const activeSessionId = React.useSyncExternalStore(activeSession.subscribe, activeSession.get);
      const sessionList = React.useSyncExternalStore(
        sessions?.list?.subscribe ?? noopSubscribe,
        sessions?.list?.getSnapshot ?? noSessionList,
      );
      const archived = new Set((useWorkspaces ?? (() => []))(state => state.archivedSessionIds));
      const scroller = (useSectionScroller ?? (() => null))();
      const canStart = (useRemoteAccess ?? (() => false))('session/create');
      const revision = React.useSyncExternalStore(focus.subscribe, focus.getRevision);
      const { data, error, pending, reload, invalidate, accept, owner } = useBridgeStatus(focus);
      const [operation, setOperation] = React.useState(null);
      const { selected = '', error: operationError = '', conflict: pendingConflict, busy = false } = operation?.revision === revision ? operation : {};
      const current = () => focus.getRevision() === revision;
      const change = patch => {
        if (current()) setOperation(previous => ({ ...(previous?.revision === revision ? previous : {}), ...patch, revision }));
      };
      const opened = React.useRef(null);
      const resolution = React.useRef(null);
      const rows = (data?.authorizedSessions ?? []).filter(row => !row.archived && !archived.has(row.sessionId));
      const matches = id ? rows.filter(row => row.boundTo?.conversationId === id) : [];
      const matchId = matches.length === 1 ? matches[0].sessionId : null;
      const viewingOutsideFocus = data && activeSessionId && !matches.some(row => row.sessionId === activeSessionId);
      const viewingRow = viewingOutsideFocus ? rows.find(row => row.sessionId === activeSessionId) : undefined;
      const viewingTitle = viewingRow?.title;
      const sessionReady = sessionId => !sessionList || Boolean(sessionList.byId?.[sessionId]);
      const openSession = (sessionId) => {
        if (!current() || !sessionReady(sessionId)) return;
        opened.current = revision;
        try {
          uiWorkspace.openSession(sessionId);
          setOperation(previous => previous?.revision === revision && previous.error ? { ...previous, error: '' } : previous);
        } catch (cause) { change({ error: cause.message }); }
      };
      const matchReady = matchId && sessionReady(matchId);
      React.useEffect(() => {
        if (opened.current === revision || !matchId || error || pending || !matchReady) return;
        openSession(matchId);
      }, [uiWorkspace, revision, matchId, error, pending, matchReady]);
      React.useEffect(() => () => resolution.current?.abort(), []);
      async function mutate(path, payload) {
        if (!current() || resolution.current) return;
        const request = resolution.current = new AbortController();
        const expected = invalidate();
        change({ busy: true, error: '', conflict: null });
        try {
          const next = await apiFetch(path, { method: 'POST', body: JSON.stringify(payload), signal: request.signal });
          if (request.signal.aborted) return;
          accept(next, expected);
          change({ selected: '' });
          focus.bindingChanged(owner, next);
        } catch (cause) {
          if (request.signal.aborted || !current()) return;
          if (path === '/sessions/bind' && !payload.force && cause.status === 409 && agyId(cause.boundTo?.conversationId)) {
            change({ conflict: { payload, previous: cause.boundTo } });
          } else change({ error: cause.message });
        } finally {
          if (resolution.current === request) resolution.current = null;
          if (!request.signal.aborted) change({ busy: false });
        }
      }
      const bindable = rows.filter(row => row.boundTo?.conversationId !== id);
      const selectedRow = bindable.find(row => row.sessionId === selected);
      const conflict = selectedRow && pendingConflict;
      if (!id || !wide) return null;

      const projectName = value => typeof value === 'string' ? value.trim() : '';
      const preferredProject = projectName(data?.agyConversations?.find(row => row.id === id)?.projectName).toLowerCase();
      const projects = new Map();
      const ungrouped = [];
      for (const row of bindable) {
        const option = h('option', { key: row.sessionId, value: row.sessionId,
          title: row.boundTo ? agyFullLabel(row.boundTo) : row.sessionId },
        (row.title || row.sessionId) + (row.boundTo ? ' · ' + t('focusBound') + ': ' + agyLabel(row.boundTo) : ''));
        const label = projectName(row.project);
        if (!label) { ungrouped.push(option); continue; }
        const key = label.toLowerCase();
        if (!projects.has(key)) projects.set(key, { label, options: [] });
        projects.get(key).options.push(option);
      }
      const bindingOptions = projects.size ? [...projects].sort(([left, a], [right, b]) =>
        Number(right === preferredProject) - Number(left === preferredProject)
        || a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }))
        .map(([key, group]) => h('optgroup', { key: 'project:' + key, label: group.label }, group.options)) : ungrouped;
      if (projects.size && ungrouped.length) bindingOptions.push(h('optgroup', { key: 'ungrouped', label: t('focusOtherProject') }, ungrouped));
      return h('section', { className: 'eb-root eb-focus', ref: scroller?.bindScrollerRef, 'aria-label': t('focusTitle') },
        h('h2', { className: 'eb-title' }, t('focusTitle')),
        h(AgySelect, { rows: data?.agyConversations, selected: id, setSelected: focus.set, fallbackId: id,
          caption: 'focusSwitch', empty: 'focusChoose', disabled: busy, t }),
        h('p', { className: 'eb-muted' }, t('focusHint')),
        h('div', { className: 'eb-row eb-start' },
          h('button', { type: 'button', className: 'eb-btn', onClick: focus.showAll }, t('focusAll')),
          h('button', { type: 'button', className: 'eb-btn', onClick: focus.exit }, t('focusExit')),
          canStart && h('button', { type: 'button', className: 'eb-btn', onClick: () => {
            opened.current = revision;
            uiWorkspace.startSession();
          } }, t('focusNew')),
          h('button', { type: 'button', className: 'eb-btn', disabled: pending || busy, onClick: reload }, t('refresh'))),
        (error || operationError) && h('p', { role: 'alert', className: 'eb-alert' }, operationError || error),
        !data && !error && h('p', { role: 'status', className: 'eb-muted' }, t('loading')),
        data && !pending && !error && matches.length === 0 && h('p', { className: 'eb-muted' }, t('focusEmpty')),
        viewingOutsideFocus && h('p', { className: 'eb-muted',
          title: viewingTitle ? viewingTitle + ' · ' + activeSessionId : activeSessionId },
          t('focusViewingOther'), ': ', viewingRow ? viewingTitle || activeSessionId : t('focusUnauthorizedSession')),
        matches.length > 0 && h('ul', { className: 'eb-list eb-focus-list' }, matches.map(row => {
          const active = Boolean(activeSessionId && row.sessionId === activeSessionId);
          return h('li', { key: row.sessionId, className: 'eb-item', 'data-active': active ? 'true' : undefined,
            'aria-current': active ? 'true' : undefined },
          h('div', { className: 'eb-row' },
            h('strong', null, row.title || row.sessionId),
            active && h('span', { className: 'eb-pill', 'data-active': 'true' }, t('focusCurrent'))),
          h('div', { className: 'eb-row eb-start' },
            h('button', { type: 'button', className: 'eb-btn', title: row.title || row.sessionId, disabled: active || !sessionReady(row.sessionId),
              onClick: () => { if (activeSession.get() !== row.sessionId) openSession(row.sessionId); } }, t(active ? 'focusCurrentSession' : 'focusOpen')),
            h('button', { type: 'button', className: 'eb-btn', disabled: busy || Boolean(error),
              onClick: () => void mutate('/sessions/unbind', { sessionId: row.sessionId }) }, t('focusUnbind'))));
        })),
        bindable.length > 0 && h('form', { className: 'eb-form', onSubmit: event => {
          event.preventDefault();
          if (!current() || !selectedRow || busy || conflict || error) return;
          const payload = { sessionId: selected, ...bindingPayload(id, data?.agyConversations) };
          if (selectedRow.boundTo) change({ conflict: { payload, previous: selectedRow.boundTo } });
          else void mutate('/sessions/bind', payload);
        } },
          h('label', { className: 'eb-field' }, t('focusSession'), h('select', { value: selectedRow ? selected : '', disabled: busy || Boolean(conflict),
            onChange: event => change({ selected: event.target.value, conflict: null, error: '' }) },
           h('option', { value: '' }, t('focusSelectSession')), bindingOptions)),
          h('button', { type: 'submit', className: 'eb-btn eb-btn-primary', disabled: busy || Boolean(conflict || error) || !selectedRow },
            t(selectedRow?.boundTo ? 'focusRebind' : 'focusBind'))),
        conflict && h(RebindConfirm, { conflict, t, cancel: () => change({ conflict: null }),
          confirm: () => void mutate('/sessions/bind', { ...conflict.payload, force: true }) }));
    }

    function RebindConfirm({ conflict, t, cancel, confirm }) {
      return h('section', { className: 'eb-item', role: 'group', 'aria-label': t('focusForce') },
        h('p', { role: 'alert', className: 'eb-alert' }, t('focusConflict'), ' ', h(AgyLabel, { row: conflict.previous, peers: [conflict.payload] })),
        h('p', { className: 'eb-muted' }, t('focusReplaceWith'), ' ', h(AgyLabel, { row: conflict.payload, peers: [conflict.previous] })),
        h('p', { className: 'eb-muted' }, t('focusConfirmText')),
        h('div', { className: 'eb-row eb-start' },
          h('button', { type: 'button', className: 'eb-btn eb-btn-danger', onClick: confirm }, t('focusForce')),
          h('button', { type: 'button', className: 'eb-btn', onClick: cancel }, t('focusCancel'))));
    }

    function senderId(source) {
      return source?.kind === SOURCE ? agyId(source.senderConversationId) || null : null;
    }

    function displayedContent({ source, content }) {
      const id = senderId(source);
      if (!id || !Array.isArray(content)) return content;
      const i = content.findIndex(block => block?.type === 'text');
      const text = content[i]?.text;
      const prefix = `[From Antigravity: ${id}]\n\n`;
      if (typeof text !== 'string' || !text.startsWith(prefix)) return content;
      const displayed = content.slice();
      displayed[i] = { ...content[i], text: text.slice(prefix.length) };
      return displayed;
    }

    function surfaceName(surface, t) {
      return ['app', 'cli', 'ide'].includes(surface) ? t(`surface_${surface}`) : '';
    }

    function RecentPeers({ peers, t }) {
      if (!peers) return null;
      return h('details', { style: { fontSize: 12, overflowWrap: 'anywhere' } },
        h('summary', null, `${t('recentPeers')} (${peers.length})`),
        peers.length === 0 ? h('p', null, t('noPeers')) : h('ul', null, peers.slice(0, 5).map(p =>
          h('li', { key: p.conversationId, title: agyFullLabel(p) }, [agyLabel(p), surfaceName(p.surface, t),
            Number.isFinite(p.lastAt) && new Date(p.lastAt).toLocaleString()].filter(Boolean).join(' · ')))));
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
          content: displayedContent(event.data),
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

    function SessionHeaderControl({ sessionId, t, focus, activeSession }) {
      React.useEffect(() => sessionId ? activeSession.enter(sessionId) : undefined, [activeSession, sessionId]);
      const target = React.useSyncExternalStore(focus.subscribe, focus.get);
      const scopeRevision = React.useSyncExternalStore(focus.subscribe, focus.getRevision);
      const isCurrentScope = () => focus.getRevision() === scopeRevision;
      const [selection, saveSelection] = React.useState(null);
      const bindSelection = selection?.revision === scopeRevision ? selection.value : null;
      const setBindSelection = value => { if (isCurrentScope()) saveSelection({ revision: scopeRevision, value }); };
      const bindId = bindSelection ?? target;
      const [pendingConflict, setConflict] = React.useState(null);
      const conflict = pendingConflict?.revision === scopeRevision ? pendingConflict : null;
      const [open, setOpen] = React.useState(false);
      const [info, setInfo] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const [error, setError] = React.useState('');
      const [position, setPosition] = React.useState(null);
      const triggerRef = React.useRef(null);
      const panelRef = React.useRef(null);
      const aliveRef = React.useRef(true);
      const busyRef = React.useRef(false);
      const requestSeq = React.useRef(0);
      const hasInfo = React.useRef(false);
      const refreshAfterWrite = React.useRef(false);
      const panelId = React.useId();

      const refresh = React.useCallback(async () => {
        if (!sessionId) return;
        if (busyRef.current) { refreshAfterWrite.current = true; return; }
        const seq = ++requestSeq.current;
        try {
          const data = await apiFetch(`/session?sessionId=${encodeURIComponent(sessionId)}`);
          if (aliveRef.current && requestSeq.current === seq) {
            hasInfo.current = true;
            setInfo(data);
            setError('');
          }
        } catch (err) {
          if (aliveRef.current && requestSeq.current === seq) setError(err.message || t('error'));
        }
      }, [sessionId, t]);

      React.useEffect(() => {
        aliveRef.current = true;
        void refresh();
        const dispose = focus.onBindingChanged(requestSeq, next => {
          if (busyRef.current) {
            ++requestSeq.current;
            refreshAfterWrite.current = true;
          } else if (next && hasInfo.current) {
            ++requestSeq.current; // A pending GET cannot overwrite this snapshot.
            setInfo(previous => mergeSessionInfo(previous, next, sessionId));
            setError('');
          } else void refresh();
        });
        return () => { aliveRef.current = false; ++requestSeq.current; dispose(); };
      }, [focus, refresh, sessionId]);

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

      const mutate = async (payload, path = '/sessions/authorize') => {
        if (busyRef.current || !sessionId || !isCurrentScope()) return;
        const seq = ++requestSeq.current;
        busyRef.current = true;
        setBusy(true);
        setError('');
        setConflict(null);
        try {
          const next = await apiFetch(path, { method: 'POST', body: JSON.stringify({ sessionId, ...payload }) });
          if (aliveRef.current && requestSeq.current === seq) {
            if (isBridgeSnapshot(next) && hasInfo.current) setInfo(previous => mergeSessionInfo(previous, next, sessionId));
            else refreshAfterWrite.current = true;
          }
          if (aliveRef.current && (path !== '/sessions/authorize' || !payload.requireAuthorized)) setBindSelection(null);
          focus.bindingChanged(requestSeq, next);
        } catch (err) {
          if (aliveRef.current && isCurrentScope()) {
            if (path === '/sessions/bind' && !payload.force && err.status === 409 && agyId(err.boundTo?.conversationId)) {
              setConflict({ revision: scopeRevision, payload, previous: err.boundTo });
            } else setError(err.message || t('error'));
          }
        } finally {
          busyRef.current = false;
          if (aliveRef.current) {
            setBusy(false);
            if (refreshAfterWrite.current) { refreshAfterWrite.current = false; void refresh(); }
          }
        }
      };

      const authorized = info?.authorized === true;
      const bound = info?.boundTo;
      const triggerLabel = t(authorized ? 'triggerOn' : 'triggerOff');
      const editId = bindSelection ?? (target || bound?.conversationId || '');
      const changeBinding = () => {
        if (!isCurrentScope() || !agyId(editId) || busyRef.current || conflict || editId === bound?.conversationId) return;
        const payload = bindingPayload(editId, info.agyConversations);
        if (bound) setConflict({ revision: scopeRevision, payload, previous: bound });
        else void mutate(payload, '/sessions/bind');
      };
      return h(React.Fragment, null,
        h('button', {
          ref: triggerRef,
          type: 'button',
          'aria-expanded': open,
          'aria-controls': panelId,
          'aria-haspopup': 'dialog',
          title: bound ? triggerLabel + ' · ' + t('focusBound') + ': ' + agyFullLabel(bound) : triggerLabel,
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
        h('span', null, triggerLabel)),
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
              maxHeight: `calc(100vh - ${position.top + 8}px)`, overflowY: 'auto',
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
          info?.boundTo && h('p', { className: 'eb-muted' }, t('focusBound'), ': ', h(AgyLabel, { row: info.boundTo })),
          !info && !error && h('div', { style: { color: 'var(--dsw-alias-label-secondary)' } }, t('loading')),
          info && !info.enabled && h('div', { style: { color: 'var(--dsw-alias-state-warn-primary)', fontSize: 12 } }, t('bridgeOffHint')),
          info && !info.eligible && h('div', { style: { color: 'var(--dsw-alias-state-error-primary)', fontSize: 12 } }, t('ineligibleHint')),
          info && info.eligible && h(React.Fragment, null,
            h('div', { style: { fontSize: 12, color: authorized ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-label-secondary)' } },
              t(authorized ? 'authorizedStatus' : 'unauthorizedStatus')),
            authorized && info.sessionPush && h('div', { style: { fontSize: 12 } }, t(info.pushEnabled ? 'pushReady' : 'pushNotReady')),
            authorized && h(RecentPeers, { peers: info.recentPeers, t }),
            authorized && h('label', { style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer' } },
              h('input', {
                type: 'checkbox',
                checked: info.allowApproval === true,
                disabled: busy,
                onChange: (e) => mutate({ authorized: true, requireAuthorized: true, allowApproval: e.target.checked }),
              }),
              h('span', null, t('allowApproval'))),
            !authorized && h(AgySelect, { rows: info.agyConversations, selected: bindId, setSelected: setBindSelection,
              fallbackId: target, caption: 'focusAuthorizeBind', empty: 'focusUnbound', disabled: busy, t }),
            authorized && h(AgySelect, { rows: info.agyConversations, selected: editId, setSelected: setBindSelection,
              fallbackId: editId, caption: 'focusTarget', empty: 'focusChoose', disabled: busy || Boolean(conflict), t }),
            authorized && h('div', { className: 'eb-row eb-start' },
              h('button', { type: 'button', className: 'eb-btn', disabled: busy || Boolean(conflict) || !editId || editId === bound?.conversationId,
                onClick: changeBinding }, t(bound ? 'focusRebind' : 'focusBind')),
              bound && h('button', { type: 'button', className: 'eb-btn', disabled: busy || Boolean(conflict),
                onClick: () => void mutate({}, '/sessions/unbind') }, t('focusUnbind'))),
            authorized && conflict && h(RebindConfirm, { conflict, t, cancel: () => setConflict(null),
              confirm: () => void mutate({ ...conflict.payload, force: true }, '/sessions/bind') }),
            h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary)' } }, t('scopeHint')),
            h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
              h('button', {
                type: 'button',
                disabled: busy,
                onClick: () => mutate({ authorized: !authorized, allowApproval: authorized ? undefined : true,
                  ...(!authorized && agyId(bindId) ? { bindTo: bindingPayload(bindId, info.agyConversations) } : {}) }),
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

    const pushEvents = ['turnEnd', 'approvalRequest', 'questionRequest'];

    function PushForm({ t, settings, sessionId, busy, post, namedPipe }) {
      const [draft, setDraft] = React.useState(null);
      const [notice, setNotice] = React.useState('');
      // Overlay only edited fields: polling still updates everything else.
      const values = { ...settings, ...draft };
      const events = { ...settings.events, ...draft?.events };
      function change(patch) {
        setDraft((prev) => ({ ...prev, ...patch }));
        setNotice('');
      }
      async function save(e) {
        e.preventDefault();
        if (!draft || busy) return;
        const ok = sessionId
          ? await post('/sessions/push', { sessionId, conversationId: values.conversationId })
          : await post('/push/config', { ...draft, ...(draft.events && { events }) });
        if (ok) setDraft(null);
        setNotice(ok ? 'pushSaved' : 'pushFailed');
      }
      function field(key, control) {
        const label = namedPipe && key === 'agentapiPath' ? 'windowsAgentapiPath' : key;
        return h('label', { className: 'eb-field' }, t(label), control);
      }
      function text(key, extra = {}) {
        return field(key, h('input', { type: 'text', name: key, spellCheck: false, autoComplete: 'off',
          value: values[key] ?? '', onChange: (e) => change({ [key]: e.target.value }), ...extra }));
      }
      function check(key, checked, onChange) {
        return h('label', { key, className: 'eb-check' }, h('input', {
          type: 'checkbox', name: key, checked: !!checked, onChange: (e) => onChange(e.target.checked),
        }), t(key));
      }
      const enabled = sessionId ? settings.mode === 'inherit' : settings.enabled;
      async function toggle() {
        setNotice('');
        const ok = sessionId
          ? await post('/sessions/push', { sessionId, mode: enabled ? 'off' : 'inherit' })
          : await post('/push/config', { enabled: !enabled });
        if (!ok) setNotice('pushFailed');
      }
      const mode = !sessionId && field('pushMode', h('select', {
        name: 'mode', value: values.mode, onChange: (e) => change({ mode: e.target.value }),
      }, ['direct', 'sidecar'].map((m) => h('option', { key: m, value: m }, t(m)))));
      return h('form', { onSubmit: save, 'aria-label': t(sessionId ? 'sessionPush' : 'pushTitle') },
        h('fieldset', { className: 'eb-form', disabled: busy },
          h('div', { className: 'eb-row eb-start' },
            sessionId && h('span', null, t('sessionPush') + ': ' + t(settings.mode)),
            h('button', { type: 'button', name: 'pushSwitch', className: 'eb-btn', onClick: toggle },
              t(sessionId ? (enabled ? 'rowStop' : 'rowStart') : (enabled ? 'pushStop' : 'pushStart')))),
          h('p', { className: 'eb-muted' }, t('switchHint')),
          mode,
          !sessionId && h('p', { className: 'eb-muted' }, t('transportHint')),
          !sessionId && text('agentapiPath', { maxLength: 1024 }),
          text(sessionId ? 'conversationId' : 'defaultConversationId', { maxLength: 128, pattern: '[A-Za-z0-9][A-Za-z0-9._:\\-]{0,127}', title: t('idFormat') }),
          !sessionId && h('fieldset', { className: 'eb-events' }, h('legend', null, t('eventsLabel')),
            pushEvents.map((key) => check(key, events[key], (checked) => change({ events: { ...draft?.events, [key]: checked } })))),
          h('div', { className: 'eb-row eb-start' },
            h('button', { type: 'submit', disabled: !draft, className: 'eb-btn eb-btn-primary' }, t('pushSave')),
            draft && h('button', { type: 'button', className: 'eb-btn', onClick: () => { setDraft(null); setNotice(''); } }, t('pushDiscard')))),
        notice && h('p', { role: notice === 'pushFailed' ? 'alert' : 'status', className: notice === 'pushFailed' ? 'eb-alert' : 'eb-muted' }, t(notice)));
    }

    function PushStatus({ t, status, push }) {
      const time = (at) => Number.isFinite(at) ? new Date(at).toLocaleString() : '—';
      const relays = (status.relays ?? []).filter(r => r.count > 0 && surfaceName(r.surface, t));
      const paused = (status.pausedChannels ?? []).map(c => c === 'direct' ? t('direct') : surfaceName(c, t)).filter(Boolean);
      return h('section', { className: 'eb-card' },
        h('h3', { className: 'eb-title' }, t('pushStatus')),
        h('dl', { className: 'eb-stats' }, [
          ['appliedEnabled', t(push.enabled ? 'onValue' : 'offValue')], ['appliedMode', t(push.mode)],
          ['onlineRelays', relays.length ? relays.map(r => surfaceName(r.surface, t) + ': ' + r.count).join(' · ') : t('noRelays')],
          ['pausedLabel', paused.join(' · ') || t(status.paused ? 'yesValue' : 'noValue')], ['queueLength', status.queueLength], ['backoffUntil', time(status.backoffUntil)],
          ['lastSuccessAt', time(status.lastSuccessAt)], ['lastError', status.lastErrorCode && Object.hasOwn(dictionaries.en, status.lastErrorCode)
            ? t(status.lastErrorCode) : status.lastError || '—'],
        ].map(([key, value]) => h('div', { key }, h('dt', { className: 'eb-muted' }, t(key)), h('dd', null, value)))),
        h('strong', null, t('recent')),
        status.recent.length === 0 ? h('p', { className: 'eb-muted' }, t('pushEmpty'))
          : h('ul', { className: 'eb-list' }, status.recent.slice(0, 20).map((e, i) => h('li', { key: `${e.at}-${i}`, className: 'eb-muted' },
            `${time(e.at)} · ${e.sessionId} · ${t(e.type)} · ${t(e.status)}`))));
    }

    function ConfigSnippet({ t, title, hint, snippet, pendingLogin }) {
      const [feedback, setFeedback] = React.useState('');
      const text = typeof snippet === 'string' ? snippet : JSON.stringify(snippet, null, 2);
      async function copy() {
        pendingLogin.current?.abort(); // A late login link must not replace the copied configuration.
        try {
          await navigator.clipboard.writeText(text);
          setFeedback('copied');
        } catch {
          setFeedback('copyFailed');
        }
      }
      return h('section', { className: 'eb-card' }, h('div', { className: 'eb-row' },
        h('div', null, h('h3', { className: 'eb-title' }, t(title)), h('p', { className: 'eb-muted' }, t(hint))),
        h('button', { type: 'button', className: 'eb-btn', disabled: !text, onClick: copy }, t('copy'))),
        h('pre', { className: 'eb-code' }, text), feedback && h('p', { role: 'status', className: 'eb-muted' }, t(feedback)));
    }

    function isLocalWebOrigin(base) {
      if (typeof base !== 'string') return false;
      try {
        const url = new URL(base);
        return url.origin === base && ['http:', 'https:'].includes(url.protocol) && url.port !== '0' &&
          ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
      } catch { return false; }
    }

    function LocalWebLogin({ t, base, pendingLogin }) {
      const [feedback, setFeedback] = React.useState('');
      const copying = feedback === 'webLoginCopying';
      React.useLayoutEffect(() => () => pendingLogin.current?.abort(), [pendingLogin, base]);
      async function copy() {
        const request = new AbortController();
        pendingLogin.current?.abort();
        pendingLogin.current = request;
        setFeedback('webLoginCopying');
        try {
          // The regular settings post() saves the entire response in React state.
          const { url } = await apiFetch('/local-web-login', { method: 'POST', signal: request.signal });
          request.signal.throwIfAborted();
          const link = new URL(url);
          if (link.origin !== base || !link.searchParams.get('token')?.trim()) throw new Error();
          await navigator.clipboard.writeText(url);
          setFeedback('copied');
        } catch { setFeedback(request.signal.aborted ? '' : 'webLoginFailed'); }
        finally { if (pendingLogin.current === request) pendingLogin.current = null; }
      }
      return h('section', { className: 'eb-card' },
        h('div', { className: 'eb-row' },
          h('div', null, h('h3', { className: 'eb-title' }, t('webLogin')), h('code', { className: 'eb-muted' }, base)),
          h('button', { type: 'button', className: 'eb-btn', disabled: copying, onClick: copy },
            t(copying ? 'webLoginCopying' : 'webLoginCopy'))),
        h('p', { className: 'eb-muted' }, t('webLoginHint'), ' ', h('strong', null, t('webLoginWarning'))),
        feedback && !copying && h('p', { role: 'status', className: feedback === 'copied' ? 'eb-muted' : 'eb-alert' }, t(feedback)));
    }

    function SettingsPanel({ ctx, t, focus }) {
      React.useSyncExternalStore((fn) => ctx.locale.subscribe(fn), () => ctx.locale.getSnapshot());
      const [data, setData] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const [error, setError] = React.useState('');
      const requestSeq = React.useRef(0);
      const aliveRef = React.useRef(true);
      const busyRef = React.useRef(false);
      const pendingLogin = React.useRef(null);

      const refreshAfterWrite = React.useRef(false);
      const load = React.useCallback(async () => {
        if (busyRef.current) return;
        const seq = ++requestSeq.current;
        try {
          const next = await apiFetch('/status');
          if (aliveRef.current && seq === requestSeq.current) {
            setData(next);
            setError('');
          }
        } catch (err) {
          if (aliveRef.current && seq === requestSeq.current) setError(err.message || t('error'));
        }
      }, []);

      React.useEffect(() => {
        aliveRef.current = true;
        void load();
        const dispose = focus.onBindingChanged(requestSeq, next => {
          if (busyRef.current) {
            ++requestSeq.current;
            refreshAfterWrite.current = true;
          } else if (next) {
            ++requestSeq.current; // Ignore a poll started before this broadcast.
            setData(next);
            setError('');
          } else void load();
        });
        const timer = setInterval(() => {
          if (document.visibilityState !== 'hidden') void load();
        }, 5000);
        return () => {
          aliveRef.current = false;
          clearInterval(timer);
          dispose();
        };
      }, [focus, load]);

      const post = async (path, body = {}) => {
        if (busyRef.current) return false;
        const seq = ++requestSeq.current; // Ignore a status poll started before this mutation.
        busyRef.current = true;
        setBusy(true);
        setError('');
        try {
          const next = await apiFetch(path, { method: 'POST', body: JSON.stringify(body) });
          if (aliveRef.current && requestSeq.current === seq) setData(next);
          if (path === '/sessions/authorize' || path === '/sessions/revoke-all') focus.bindingChanged(requestSeq, next);
          return true;
        } catch (err) {
          if (aliveRef.current) setError(err.message || t('error'));
          return false;
        } finally {
          busyRef.current = false;
          if (aliveRef.current) {
            setBusy(false);
            if (refreshAfterWrite.current) { refreshAfterWrite.current = false; void load(); }
          }
        }
      };

      const tokenText = t(data?.tokenConfigured ? 'tokenSet' : 'tokenUnset');
      const namedPipe = /^\\\\[.?]\\pipe\\/i.test(data?.socketPath);

      return h('div', { className: 'eb-root' },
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
                h('h3', { className: 'eb-title' }, t(namedPipe ? 'pipeEnable' : 'globalEnable')),
                h('p', { className: 'eb-muted' }, t(namedPipe ? 'pipeEnableHint' : 'globalEnableHint'))),
              h('button', {
                type: 'button',
                className: `eb-btn ${data.enabled ? 'eb-btn-danger' : 'eb-btn-primary'}`,
                disabled: busy,
                onClick: () => post('/toggle', { enabled: !data.enabled }),
              }, t(data.enabled ? 'disableBridge' : 'enableBridge'))),
            data.serverError && h('p', { className: 'eb-alert', role: 'alert' }, data.serverError),
            h('div', null,
              h('p', { className: 'eb-muted' }, t(namedPipe ? 'pipeLabel' : 'socketLabel')),
              h('pre', { className: 'eb-code' }, data.socketPath)),
            h('div', null,
              h('p', { className: 'eb-muted' }, t('endpointLabel')),
              h('pre', { className: 'eb-code' }, data.endpointPath)),
            h('div', { className: 'eb-row' },
              h('div', null,
                h('p', { className: 'eb-muted' }, `${t('tokenLabel')}: ${tokenText}`),
                h('p', { className: 'eb-muted' }, t(namedPipe ? 'windowsRotateHint' : 'rotateHint'))),
              h('button', { type: 'button', className: 'eb-btn', disabled: busy, onClick: () => post('/token/rotate') }, t('rotateToken')))),

          isLocalWebOrigin(data.localWebBaseUrl) && h(LocalWebLogin, { t, base: data.localWebBaseUrl, key: data.localWebBaseUrl, pendingLogin }),
          h(ConfigSnippet, { t, title: 'mcpTitle', hint: 'mcpHint', snippet: data.mcpConfigSnippet, pendingLogin }),
          data.push && h('section', { className: 'eb-card' },
            h('h3', { className: 'eb-title' }, t('pushTitle')),
            h('p', { className: 'eb-muted' }, t('pushHint')),
            h(PushForm, { t, settings: data.push, busy, post, namedPipe })),
          data.sidecarConfigSnippet && h(ConfigSnippet, { t, title: 'sidecarTitle', hint: 'sidecarHint', snippet: data.sidecarConfigSnippet, pendingLogin }),
          data.pushStatus && h(PushStatus, { t, status: data.pushStatus, push: data.push }),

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
                            requireAuthorized: true,
                            allowApproval: e.target.checked,
                          }),
                        }),
                        t(item.allowApproval ? 'approvalAllowed' : 'approvalDenied')),
                      h('button', {
                        type: 'button',
                        className: 'eb-btn eb-btn-danger',
                        disabled: busy,
                        onClick: () => post('/sessions/authorize', { sessionId: item.sessionId, authorized: false }),
                      }, t('revokeOne')))),
                  h(RecentPeers, { t, peers: item.recentPeers }),
                  item.push && h(PushForm, { t, settings: item.push, sessionId: item.sessionId, busy, post }))))),

          h('section', { className: 'eb-card' },
            h('h3', { className: 'eb-title' }, `${t('pendingTitle')} (${(data.pending?.approvals?.length || 0) + (data.pending?.questions?.length || 0)})`),
            (data.pending?.approvals?.length || 0) + (data.pending?.questions?.length || 0) === 0
              ? h('p', { className: 'eb-muted' }, t('pendingNone'))
              : h('ul', { className: 'eb-list' },
                ...(data.pending?.approvals || []).map((item) => h('li', { key: `a-${item.approvalId}`, className: 'eb-item' },
                  h('strong', null, `${t('approval')} · ${item.toolName}`),
                  h('span', { className: 'eb-muted' }, `${item.sessionId.slice(0, 18)}${item.reason ? ` · ${item.reason}` : ''}`))),
                ...(data.pending?.questions || []).map((item) => h('li', { key: `q-${item.questionRequestId}`, className: 'eb-item' },
                  h('strong', null, `${t('question')} · ${item.questions?.length || 0}`),
                  h('span', { className: 'eb-muted' }, item.sessionId.slice(0, 18)))))),

          h('section', { className: 'eb-card' },
            h('h3', { className: 'eb-title' }, t('auditTitle')),
            data.audit.length === 0
              ? h('p', { className: 'eb-muted' }, t('auditEmpty'))
              : h('ul', { className: 'eb-list' },
                data.audit.slice(0, 20).map((entry, idx) => h('li', { key: `${entry.at}-${idx}`, className: 'eb-muted' },
                  `${formatTime(entry.at)} · ${t(entry.ok ? 'auditOk' : 'auditDenied')} · ${entry.action}${entry.sessionId ? ` · ${entry.sessionId.slice(0, 18)}` : ''}${entry.detail ? ` (${entry.detail})` : ''}`))))));
    }

    return {
      inject: ['slots', 'locale', 'uiConversation', 'uiWorkspace', 'sessions'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, dictionaries), 'external-bridge: locale');
        const t = ctx.locale.bind(NS);
        const focus = createFocusState();
        const activeSession = createActiveSession();

        ctx.effect(() => {
          if (typeof document === 'undefined' || !document.head) return;
          const style = document.createElement('style');
          style.dataset.externalBridge = '';
          style.textContent = css;
          document.head.append(style);
          return () => style.remove();
        }, 'external-bridge: stylesheet');

        ctx.effect(() => {
          window.addEventListener('hashchange', focus.onHashChange);
          return () => window.removeEventListener('hashchange', focus.onHashChange);
        }, 'external-bridge: tab focus');

        ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
          name: 'sidebar.footer.action', id: 'external-bridge-agy-focus', order: 30, locale: NS,
        }, (props) => h(FocusEntry, { ...props, focus, t })));

        ctx.slots.inject('sidebar.workspaces', () => {
          let dispose;
          const update = () => {
            const id = focus.get();
            if (!id) { dispose?.(); dispose = undefined; return; }
            // Shadow just the single render cell; the native occupant keeps its child declarations.
            dispose ??= ctx.slots.register({ name: 'sidebar.workspaces', priority: -1, locale: NS },
              (props) => h(FocusedSidebar, { ...props, focus, activeSession, uiWorkspace: ctx.uiWorkspace, sessions: ctx.sessions, t }));
          };
          const unsubscribe = focus.subscribe(update);
          try { update(); } catch (cause) { unsubscribe(); throw cause; }
          return () => { unsubscribe(); dispose?.(); };
        });

        ctx.effect(() => ctx.uiConversation.events.register(chatEventDefinition), 'external-bridge: chat event');

        function ExternalMessageBadge({ matched }) {
          React.useSyncExternalStore((fn) => ctx.locale.subscribe(fn), () => ctx.locale.getSnapshot());
          const mode = matched?.mode === 'followup' ? 'followup' : 'steer';
          const id = senderId(matched);
          const label = id ? [t('agyBadge'), agyLabel({ id, title: matched.senderTitle }), surfaceName(matched.senderSurface, t), mode].filter(Boolean).join(' · ')
            : t('badgePrefix') + ' · ' + mode;
          return h('div', {
            'data-external-bridge-source': mode,
            title: id ? agyFullLabel({ id, title: matched.senderTitle }) : undefined,
            style: {
              fontSize: '12px',
              lineHeight: '18px',
              color: 'var(--dsw-alias-brand-primary)',
              marginBottom: '4px',
              fontWeight: 500,
            },
          }, label);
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
        }, (props) => h(SessionHeaderControl, { ...props, focus, activeSession, t, key: props.sessionId })));

        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'external-bridge',
          order: 78,
          locale: NS,
          label: () => t('nav'),
        }, () => h(SettingsPanel, { ctx, t, focus })));
      },
    };
  },
});
