# Codex 持续模式

在主会话中用 `/persistent on` 开启，`/persistent status` 查看，`/persistent off` 关闭。开关按会话保存，跨轮保留；关闭会清空计时。仅当路由为 `openai-codex` / `gpt-6.3-astra` 且开关已打开时，模型才收到持续推进、验证结果、遇阻说明和响应中断的指令。它不是定时任务，不会在会话结束后自动唤醒模型。

## 时间与工具

- 以宿主本地系统时钟为准，统一用 UTC 表示。每轮首个匹配请求把截止时间设为当前时间加 24 小时；同轮每过 12 小时，在下次匹配请求时重新给出 24 小时。轮首、刷新时及距上次提醒满 10 分钟的请求附带当前时间。截止时间是提示，不是进程超时或运行保证。
- 主会话的时间提醒间隔由 Cordis 插件 `codex-persistent` 的 `config.reminderIntervalMs` 设置，取正安全整数，单位毫秒，默认 `600000`（10 分钟）。该值不改变 24 小时预算和 12 小时刷新周期。
- `clock_curr_time({})` 返回 `{unixMs, isoUtc, formattedUtc}`。`clock_sleep({seconds, reason?})` 在本地等待 0–86400 秒，可被 steer 或取消中断，返回 `{interrupted: boolean}`。两者仅在持续模式生效时可用。
- `codex_persistent({action})` 支持 `status | on | off`。主会话切到其他路由后只能用此工具查询或关闭，不能开启。

## 后端协议与前端交接

主会话可在任意路由下设置开关，但只有目标路由会生效。命令 `persistent` 接受空参数、`status | on | off | toggle` 或 JSON 对象。前端应显式发送 `{"action":"status"}`、`{"action":"on"}` 或 `{"action":"off"}`，避免重试导致重复翻转。

例如 `/persistent status --json` 与命令 `persistent` 的 `rawInput` 为 `{"action":"status"}` 时均请求 JSON。`ctx.commands.execute` 返回 `{commandId, result}`；若直接调用处理器，则返回内层 `result`。先检查 `result.kind === "success"`，再用 `const payload = JSON.parse(result.text)` 解析文本；确认 `payload.ok === true` 后读取 `payload.state`，不要读取 `result.state`。若 `result.kind === "error"`，`result.text` 是错误消息，不是 JSON。普通文本命令也不应按 JSON 解析。

宿主服务为 `codexPersistent.status(sessionId)` 和异步 `codexPersistent.setEnabled(sessionId, boolean)`。

会话记录 `plugin:codex-persistent/state` 重放到投影 `codexPersistent`（版本 1）。前端读取 `projectionsBySession[sessionId].values.codexPersistent`；投影尚未加载时，使用 `status` 查询，不沿用上一会话状态。`turn/start` 清空本轮计时，不重置开关。投影和响应中的 `state` 字段一致，时间均为 Unix 毫秒：

~~~ts
{
  enabled: boolean; eligible: boolean; isSubagent: boolean;
  updatedAt: number; turnStartedAt: number | null;
  deadlineAt: number | null; lastReminderAt: number | null;
}
~~~

Web 入口 `client.js` 在 `conversation.input.right` 槽位提供仅对合法主会话 + `openai-codex / gpt-6.3-astra` 可见的一键 `∞` 开关（无弹窗确认，窄屏自动收敛为图标），切换会话时重置局部状态并丢弃迟到响应，通过 `/persistent` JSON 命令同步状态。DSH 挂载时需以安装包或 Git 源形式安装（`peerDependencies` 需打包安装而非指向仓库外软链），以使 `dsh-app-boot` 正确解析宿主包。

## 安全边界

仅允许当前已加载的根 Agent 操作。委派子会话、团队成员不能通过命令或工具控制开关，也不能靠重放父会话记录获得权限。插件不改变宿主权限、审批或沙箱。

传输钩子按异步流隔离。仅匹配已启用的目标调用，且仅处理 `https://chatgpt.com/backend-api/codex/responses` 的 JSON 请求（含 zstd）及同路径 WSS 的 `response.create` 帧。发送时设 `reasoning.effort="disabled"`，缺失的 summary 补为 `"auto"`，不修改宿主的 reasoningEffort 或原始消息。

## 离线验证

在插件源码目录使用支持 `module.registerHooks` 和 zstd 的 Node.js。本机已有 DSH 0.2.2-alpha.2 构建，可直接执行以下命令，无需登录或发出真实模型请求：

~~~sh
for file in *.js *.mjs; do node --check "$file" || exit 1; done
node --test
~~~

测试优先使用正常可解析的依赖。如果其他工作树缺少这些包，请把 `DSH_TEST_RUNTIME` 指向已有 DSH 0.2.2-alpha.2 构建根目录（含 `node_modules`，不是 `node_modules` 本身），例如：

~~~sh
DSH_TEST_RUNTIME=/path/to/dsh node --test
~~~
