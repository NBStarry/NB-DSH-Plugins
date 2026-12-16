import Schema from '@deepseek-ai/schemastery';
import CodexAccounts from './accounts/host.js';
import { registerFast } from './fast.js';
import { registerPersistent } from './persistent.js';
import { registerStream } from './stream.js';
import { installTransport } from './transport.js';

export const name = 'nbstarry-codex';
export const inject = ['agents', 'sessions', 'sessionProjections', 'commands', 'tools', 'llm'];
export const Config = Schema.object({
  fastDefaultForNewSessions: Schema.boolean().default(true)
    .description('新建空白根会话默认开启 Fast，优先处理可能额外消耗额度。').volatile(),
  fastInheritSubagents: Schema.boolean().default(true)
    .description('子代理与团队成员继承根会话的 Fast 开关，单独设置优先。').volatile(),
  overloadRetry: Schema.boolean().default(true)
    .description('仅对特定 Codex 过载与 WebSocket 瞬态错误使用宿主重试策略。').volatile(),
  accountsFirstSnapshotTimeoutMs: Schema.number().min(1).max(120000).step(1).default(10000)
    .description('账号列表首个快照的等待上限（毫秒）。').volatile(),
});

function parseCommand(raw) {
  const input = raw.trim();
  if (input.startsWith('{')) {
    const request = JSON.parse(input);
    if (Object.keys(request).length !== 1) throw new Error('Expected only {"action":...}.');
    return { action: request.action, json: true };
  }
  const words = input.split(/\s+/);
  return { action: words.filter(w => w !== '--json').join(' ') || 'status', json: words.includes('--json') };
}

export async function apply(ctx, config) {
  ctx.inject(['settings'], child => {
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber));
  });

  function command(name, label, operate) {
    ctx.effect(() => ctx.commands.register({
      name, description: `Show or change ${label} for this session.`,
      input: { hint: '[status|on|off|toggle] [--json]' }, recordInput: false,
      async handler({ agent, rawInput }) {
        try {
          const { action, json } = parseCommand(rawInput);
          const state = await operate(agent, action);
          const text = json ? JSON.stringify({ ok: true, state }) : `${label}: ${state.enabled ? 'on' : 'off'}`;
          return { kind: 'success', text };
        } catch (error) {
          return { kind: 'error', text: error.message };
        }
      },
    }));
  }

  const fast = await registerFast(ctx, command, config);
  const persistent = await registerPersistent(ctx, command);
  ctx.effect(() => installTransport());
  registerStream(ctx, persistent, { fast, retry: () => config.overloadRetry.get() });
  await ctx.plugin(CodexAccounts);
}
