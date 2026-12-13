import { AsyncLocalStorage } from 'node:async_hooks';
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib';

const HTTP = 'https://chatgpt.com/backend-api/codex/responses';
const WS = 'wss://chatgpt.com/backend-api/codex/responses';
const utf8 = new TextDecoder('utf-8', { fatal: true });
const scopes = new AsyncLocalStorage();
let installed;

// Capture ownership before the first pull: a stream must not survive reinstallation.
export function scopedStream(active, next) {
  const scope = { owner: installed, active };
  return iterate(scope, next);
}

async function* iterate(scope, next) {
  const run = fn => scopes.run(scope, fn);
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
  const scope = scopes.getStore();
  return scope?.owner === installed ? scope?.active : undefined;
}

function enabled(owner) {
  const active = currentActivation();
  return installed === owner && active && active() === true;
}

function rewrite(text, frame = false) {
  const body = JSON.parse(text);
  if (!body || typeof body !== 'object' || Array.isArray(body)) return;
  if (frame && body.type !== 'response.create') return;
  const old = body.reasoning;
  const reasoning = old && typeof old === 'object' && !Array.isArray(old) ? old : {};
  body.reasoning = { ...reasoning, effort: 'disabled', summary: reasoning.summary ?? 'auto' };
  return JSON.stringify(body);
}

async function rewriteFetch(input, init, owner) {
  const request = input instanceof Request ? input : undefined;
  const url = input instanceof URL ? input.href : request?.url ?? input;
  if (url !== HTTP || !enabled(owner)) return;
  const headers = new Headers(init?.headers ?? request?.headers);
  const encoding = headers.get('content-encoding')?.toLowerCase();
  if (encoding && encoding !== 'zstd' && encoding !== 'identity') return;
  let body = init?.body;
  if (body == null && request?.body) body = await request.clone().arrayBuffer();
  if (body instanceof Blob) body = await body.arrayBuffer();
  if (typeof body !== 'string' && !(body instanceof ArrayBuffer) && !ArrayBuffer.isView(body)) return;
  const compressed = encoding === 'zstd';
  const bytes = compressed ? zstdDecompressSync(body) : body;
  const json = rewrite(typeof bytes === 'string' ? bytes : utf8.decode(bytes));
  if (!json) return;
  headers.delete('content-length');
  const output = compressed ? zstdCompressSync(json) : typeof body === 'string' ? json : Buffer.from(json);
  return { ...init, headers, body: output };
}

function attach() {
  const originalFetch = globalThis.fetch;
  const prototype = globalThis.WebSocket?.prototype;
  const originalSend = prototype?.send;
  const owner = { refs: 0, restore };

  async function fetch(...args) {
    if (currentActivation()) {
      try {
        const init = await rewriteFetch(args[0], args[1], owner);
        if (init && enabled(owner)) args[1] = init;
      } catch {
        // Unsupported or unreadable bodies go to the original transport unmodified.
      }
    }
    return originalFetch.apply(this, args);
  }

  // Pools can reuse a socket created before installation or by a different session.
  function send(...args) {
    try {
      if (typeof args[0] === 'string' && this.url === WS && enabled(owner)) {
        args[0] = rewrite(args[0], true) ?? args[0];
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
  const owner = installed ??= attach();
  owner.refs++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--owner.refs === 0) {
      installed = undefined;
      owner.restore();
    }
  };
}
