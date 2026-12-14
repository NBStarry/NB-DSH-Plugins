import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, constants, lstatSync, realpathSync, openSync, fstatSync, readSync, closeSync } from 'node:fs';
import { homedir } from 'node:os';
import { realpath, lstat } from 'node:fs/promises';
import { join, normalize, isAbsolute } from 'node:path';

export const name = 'feishu-renew-only';
export const inject = ['agents', 'workspaceRegistry', 'workingDirectory', 'schedule'];
const CLI = '/opt/homebrew/lib/node_modules/@larksuite/cli/bin/lark-cli';
const hourMs = 3_600_000;
const windowMs = 15 * 60_000;
const timeoutMs = 18_000;
const prefix = '[SCHEDULE REMINDER BATCH]\nThis is a scheduled message from the user\nreminders_json: ';
const uuid = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}';
const exact = (value, prefix = '') => typeof value === 'string' && new RegExp(`^${prefix}${uuid}$`, 'u').test(value) && !/\s/u.test(value);
const pathOK = p => typeof p === 'string' && isAbsolute(p) && p !== '/' && normalize(p) === p && !/\p{C}/u.test(p);

const plainObject = value => value !== null && typeof value === 'object' &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
const within = (path, dir) => path === dir || path.startsWith(dir + '/');
const privateStat = (stat, mode, uid) => stat.uid === uid && (stat.mode & 0o7777n) === mode;
const sameFile = (a, b) => a.dev === b.dev && a.ino === b.ino && a.uid === b.uid && a.mode === b.mode &&
  a.nlink === b.nlink && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
const noBinding = Symbol('no binding file');

function readBinding() {
  const root = process.env.DSH_HOME || join(homedir(), '.dsh');
  if (!pathOK(root)) return null;
  const storages = join(root, 'storages'), parent = join(storages, 'feishu-renew-only'), path = join(parent, 'binding.json');
  const opts = { bigint: true }, uid = BigInt(process.getuid());
  let rootStat, storageStat, directory, file;
  try {
    rootStat = lstatSync(root, { ...opts, throwIfNoEntry: false });
    if (!rootStat) return noBinding;
    if (!rootStat.isDirectory() || realpathSync(root) !== root) return null;
    storageStat = lstatSync(storages, { ...opts, throwIfNoEntry: false });
    if (!storageStat) return noBinding;
    if (!storageStat.isDirectory() || realpathSync(storages) !== storages) return null;
    directory = lstatSync(parent, { ...opts, throwIfNoEntry: false });
    if (!directory) return noBinding;
    if (!directory.isDirectory() || !privateStat(directory, 0o700n, uid) || realpathSync(parent) !== parent) return null;
    file = lstatSync(path, { ...opts, throwIfNoEntry: false });
    if (!file) return noBinding;
  } catch { return null; }
  const max = 16384;
  const safe = st => st.isFile() && privateStat(st, 0o600n, uid) && st.nlink === 1n && st.size <= BigInt(max);
  if (!safe(file)) return null;
  const unchanged = () => realpathSync(parent) === parent && sameFile(rootStat, lstatSync(root, opts)) &&
    sameFile(storageStat, lstatSync(storages, opts)) && sameFile(directory, lstatSync(parent, opts)) && sameFile(file, lstatSync(path, opts));
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const opened = fstatSync(fd, opts);
    if (!safe(opened) || !sameFile(file, opened) || !unchanged()) return null;
    const bytes = Buffer.alloc(max + 1);
    let count = 0;
    while (count < bytes.length) {
      const n = readSync(fd, bytes, count, bytes.length - count, null);
      if (n === 0) break;
      count += n;
    }
    if (count > max || BigInt(count) !== opened.size || !sameFile(opened, fstatSync(fd, opts)) || !unchanged()) return null;
    const c = strictConfig(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,count))));
    if (!c || within(parent,c.workspacePath) || within(c.workspacePath,parent)) return null;
    const workspace = realpathSync(c.workspacePath), home = realpathSync(c.home);
    if (workspace !== c.workspacePath || home !== c.home || within(parent,workspace) || within(workspace,parent) || within(home,workspace)) return null;
    return unchanged() ? c : null;
  } catch { return null; }
  finally { if (fd !== undefined) closeSync(fd); }
}

