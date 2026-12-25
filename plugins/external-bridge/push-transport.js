import { execFile } from 'node:child_process';
import { constants, lstat, open, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, win32 } from 'node:path';

export const PUSH_ERRORS = Object.freeze({
  INVALID_JOB: 'Invalid agentapi path, recipient, title or message.',
  MISSING_ENV: 'ANTIGRAVITY_LS_ADDRESS and ANTIGRAVITY_CSRF_TOKEN must be set. Start the sidecar from Antigravity; do not copy credentials.',
  CONNECT_UNAVAILABLE: 'agentapi could not establish a connection.',
  CLI_NOT_FOUND: 'agentapi executable not found. Check its configured path.',
  CLI_DENIED: 'agentapi executable permission denied.',
  SPAWN_BUSY: 'Local resources unavailable before agentapi started.',
  CLI_FAILED: 'agentapi returned an error. Delivery was not confirmed.',
  DELIVERY_UNKNOWN: 'Delivery outcome unknown. Check the destination before resending.',
  ABORTED: 'Delivery cancelled. An already accepted message cannot be recalled.',
});

export function classifyPushError(errorOrCode) {
  const code = typeof errorOrCode === 'string' ? errorOrCode : errorOrCode?.code;
  return typeof code === 'string' && Object.hasOwn(PUSH_ERRORS, code) ? code : 'DELIVERY_UNKNOWN';
}

export const RELAY_SURFACES = Object.freeze(['app', 'cli', 'ide']);
export const isRelaySurface = value => RELAY_SURFACES.includes(value);

export function validConversationId(s) {
  return typeof s === 'string' && s.length >= 1 && s.length <= 128
    && /^[A-Za-z0-9]/.test(s) && !/[^A-Za-z0-9._:-]/.test(s);
}

export function validAgentapiPath(s, platform = process.platform) {
  if (platform === 'win32') {
    const device = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/i;
    return typeof s === 'string' && s.length <= 1024 && /^(?:~|[a-z]:)[\\/]/i.test(s)
      && /\.(?:exe|bat|cmd)$/i.test(s) && !/[\\/](?:cmd|powershell|pwsh)\.exe$/i.test(s)
      && !s.split(/[\\/]/).slice(1).some(part => !part || /[\p{Cc}\u2028\u2029<>:"|?*]|[ .]$/u.test(part) || device.test(part));
  }
  return typeof s === 'string' && s.length <= 1024 && (s.startsWith('/') || s.startsWith('~/'))
    && !/[\p{Cc}\u2028\u2029]/u.test(s) && !s.split('/').slice(1).some(part => !part || part === '.' || part === '..');
}

function failure(code) {
  return Object.assign(new Error(PUSH_ERRORS[code]), { code });
}

function startError(code) {
  if (code === 'ENOENT') return 'CLI_NOT_FOUND';
  if (['EACCES', 'EPERM'].includes(code)) return 'CLI_DENIED';
  if (['EAGAIN', 'EMFILE', 'ENFILE', 'ENOMEM'].includes(code)) return 'SPAWN_BUSY';
}

async function windowsFile(path) {
  if (!validAgentapiPath(path) || path.startsWith('~')) throw failure('INVALID_JOB');
  const stat = await lstat(path);
  if (!stat.isFile() || stat.isSymbolicLink() || (await realpath(path)).toLowerCase() !== win32.normalize(path).toLowerCase()) {
    throw failure('INVALID_JOB');
  }
  return stat;
}

async function windowsExecutable(path) {
  if (path.startsWith('~')) path = win32.join(homedir(), path.slice(2));
  const stat = await windowsFile(path);
  if (/\.exe$/i.test(path)) return path;
  if (stat.size > 4096) throw failure('INVALID_JOB');
  // Parse only Antigravity’s literal forwarding shim. Never run a batch interpreter.
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  try {
    const opened = await file.stat();
    if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino || opened.size !== stat.size) {
      throw failure('INVALID_JOB');
    }
    const bytes = Buffer.alloc(stat.size);
    if ((await file.read(bytes)).bytesRead !== stat.size || (await file.stat()).size !== stat.size) throw failure('INVALID_JOB');
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const exe = /^(?:@echo off\r?\n)?"([a-z]:[\\/][^"%!\r\n]+\.exe)" agentapi %\*(?:\r?\n)?$/i.exec(text)?.[1];
    await windowsFile(exe);
    return exe;
  } finally { await file.close(); }
}

