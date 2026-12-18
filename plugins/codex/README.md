# Codex for DeepSeek Harness

`@nbstarry/dsh-codex` 是 DSH 0.3 的单行插件（`nbstarry-codex`）。只启用这个包，不要与旧 Fast、Persistent、Codex Accounts、Overload Retry 或替代 OAuth 的插件并用。使用原生 `openai-codex` 渠道，不接管登录凭据。

## 会话控制

- **Fast**：根会话使用任何 `openai-codex` 模型时，可点输入栏的闪电，或输入 `/fast [status|on|off|toggle] [--json]`（省略参数为查询）。只在发出的 Codex 请求中添加 `service_tier: "priority"`，不改变推理强度。优先处理可能消耗更多额度，实际提速和用量由服务端决定。没有 Fast 模型工具。
- 全新空白根会话默认记录开启；换到其他渠道不会注入。恢复、已使用、带种子、分支及委派会话不写默认值。Team 成员和其他子代理按真实运行时根会话实时继承，自己的显式选择优先；不从存档中的父 ID 推断归属。
- **持续**：仅在 `openai-codex/gpt-6.3-astra` 根会话应用。保留 `/persistent [status|on|off|toggle] [--json]`、`codex_persistent`、开启后的 `clock_curr_time` 和 `clock_sleep`。保留原 `codexPersistent` 服务、投影及计时记录。开启后在适配器投影后添加持续指令、截止时间和提醒，将请求的 reasoning effort 设为 `disabled`，缺失摘要选项时用 `auto`。不会创建定时任务。
- 两个开关独立。仅处理 `chatgpt.com/backend-api/codex/responses` 的 HTTPS 请求和 WSS `response.create` 帧。传输层依赖宿主使用全局 fetch/WebSocket；其他端点、无法解码的请求或两项都关闭时原样转发。`plugin:codex-fast/state` 和 `plugin:codex-persistent/state` 为可忽略的插件记录，跨会话格式迁移时由宿主尽力保留。

## 账号和重试

在 **设置 → 模型 → Codex 账号** 添加或选择账号。需要宿主的 `llm-pi-ai` 启用 `codexAccounts: true` 并提供 `llmPiAiAccounts`；不可用时卡片会提示，不影响其他功能。仅 owner 可以读取脱敏状态，写操作还要求 `interactions=answer`。添加不自动切换，手动选择会影响所有会话下一次请求，不轮换配额。

仅将 Codex 精确匹配的过载错误（无 HTTP 状态或 503）标记为 `SERVER`，无 HTTP 状态的 WebSocket 瞬态错误标记为 `TRANSPORT`。重试次数、退避和取消由 DSH 原生策略决定。

## 插件设置

在 **插件 → Codex → 包含的组件 → Codex** 修改并保存。四项设置在线生效；并发修改会拒绝过期提交，撤销后可重新编辑。

| 设置 | 默认值 | 作用 |
| --- | --- | --- |
| `fastDefaultForNewSessions` | `true` | 只影响此后新建的空白根会话 |
| `fastInheritSubagents` | `true` | 子代理及团队成员继承 |
| `overloadRetry` | `true` | 瞬态错误分类 |
| `accountsFirstSnapshotTimeoutMs` | `10000` | 下次加载首个账号快照的超时，整数 1–120000 毫秒 |

## 离线校验

`npm test` 只跑无需第三方依赖的传输和账号界面夹具。完整套件使用 `npm run test:runtime`，环境要求如下。

使用 Node 24 和已构建的 DSH 0.3 工作区（含测试依赖）。`DSH_TEST_RUNTIME` 指向可通过 `node_modules` 解析 DSH、esbuild、React、jsdom 和 Zod 的目录；以下为 pnpm 工作区示例。测试通过假传输、临时 Session 和内存账号运行，不需要登录。

```sh
export DSH_TEST_RUNTIME=/path/to/built-dsh/node_modules/.pnpm
node build.mjs
node --check lib/client.js
node --experimental-vm-modules --import ./tests/runtime.mjs --test tests/*.test.mjs accounts/tests/*.test.mjs
```

如需验证已提交版本，下一条命令会从 `HEAD:plugins/codex` 打包，在全新临时 HOME 里通过 DSH 正式插件管理器安装到 Web profile。需要 Playwright、本机 Chrome、npm 和可用包源。启动两次回环 Host，检查原生账号服务开启与缺失、开关切换、窄屏、设置保存和重启回读，结束后删除临时环境。

```sh
node --import ./tests/runtime.mjs tests/web-smoke.mjs /absolute/path/to/dsh
```
