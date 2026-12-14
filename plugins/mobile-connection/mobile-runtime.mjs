import { isAbsolute } from 'node:path';
import { isIP } from 'node:net';
import { createOrphanReclaimer, createServeRuntime, createTailscaleAdapter, sanitizeDiagnostic } from './serve-runtime.mjs';
import { listenPrivateProxy } from './private-proxy.mjs';
import { registerProbeResource } from './probe-resource.mjs';

const headers = Object.freeze({ 'cache-control': 'no-store, private', 'pragma': 'no-cache', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' });
const unavailable = () => Response.json({ error: 'unavailable' }, { status: 503, headers });

export function baseFor(authority) {
  if (typeof authority !== 'string' || !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?:[1-9][0-9]{0,4}$/.test(authority)) throw Error('invalid');
  const [host, port] = authority.split(':');
  if (+port > 65535 || !host.includes('.') || isIP(host) || host.length > 253 || host.split('.').some(s => s.length > 63 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(s))) throw Error('invalid');
  const url = new URL(`https://${authority}/`);
  if (url.host !== authority || url.hostname !== host || url.port !== port) throw Error('invalid');
  return url.href;
}

function upstreamPort(webServer) {
  const port = webServer.port;
  if (!Number.isInteger(port) || port < 1 || port > 65535 || webServer.getOrigin() !== `http://127.0.0.1:${port}`) throw Error('invalid');
  return port;
}

// A cookie-free admission checks the effective Connection Host/Origin fence.
// It does not establish which literal trustedHosts entry caused acceptance.
function trusted(connection, authority) {
  const req = { headers: { host: authority, origin: `https://${authority}` } };
  try {
    if (typeof connection.admit === 'function') return connection.admit(req)?.rejection === 401;
    return connection.requestRejection(req) === 401;
  } catch { return false; }
}

async function defaultQr(url) {
  const mod = await import('qrcode');
  return (mod.default ?? mod).toString(url, { type: 'svg', errorCorrectionLevel: 'M' });
}

/** Self-healing runtime. Injected factories are for isolated tests, never plugin config. */
export function createMobileRuntime({
  webServer,
  connection,
  authority,
  socketParent,
  tailscaleExecutable,
  connectionEnabled = true,
  resolveAuthenticatedUrl,
  factories = {},
  retryBaseMs = 2000,
  retryMaxMs = 60000,
  maxRetries = Infinity,
}) {
  if (!Number.isSafeInteger(retryBaseMs) || retryBaseMs < 1 || retryBaseMs > 300000 ||
      !Number.isSafeInteger(retryMaxMs) || retryMaxMs < retryBaseMs || retryMaxMs > 600000 ||
      (maxRetries !== Infinity && (!Number.isSafeInteger(maxRetries) || maxRetries < 0))) {
    throw Error('invalid');
  }
  const makeMarker = factories.marker ?? registerProbeResource;
  const makeController = factories.controller ?? createServeRuntime;
  const makeAdapter = factories.adapter ?? createTailscaleAdapter;
  const makeProxy = factories.proxy ?? listenPrivateProxy;
  const makeReclaimer = factories.reclaimOrphan;
  const makeQr = factories.qr ?? defaultQr;
  const resolveAuthUrl = typeof resolveAuthenticatedUrl === 'function'
    ? resolveAuthenticatedUrl
    : base => connection.authenticatedUrl(base);
  let state = connectionEnabled ? 'starting' : 'disabled';
  let disposed = false, generation = 0, activeGeneration = 0, retryAttempt = 0;
  let controller, marker, unregisterReveal, unregisterStatus, startPromise, teardownPromise, stopPromise, retryTimer;
  let diagnostic = null, cleanupUnconfirmed = false;
  const isLive = () => !disposed && activeGeneration > 0 && activeGeneration === generation;
  const record = (stage, code) => { diagnostic ??= sanitizeDiagnostic({ stage, code }); };
  const controllerDiagnostic = (target = controller) => { try { return sanitizeDiagnostic(target?.diagnostic); } catch { return null; } };
  const controllerCleanup = (target = controller) => { try { return target?.cleanupUnconfirmed === true; } catch { return false; } };
  const status = () => ({ state, available: isLive() && state === 'ready' && controller?.phase === 'ready', connectionEnabled, authority: authority ?? '', socketParent: socketParent ?? '', tailscaleExecutable: tailscaleExecutable ?? '', diagnostic: sanitizeDiagnostic(diagnostic), cleanupUnconfirmed: cleanupUnconfirmed || controllerCleanup() });
  const canReveal = () => isLive() && state === 'ready' && controller?.phase === 'ready' && trusted(connection, authority);

  async function reveal(request) {
    const gen = activeGeneration;
    if (!canReveal() || !gen || request.signal.aborted) return unavailable();
    try {
      upstreamPort(webServer);
      const base = baseFor(authority);
      const url = resolveAuthUrl(base);
      if (typeof url !== 'string') return unavailable();
      const parsed = new URL(url);
      if (parsed.origin !== new URL(base).origin || parsed.username || parsed.password) return unavailable();
      const qrSvg = await makeQr(url);
      if (typeof qrSvg !== 'string' || !canReveal() || activeGeneration !== gen || request.signal.aborted) return unavailable();
      upstreamPort(webServer);
      return Response.json({ url, qrSvg }, { headers });
    } catch { return unavailable(); }
  }

  function teardownGeneration(finalState) {
    if (finalState === 'stopped') state = 'stopped';
    if (teardownPromise) return teardownPromise;
    activeGeneration = 0;
    state = finalState;
    const offReveal = unregisterReveal; unregisterReveal = undefined;
    const currentController = controller;
    const currentMarker = marker;
    // Revoke reveal before awaiting anything; callers already inside re-check activeGeneration.
    let revoke;
    try { revoke = offReveal?.(); } catch { revoke = Promise.reject(Error('unavailable')); }
    let closing;
    try { closing = currentController?.stop(); } catch { closing = Promise.reject(Error('unavailable')); }
    // Start both operations before awaiting either; a stalled route disposer
    // must not keep the listener or Serve process alive.
    const observeCleanup = promise => Promise.resolve(promise).catch(() => { cleanupUnconfirmed = true; throw Error('unavailable'); });
    const results = Promise.allSettled([observeCleanup(revoke), observeCleanup(closing)]);
    const pending = (async () => {
      let bad = (await results).some(result => result.status === 'rejected');
      if (controllerCleanup(currentController)) bad = true;
      try { currentMarker?.dispose(); } catch { bad = true; }
      if (controller === currentController) controller = undefined;
      if (marker === currentMarker) marker = undefined;
      if (bad) { cleanupUnconfirmed = true; throw Error('unavailable'); }
    })();
    teardownPromise = pending;
    pending.finally(() => { if (teardownPromise === pending) teardownPromise = undefined; }).catch(() => {});
    return pending;
  }

  async function handleFailure(recoverable) {
    let clean = true;
    try { await teardownGeneration('failed'); } catch { clean = false; }
    if (disposed || !connectionEnabled || !recoverable || !clean || cleanupUnconfirmed) return;
    if (retryAttempt >= maxRetries) return;
    const delayMs = Math.min(retryMaxMs, retryBaseMs * (2 ** Math.min(retryAttempt, 10)));
    retryAttempt++;
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      if (disposed || !connectionEnabled || cleanupUnconfirmed || teardownPromise) return;
      void runGeneration();
    }, delayMs);
    retryTimer.unref?.();
  }

  async function runGeneration() {
    if (disposed || !connectionEnabled || cleanupUnconfirmed) return;
    const gen = ++generation;
    activeGeneration = gen;
    state = 'starting';
    diagnostic = null;
    let stage = 'upstream', code = 'invalid';
    let currentController;
    try {
      upstreamPort(webServer);
      if (!trusted(connection, authority)) {
        if (disposed || activeGeneration !== gen) return;
        activeGeneration = 0;
        state = 'needs-trusted-host';
        record('trust', 'rejected');
        return;
      }
      stage = 'probe'; code = 'registration-failed';
      const currentMarker = makeMarker(webServer);
      marker = currentMarker;
      stage = 'adapter'; code = 'creation-failed';
      const adapter = makeAdapter({ executable: tailscaleExecutable });
      stage = 'controller'; code = 'creation-failed';
      const reclaimOrphan = makeReclaimer !== undefined ? makeReclaimer : createOrphanReclaimer({ socketParent, tailscaleExecutable });
      currentController = makeController({
        authority,
        adapter,
        reclaimOrphan,
        createProxy: () => {
          if (disposed || activeGeneration !== gen) throw Error('unavailable');
          return makeProxy({ parent: socketParent, authority, getUpstreamPort: () => upstreamPort(webServer), probe: currentMarker, ingress: 'tailscale-unix' });
        },
      });
      controller = currentController;
      const onControllerFailed = () => {
        if (disposed || activeGeneration !== gen || controller !== currentController) return;
        diagnostic ??= controllerDiagnostic(currentController);
        record('controller', 'failed');
        void handleFailure(true);
      };
      currentController.failed?.then(onControllerFailed, onControllerFailed);
      code = 'failed';
      await currentController.start();
      if (disposed || activeGeneration !== gen || currentController.phase !== 'ready') return;
      if (!trusted(connection, authority)) {
        record('trust', 'rejected');
        try { await teardownGeneration('needs-trusted-host'); } catch {}
        return;
      }
      stage = 'reveal-route'; code = 'registration-failed';
      unregisterReveal = connection.fetch.register({ path: '/api/mobile-connection/reveal', methods: ['POST'], requestBody: 'buffered', fetch: reveal });
      state = 'ready';
      retryAttempt = 0;
      diagnostic = null;
    } catch {
      if (!disposed && activeGeneration === gen) {
        if (stage === 'controller' && code === 'failed') diagnostic ??= controllerDiagnostic(currentController);
        record(stage, code);
        await handleFailure(stage === 'controller' && code === 'failed');
      } else if (!disposed && teardownPromise) {
        try { await teardownPromise; } catch {}
      }
    }
  }

  function stop() {
    if (stopPromise) return stopPromise;
    disposed = true;
    clearTimeout(retryTimer);
    retryTimer = undefined;
    const cleanup = teardownGeneration('stopped');
    stopPromise = (async () => {
      let bad = cleanupUnconfirmed;
      try { await cleanup; } catch { bad = true; }
      try { await unregisterStatus?.(); } catch { bad = true; }
      if (bad || cleanupUnconfirmed) { cleanupUnconfirmed = true; throw Error('unavailable'); }
    })();
    return stopPromise;
  }

  function start() {
    if (startPromise) return startPromise;
    if (disposed) return Promise.resolve();
    startPromise = (async () => {
      let stage = 'status-route', code = 'registration-failed';
      try {
        unregisterStatus = connection.fetch.register({ path: '/api/mobile-connection/status', methods: ['GET'], requestBody: 'buffered', fetch: async () => Response.json(status(), { headers }) });
        if (!connectionEnabled) return;
        if (!authority || !socketParent || !tailscaleExecutable) { state = 'not-configured'; record('configuration', 'missing'); return; }
        stage = 'configuration'; code = 'invalid';
        baseFor(authority);
        if (typeof socketParent !== 'string' || !isAbsolute(socketParent) || socketParent.includes('\0') || typeof tailscaleExecutable !== 'string' || !isAbsolute(tailscaleExecutable) || tailscaleExecutable.includes('\0')) throw Error('invalid');
      } catch {
        if (!disposed) {
          record(stage, code);
          try { await teardownGeneration('failed'); } catch {}
        }
        return;
      }
      await runGeneration();
    })();
    return startPromise;
  }
  return Object.freeze({ start, stop, status });
}