function strictConfig(input) {
  const keys = ['sessionId','scheduleId','workspacePath','home','cliPath','cliSha256','tasklistGuid','profile','rrule'];
  if (!plainObject(input) || Object.keys(input).length !== keys.length || !keys.every(k => Object.hasOwn(input,k))) return null;
  const c = Object.fromEntries(keys.map(k => [k,input[k]]));
  if (!exact(c.sessionId,'session-') || !exact(c.scheduleId,'schedule-') || !exact(c.tasklistGuid) || !pathOK(c.home) || !pathOK(c.workspacePath) ||
      c.home === c.workspacePath || c.home.startsWith(c.workspacePath + '/') || c.cliPath !== CLI ||
      typeof c.cliSha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(c.cliSha256) || c.cliSha256.length !== 64 ||
      typeof c.rrule !== 'string' || !/^DTSTART(?:;TZID=Asia\/Shanghai:\d{8}T\d{2}0000|:\d{8}T\d{2}0000Z)\nRRULE:FREQ=HOURLY(?:;INTERVAL=1)?$/u.test(c.rrule) || c.rrule.endsWith('\n') ||
      typeof c.profile !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u.test(c.profile) || /\s/u.test(c.profile)) return null;
  return Object.freeze(c);
}

function occurrence(message, id, now) {
  if (message?.role !== 'user' || message.source?.kind !== 'schedule' || !Array.isArray(message.content) || message.content.length !== 1) return null;
  const block = message.content[0], text = block?.text;
  if (block?.type !== 'text' || typeof text !== 'string' || text.length > 131072 || !text.startsWith(prefix)) return null;
  try {
    const json = text.slice(prefix.length), rows = JSON.parse(json);
    if (!Array.isArray(rows) || rows.length > 128 || JSON.stringify(rows) !== json) return null;
    const seen = new Set(); let selected = null;
    for (const row of rows) {
      if (!row || Object.keys(row).join(',') !== 'schedule_id,occurrence_at,reminder_prompt' || !exact(row.schedule_id,'schedule-') ||
          seen.has(row.schedule_id) || typeof row.reminder_prompt !== 'string' || typeof row.occurrence_at !== 'string') return null;
      seen.add(row.schedule_id);
      const when = Date.parse(row.occurrence_at);
      if (!Number.isFinite(when) || new Date(when).toISOString() !== row.occurrence_at) return null;
      if (row.schedule_id === id && when <= now && now - when <= windowMs) selected = when;
    }
    return selected;
  } catch { return null; }
}

export async function runPinned(c, signal, eligible = () => true, report = () => {}) {
  const fail = reason => { report(reason); return false; };
  try {
    if (signal?.aborted) return fail('aborted');
    if (c.cliPath !== CLI || await realpath(CLI) !== CLI || await realpath(c.home) !== c.home) return fail('cli_stat');
    const st = await lstat(CLI);
    if (!st.isFile() || st.nlink !== 1 || (st.mode & 0o022) || !(st.mode & 0o111) || st.size > 128 * 1024 * 1024) return fail('cli_stat');
    const stream = createReadStream(CLI, {flags: constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK, signal});
    const digest = createHash('sha256');
    for await (const chunk of stream) digest.update(chunk);
    if (signal?.aborted) return fail('aborted');
    if (digest.digest('hex') !== c.cliSha256) return fail('sha_mismatch');
    const last = await lstat(CLI);
    if (!last.isFile() || last.dev !== st.dev || last.ino !== st.ino || last.size !== st.size || last.mtimeMs !== st.mtimeMs || last.ctimeMs !== st.ctimeMs) return fail('cli_stat');
    if (signal?.aborted || !eligible()) return fail('aborted');
  } catch { return fail(signal?.aborted ? 'aborted' : 'cli_stat'); }
  try {
    const reason = await new Promise(resolve => {
      const child = spawn(CLI, ['task','tasklists','get','--tasklist-guid',c.tasklistGuid,'--as','user','--profile',c.profile,'--format','json'], {
        cwd:'/', env:{HOME:c.home,PATH:'/usr/bin:/bin'}, stdio:'ignore', shell:false, signal, killSignal:'SIGKILL',
      });
      let failed = false;
      child.once('error', () => { failed = true; });
      child.once('close', code => resolve(signal?.aborted ? 'aborted' : failed ? 'spawn_error' :
        code === 0 ? null : Number.isInteger(code) && code >= 1 && code <= 255 ? 'exit_' + code : 'spawn_error'));
    });
    return reason === null || fail(reason);
  } catch { return fail(signal?.aborted ? 'aborted' : 'spawn_error'); }
}

function receipt(ctx,c,selected,signal) {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise(resolve=>{
    let done=false, checking=false, dirty=false, off;
    const timer=setTimeout(()=>finish(false),1500);
    function finish(ok) {
      if(done)return;
      done=true; clearTimeout(timer); signal.removeEventListener('abort',abort);
      try { if(typeof off==='function') off(); } finally { resolve(ok); }
    }
    const abort=()=>finish(false);
    async function check() {
      if(done)return;
      if(checking){dirty=true;return;}
      checking=true;
      try {
        do {
          dirty=false;
          const view=await ctx.schedule.view({id:c.scheduleId}), last=view?.lastDelivery;
          if(done)return;
          if(view?.id===c.scheduleId && view.kind==='rrule' && view.rrule===c.rrule && view.status==='active' &&
             view.target?.kind==='session' && view.target.sessionId===c.sessionId && last?.targetSessionId===c.sessionId &&
             selected.has(last.messageId) && selected.get(last.messageId)===last.scheduledAt &&
             view.scheduledAt===new Date(Date.parse(last.scheduledAt)+hourMs).toISOString()) {finish(true);return;}
        }while(dirty&&!done);
      } catch { finish(false); }
      finally {checking=false;}
    }
    signal.addEventListener('abort',abort,{once:true});
    try {off=ctx.on('schedule/changed',()=>{void check();});void check();} catch {finish(false);}
  });
}

