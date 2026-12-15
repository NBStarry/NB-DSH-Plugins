import { App, applyDocumentTheme, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps/app-with-deps';

const labels = {
  queued: ['排队中', 'Queued'], running: ['DSH 运行中', 'DSH running'],
  waiting_approval: ['待审批', 'Approval needed'], waiting_question: ['待提问', 'Answer needed'],
  delivering: ['回推中', 'Delivering'], delivered: ['已回推', 'Delivered'], failed: ['回推失败', 'Delivery failed'],
  cancelled: ['已取消', 'Cancelled'], push_disabled: ['未启用回推', 'Push disabled'],
  connecting: ['等待派单回执', 'Waiting for receipt'], unavailable: ['状态不可用', 'Status unavailable'],
};
const active = new Set(['queued', 'running', 'waiting_approval', 'waiting_question', 'delivering']);
const app = new App({ name: 'DSH dispatch status', version: '1.0.0' });
const $ = id => document.getElementById(id);
const card = $('dispatch'), refresh = $('refresh'), state = $('state'), session = $('session'), elapsed = $('elapsed'), relay = $('relay');
let data, receipt, request, poll, clock, stale = false, disposed = false, connected = false;
let zh = navigator.language.toLowerCase().startsWith('zh');
const phrase = (cn, en) => zh ? cn : en;
const show = (el, text) => { if (el.textContent !== text) el.textContent = text; };
const known = s => Object.hasOwn(labels, s) ? s : 'unavailable';
const human = ms => {
  const sec = Math.max(0, Math.floor(ms / 1000));
  return sec < 60 ? `${sec}s` : sec < 3600 ? `${Math.floor(sec / 60)}m ${sec % 60}s` : `${Math.floor(sec / 3600)}h ${Math.floor(sec / 60) % 60}m`;
};
function paintTime() {
  const ms = data && active.has(data.dispatchState) ? Date.now() - data.sentAt : data?.elapsedMs ?? (receipt ? 0 : undefined);
  show(elapsed, Number.isFinite(ms) ? human(ms) : '—');
}
function paint() {
  const value = known(data?.dispatchState ?? (connected ? 'connecting' : 'unavailable'));
  const [, english] = labels[value];
  const label = labels[value][zh ? 0 : 1] ?? english;
  card.dataset.state = value;
  show(state, stale ? `${label} · ${phrase('刷新失败', 'Refresh failed')}` : label);
  const title = data?.sessionTitle || phrase('DSH 会话', 'DSH session');
  show(session, title);
  session.title = title;
  const count = data?.relayOnline;
  show(relay, !data?.pushEnabled ? phrase('中继 —', 'Relay —') : count > 0 ? phrase(`中继在线 ${count}`, `Relays online ${count}`) : phrase('中继离线', 'Relay offline'));
  relay.title = data?.errorCode || relay.textContent;
  refresh.setAttribute('aria-label', phrase('刷新派单状态', 'Refresh dispatch status'));
  refresh.title = refresh.getAttribute('aria-label');
  refresh.disabled = !receipt?.replyTo || !connected || !!request || disposed;
  paintTime();
}
function schedule() {
  clearTimeout(poll); clearInterval(clock);
  if (!disposed && connected && receipt?.replyTo && active.has(data?.dispatchState)) {
    poll = setTimeout(update, 3000);
    clock = setInterval(paintTime, 1000);
  }
}
async function update() {
  if (disposed || !connected || !receipt?.replyTo || request) return;
  const original = receipt, controller = new AbortController();
  request = controller;
  clearTimeout(poll);
  paint();
  try {
    const result = await app.callServerTool({ name: 'dsh_get_dispatch_status', arguments: {
      sessionId: original.sessionId, messageId: original.messageId,
    } }, { timeout: 2500, signal: controller.signal });
    if (receipt !== original || disposed) return;
    if (result.isError) {
      const code = JSON.parse(result.content?.[0]?.text ?? '{}').code;
      if (['NOT_FOUND', 'FORBIDDEN', 'BRIDGE_DISABLED'].includes(code)) {
        data = { ...data, dispatchState: 'unavailable', relayOnline: 0, pushEnabled: false, errorCode: undefined };
        stale = false;
        return;
      }
      throw new Error('status unavailable');
    }
    const next = result.structuredContent;
    if (next?.sessionId !== original.sessionId || next.messageId !== original.messageId || known(next.dispatchState) === 'unavailable') {
      throw new Error('mismatched dispatch');
    }
    data = next;
    stale = false;
  } catch {
    if (receipt === original && !disposed) stale = true;
  } finally {
    if (request === controller) request = undefined;
    if (!disposed && receipt === original) { paint(); schedule(); }
  }
}
function applyContext(ctx) {
  if (ctx?.locale) zh = ctx.locale.toLowerCase().startsWith('zh');
  document.documentElement.lang = zh ? 'zh-CN' : 'en';
  if (ctx?.theme === 'dark' || ctx?.theme === 'light') applyDocumentTheme(ctx.theme);
  // Only read semantic colors/fonts; the card never loads host fonts or external assets.
  const vars = ctx?.styles?.variables;
  if (vars) applyHostStyleVariables(Object.fromEntries(Object.entries(vars).filter(([key]) =>
    key === '--font-sans' || /^--color-(background|text|border)-[a-z-]+$/.test(key))));
  paint();
}
app.ontoolresult = result => {
  request?.abort(); request = undefined;
  const next = result.structuredContent;
  receipt = !result.isError && typeof next?.sessionId === 'string' && typeof next?.messageId === 'string' ? next : undefined;
  data = receipt ? { ...receipt, dispatchState: known(receipt.dispatchState ?? 'unavailable') } : { dispatchState: 'unavailable' };
  stale = false;
  paint(); schedule();
};
app.ontoolcancelled = () => {
  request?.abort(); receipt = undefined;
  data = { dispatchState: 'cancelled' }; stale = false; paint(); schedule();
};
app.onhostcontextchanged = applyContext;
function stop() { disposed = true; clearTimeout(poll); clearInterval(clock); request?.abort(); }
app.onteardown = async () => { stop(); return {}; };
window.addEventListener('pagehide', stop, { once: true });
refresh.addEventListener('click', update);
app.connect().then(() => { connected = true; applyContext(app.getHostContext()); schedule(); }, () => {
  data = { dispatchState: 'unavailable' }; paint();
});