function agyExitCode(stdout, stderr) {
  // A configuration diagnostic pauses delivery even if the other stream also carries a warning.
  // Retrying, unlike pausing, requires unambiguous evidence from a single clean stream.
  const diagnostic = /^[\t\r\n ]*\{[\t\r\n ]*"error"[\t\r\n ]*:[\t\r\n ]*"([^"\\\x00-\x1f]*)"[\t\r\n ]*\}[\t\r\n ]*$/;
  const messages = [stdout, stderr].map(s => diagnostic.exec(s)?.[1]);
  if (messages.some(msg => msg === 'ANTIGRAVITY_LS_ADDRESS is not set' || msg === 'ANTIGRAVITY_CSRF_TOKEN is not set')) {
    // A contradictory receipt is terminal but cannot establish an environment failure.
    const receipt = s => /^(?:accepted|delivered|sent|ok|success)$/i.test(s.trim()) || /"(?:accepted|delivered|ok|success)"\s*:\s*true\b/i.test(s);
    return [stdout, stderr].some(receipt) ? 'CLI_FAILED' : 'MISSING_ENV';
  }
  if (stdout.trim() && stderr.trim()) return 'CLI_FAILED';
  const message = messages[0] ?? messages[1];
  if (['ECONNREFUSED', 'ENETUNREACH', 'EAI_AGAIN', 'dial connect timeout'].includes(message)
      || /^connect (?:ECONNREFUSED|ENETUNREACH|ETIMEDOUT)(?: (?:[\w.-]+|\[[a-fA-F0-9:.]+\]):\d{1,5})?$/.test(message)
      || /^getaddrinfo EAI_AGAIN(?: [\w.-]+)?$/.test(message)
      || /^dial tcp(?:4|6)? (?:[\w.-]+|\[[a-fA-F0-9:.]+\]):\d{1,5}: (?:i\/o timeout|connect: connection timed out)$/.test(message)) return 'CONNECT_UNAVAILABLE';
  return 'CLI_FAILED';
}

export async function deliverAgentapi(job, signal) {
  const { agentapiPath, conversationId, title, body } = job ?? {};
  if (!validAgentapiPath(agentapiPath) || !validConversationId(conversationId)
      || typeof title !== 'string' || title.length > 1024 || title.includes('\0')
      || typeof body !== 'string' || !body || Buffer.byteLength(body) > 128 * 1024 || body.includes('\0')) {
    throw failure('INVALID_JOB');
  }
  if (signal?.aborted) throw failure('ABORTED');
  const args = ['send-message', `--title=${title}`, '--', conversationId, body];
  const options = { shell: false, signal, killSignal: 'SIGKILL', timeout: 15_000, maxBuffer: 16 * 1024 };
  let executable = agentapiPath;
  if (process.platform === 'win32') {
    try { executable = await windowsExecutable(agentapiPath); }
    catch (error) { throw failure(signal?.aborted ? 'ABORTED' : startError(error.code) ?? 'INVALID_JOB'); }
    if (signal?.aborted) throw failure('ABORTED');
    if (!/\.exe$/i.test(agentapiPath)) args.unshift('agentapi');
    options.windowsHide = true;
  } else if (agentapiPath.startsWith('~/')) executable = join(homedir(), agentapiPath.slice(2));
  return new Promise((resolve, reject) => {
    let started = false;
    let child;
    try {
      child = execFile(executable, args, options,
        (error, stdout, stderr) => {
          if (signal?.aborted) return reject(failure('ABORTED'));
          if (!error) return resolve();
          let code = 'DELIVERY_UNKNOWN';
          if (!started && typeof error.code === 'string') code = startError(error.code) ?? code;
          else if (started && error.code === 1 && !error.signal && !error.killed) code = agyExitCode(stdout, stderr);
          else if (typeof error.code === 'number' && !error.signal) code = 'CLI_FAILED';
          reject(failure(code));
        });
      child.once('spawn', () => { started = true; });
      child.stdin?.end();
    } catch { reject(failure('DELIVERY_UNKNOWN')); }
  });
}
