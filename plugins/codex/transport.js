import { AsyncLocalStorage } from 'node:async_hooks';
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib';

const HTTP = 'https://chatgpt.com/backend-api/codex/responses';
const WS = 'wss://chatgpt.com/backend-api/codex/responses';
const utf8 = new TextDecoder('utf-8', { fatal: true });

// Hot-loaded copies share one pair of hooks, but retire their streams independently.
const key = Symbol.for('dsh.codex.transport.v1');
let lease;
let standalone;

function scopes() {
  return globalThis[key]?.scopes ?? (standalone ??= new AsyncLocalStorage());
}

// Capture ownership before the first pull: a stream must not survive reinstallation.
export function scopedStream(active, next) {
  const scope = { owner: lease, active };
  return iterate(scope, next);
}

async function* iterate(scope, next) {
  const run = fn => scopes().run(scope, fn);
  try {
    const iterator = await run(async () => (await next())[Symbol.asyncIterator]());
    let done = false;
    try {
      while (true) {
        const step = await run(() => iterator.next());
        if (step.done) {
          done = true;
          return step.value;
        }
        yield step.value;
      }
    } finally {
      if (!done) await run(() => iterator.return?.());
    }
  } finally {
    // Detached work can retain the async context after cancellation or EOF.
    scope.active = false;
  }
}

export function currentActivation() {
  const scope = scopes().getStore();
  if (!scope || scope.owner?.refs === 0) return;
  if (!scope.owner && globalThis[key]) return;
  return scope.active;
}

function modes(owner) {
  if (globalThis[key] !== owner) return;
  const active = currentActivation();
  const flags = active && active();
  if (flags?.fast === true || flags?.persistent === true) return flags;
}

function rewrite(text, flags, frame = false) {
  const body = JSON.parse(text);
  if (!body || typeof body !== 'object' || Array.isArray(body)) return;
  if (frame && body.type !== 'response.create') return;
  if (flags.fast === true) body.service_tier = 'priority';
  if (flags.persistent === true) {
    const old = body.reasoning;
    const reasoning = old && typeof old === 'object' && !Array.isArray(old) ? old : {};
    body.reasoning = { ...reasoning, effort: 'disabled', summary: reasoning.summary ?? 'auto' };
  }
  return JSON.stringify(body);
}

function payload(body, flags, frame, compressed) {
  if (typeof body !== 'string' && !(body instanceof ArrayBuffer) && !ArrayBuffer.isView(body)) return;
  if (frame && typeof body !== 'string') {
    const bytes = ArrayBuffer.isView(body) ? new Uint8Array(body.buffer, body.byteOffset, body.byteLength) : new Uint8Array(body);
    // WebSocket messages have no HTTP Content-Encoding. Recognize a Zstandard frame.
    compressed = bytes.length >= 4 && new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true) === 0xfd2fb528;
  }
  const bytes = compressed ? zstdDecompressSync(body) : body;
  const json = rewrite(typeof bytes === 'string' ? bytes : utf8.decode(bytes), flags, frame);
  if (!json) return;
  if (compressed) return zstdCompressSync(json);
  return typeof body === 'string' ? json : Buffer.from(json);
}

function rewriteFetch(body, init, headers, flags) {
  const encoding = headers.get('content-encoding')?.toLowerCase();
  if (encoding && encoding !== 'zstd' && encoding !== 'identity') return;
  const output = payload(body, flags, false, encoding === 'zstd');
  if (!output) return;
  headers.delete('content-length');
  return { ...init, headers, body: output };
}

function attach() {
  const originalFetch = globalThis.fetch;
  const prototype = globalThis.WebSocket?.prototype;
  const originalSend = prototype?.send;
  const owner = { refs: 0, scopes: new AsyncLocalStorage(), restore };

  async function fetch(...args) {
    if (currentActivation()) {
      try {
        const [input, init] = args;
        const request = input instanceof Request ? input : undefined;
        const url = input instanceof URL ? input.href : request?.url ?? input;
        let flags = url === HTTP && modes(owner);
        if (flags) {
          const headers = new Headers(init?.headers ?? request?.headers);
          let body = init?.body;
          if (body instanceof Blob || (body == null && request?.body)) {
            // Snapshot mutable URLs and re-check eligibility after the async read.
            if (input instanceof URL) args[0] = url;
            body = await (body ?? request.clone()).arrayBuffer();
            flags = modes(owner);
          }
          const changed = flags && rewriteFetch(body, init, headers, flags);
          if (changed) args[1] = changed;
        }
      } catch {
        // Unsupported or unreadable bodies go to the original transport unmodified.
      }
    }
    return originalFetch.apply(this, args);
  }

  // Pools can reuse a socket created before installation or by a different session.
  function send(...args) {
    try {
      if (currentActivation() && this.url === WS) {
        const flags = modes(owner);
        if (flags) args[0] = payload(args[0], flags, true, false) ?? args[0];
      }
    } catch {
      // A non-JSON frame is still valid WebSocket data.
    }
    return originalSend.apply(this, args);
  }

  function restore() {
    if (globalThis.fetch === fetch) globalThis.fetch = originalFetch;
    if (prototype?.send === send) prototype.send = originalSend;
  }

  try {
    if (typeof originalFetch === 'function') globalThis.fetch = fetch;
    if (typeof originalSend === 'function') prototype.send = send;
    return owner;
  } catch (error) {
    restore();
    throw error;
  }
}

export function installTransport() {
  const owner = globalThis[key] ??= attach();
  const local = lease ??= { refs: 0 };
  local.refs++;
  owner.refs++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--local.refs === 0) lease = undefined;
    if (--owner.refs === 0) {
      delete globalThis[key];
      owner.restore();
    }
  };
}