export function createHandler(ctx, input, {run=runPinned, now=Date.now} = {}) {
  const c = strictConfig(input), stop = new AbortController();
  let latest = -Infinity, running = false;
  function live(agent) {
    const header = agent?.session?.header, archive = ctx.workspaceRegistry?.archivedSessionIds;
    return c && agent?.id === c.sessionId && agent.session?.id === c.sessionId && header?.id === c.sessionId &&
      ctx.agents?.get?.(c.sessionId) === agent && header.cwd === c.workspacePath && ctx.workingDirectory?.get?.(agent.session) === c.workspacePath && header.isSeeded === false &&
      header.parentSession == null && header.origin !== 'subagent' && (header.delegationDepth ?? 0) === 0 &&
      (agent.options?.subagentDepth ?? 0) === 0 && Array.isArray(archive) && !archive.includes(c.sessionId);
  }
  const handler = async (payload,next) => {
    const {agent,signal,messages} = payload;
    const claimed = new Map();
    try {
      if (c && !stop.signal.aborted && !signal?.aborted && live(agent) && Array.isArray(messages)) for (const m of messages) {
        const when = occurrence(m,c.scheduleId,now());
        if (when !== null && typeof m.id==='string' && m.id.length>0 && m.id.length<=128) claimed.set(m,{when,id:m.id});
      }
    } catch { claimed.clear(); }
    const decision = await next();
    if (!claimed.size || decision?.kind !== 'enter' || !Array.isArray(decision.messages)) return decision;
    try {
      if (stop.signal.aborted || signal?.aborted || !live(agent) || running || await realpath(c.workspacePath) !== c.workspacePath ||
          stop.signal.aborted || signal?.aborted || !live(agent) || running) return decision;
      const current = now();
      let when = latest;
      const selected = new Map();
      for (const m of decision.messages) if (claimed.has(m)) {
        const final = occurrence(m,c.scheduleId,current);
        const original=claimed.get(m);
        if (final !== null && final > latest && final === original.when && original.id===m.id && final%hourMs===0) {
          when=Math.max(when,final); selected.set(original.id,new Date(final).toISOString());
        }
      }
      if (when <= latest) return decision;
      running = true;
      try {
        const signals = [stop.signal,AbortSignal.timeout(timeoutMs)];
        if (signal) signals.push(signal);
        const combined = AbortSignal.any(signals);
        if (!await receipt(ctx,c,selected,combined)) {
          ctx.logger?.warn?.('feishu-renew-only: skipped (receipt unverified)');
          return decision;
        }
        if (combined.aborted || !live(agent)) return decision;
        latest = when;
        let reason = 'spawn_error';
        if (await run(c,combined,()=>!combined.aborted && live(agent),code=>{ if (['sha_mismatch','cli_stat','spawn_error','aborted'].includes(code) || (typeof code==='string' && /^exit_[1-9][0-9]{0,2}$/u.test(code) && code===`exit_${Number(code.slice(5))}` && Number(code.slice(5))<=255)) reason=code; })) ctx.logger?.info?.('feishu-renew-only: preflight succeeded');
        else ctx.logger?.warn?.('feishu-renew-only: preflight failed (' + reason + ')');
      } catch { ctx.logger?.warn?.('feishu-renew-only: preflight failed (spawn_error)'); }
      finally { running = false; }
    } catch { /* renewal must not change the step decision */ }
    return decision;
  };
  handler.close = () => stop.abort();
  return handler;
}

export function apply(ctx, config) {
  let binding;
  try {
    binding = config === undefined || (plainObject(config) && Reflect.ownKeys(config).length === 0)
      ? readBinding() : strictConfig(config);
  } catch { /* storage or config failure: leave the hook disabled */ }
  if (!binding || binding === noBinding) {
    ctx.logger?.warn?.(binding === noBinding ? 'feishu-renew-only: no binding file; disabled' : 'feishu-renew-only: invalid config; disabled');
    return;
  }
  const handler = createHandler(ctx, binding);
  ctx.on('agent/pre-step', handler, {prepend:true});
  ctx.effect(() => () => handler.close());
}
