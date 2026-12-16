window.__ModuleLoader__.load({id:"@nbstarry/dsh-codex",factory(require){const module={exports:{}};const exports=module.exports;
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// client-entry.js
var client_entry_exports = {};
__export(client_entry_exports, {
  apply: () => apply4,
  inject: () => inject4
});
module.exports = __toCommonJS(client_entry_exports);

// accounts/client-adapter.js
var client_adapter_exports = {};
__export(client_adapter_exports, {
  Config: () => Config,
  apply: () => apply,
  inject: () => inject
});
var import_cordis = require("@deepseek-ai/cordis");

// accounts/contract.js
var import_zod = require("zod");
var PACKAGE = "@nbstarry/dsh-codex";
var timeoutMs = import_zod.z.number().int().positive().max(12e4);
var configSchema = import_zod.z.strictObject({
  firstSnapshotTimeoutMs: import_zod.z.union([timeoutMs, import_zod.z.function({ input: [], output: timeoutMs })]).default(1e4)
}).prefault({});
var safeNativeCodes = /* @__PURE__ */ new Set([
  "PI_AI_ACCOUNTS_UNAVAILABLE",
  "PI_AI_ACCOUNTS_READ_ONLY",
  "PI_AI_ACCOUNTS_REVISION_CONFLICT",
  "PI_AI_ACCOUNT_UNAVAILABLE",
  "PI_AI_LOGIN_IN_PROGRESS",
  "PI_AI_ATTEMPT_STALE",
  "PI_AI_INVALID_ACCOUNT_LABEL",
  "PI_AI_ACCOUNT_CONFIG_INVALID"
]);
var text = import_zod.z.string().min(1);
var snapshotSchema = import_zod.z.strictObject({
  revision: text,
  activeRef: text.nullable(),
  writable: import_zod.z.boolean(),
  accounts: import_zod.z.array(import_zod.z.strictObject({
    ref: text,
    label: import_zod.z.string(),
    maskedAccountId: import_zod.z.string().nullable(),
    status: import_zod.z.enum(["ready", "expired", "unavailable"])
  })),
  attempt: import_zod.z.strictObject({
    id: text,
    targetLabel: import_zod.z.string(),
    phase: import_zod.z.enum(["running", "authorized", "cancelled", "failed"]),
    notice: import_zod.z.strictObject({ message: import_zod.z.string(), url: import_zod.z.string().optional(), code: import_zod.z.string().optional() }).optional(),
    prompt: import_zod.z.strictObject({
      kind: import_zod.z.enum(["select", "text", "secret"]),
      message: import_zod.z.string(),
      options: import_zod.z.array(import_zod.z.strictObject({ id: text, label: import_zod.z.string() })).optional()
    }).optional()
  }).optional()
});
var requests = {
  beginLogin: import_zod.z.strictObject({ label: import_zod.z.string().max(100).optional() }),
  selectAccount: import_zod.z.strictObject({ ref: text, expectedRevision: text }),
  answer: import_zod.z.strictObject({ attemptId: text, value: import_zod.z.string() }),
  cancel: import_zod.z.strictObject({ attemptId: text })
};
var codec = (name, schema) => ({ mode: "strict", typeSymbol: `${PACKAGE}#${name}`, create: () => schema });
var descriptors = ["accounts", "beginLogin", "selectAccount", "answer", "cancel", "watch"].map((method) => ({
  id: `${PACKAGE}#codexAccounts/${method}`,
  service: "codexAccounts",
  namespace: "codexAccounts",
  method,
  invocation: { kind: "direct" },
  parameters: requests[method] === void 0 ? [] : [{
    name: "request",
    wire: "request",
    source: "json",
    codec: codec(`${method}:request`, requests[method])
  }],
  ...method === "watch" ? { mode: "stream", cancellation: { parameter: "signal" } } : {},
  result: codec("Snapshot", snapshotSchema)
}));
var remoteContribution = { package: PACKAGE, descriptors };

// accounts/client-adapter.js
var rejected = (code) => ({ ok: false, error: { code, message: "Codex account operation was rejected" } });
var safeResult = (result) => rejected(safeNativeCodes.has(result?.error?.code) || [
  "codex-accounts/unavailable",
  "codex-accounts/read-only",
  "codex-accounts/invalid-snapshot",
  "codex-accounts/operation-failed",
  "remote-access/denied"
].includes(result?.error?.code) ? result.error.code : "codex-accounts/unavailable");
var CodexAccountsUi = class extends import_cordis.Service {
  static inject = ["remote.codexAccounts"];
  static Config = configSchema;
  constructor(ctx, config) {
    super(ctx, "codexAccountsUi");
    this.options = config;
    this.api = ctx.get("remote.codexAccounts");
    this.state = {
      value: null,
      availability: "loading",
      listeners: /* @__PURE__ */ new Set(),
      generation: 0,
      version: 0,
      cancelLoad: null,
      tasks: /* @__PURE__ */ new Set(),
      closed: false
    };
    const state = this.state;
    this.snapshot = {
      getSnapshot: () => state.value,
      subscribe: (listener) => {
        state.listeners.add(listener);
        return () => state.listeners.delete(listener);
      }
    };
    this.availability = {
      getSnapshot: () => state.availability,
      subscribe: this.snapshot.subscribe
    };
    ctx.on("connection/reset", () => {
      void this.load();
    });
    ctx.effect(() => async () => {
      state.closed = true;
      ++state.generation;
      state.cancelLoad?.();
      await Promise.all(state.tasks);
      state.listeners.clear();
    });
  }
  publish(value, availability = "ready") {
    if (this.state.closed) return;
    this.state.value = value;
    this.state.availability = availability;
    ++this.state.version;
    for (const listener of this.state.listeners) {
      try {
        listener();
      } catch (_error) {
      }
    }
  }
  load() {
    const state = this.state;
    if (state.closed) return Promise.resolve(rejected("codex-accounts/unavailable"));
    const timeoutOption = this.options.firstSnapshotTimeoutMs;
    const timeoutMs2 = typeof timeoutOption === "function" ? timeoutOption() : timeoutOption;
    const generation = ++state.generation;
    state.cancelLoad?.();
    this.publish(state.value, "loading");
    const ready = Promise.withResolvers();
    let received = false;
    let failed = false;
    let stream;
    const timeout2 = setTimeout(() => {
      if (state.closed || generation !== state.generation || received) return;
      failed = true;
      stream?.dispose();
      this.publish(state.value, "unavailable");
      ready.resolve(rejected("codex-accounts/unavailable"));
    }, timeoutMs2);
    state.cancelLoad = () => {
      clearTimeout(timeout2);
      stream?.dispose();
      ready.resolve(rejected("codex-accounts/unavailable"));
    };
    const task = (async () => {
      try {
        stream = this.api.watch();
        for await (const value of stream) {
          if (state.closed || generation !== state.generation || failed) break;
          clearTimeout(timeout2);
          const snapshot = snapshotSchema.parse(value);
          this.publish(snapshot);
          received = true;
          ready.resolve({ ok: true, value: snapshot });
        }
      } catch (_error) {
        failed = true;
        ready.resolve(rejected("codex-accounts/unavailable"));
      } finally {
        clearTimeout(timeout2);
        if (!received) ready.resolve(rejected("codex-accounts/unavailable"));
        if (generation === state.generation) {
          state.cancelLoad = null;
          this.publish(state.value, received && !failed ? "disconnected" : "unavailable");
        }
      }
    })();
    state.tasks.add(task);
    void task.finally(() => state.tasks.delete(task));
    return ready.promise;
  }
  async request(method, request) {
    const state = this.state;
    const current = state.value;
    if (state.closed || state.availability !== "ready" || current?.writable !== true) return rejected("codex-accounts/read-only");
    const running = current.attempt?.phase === "running";
    if (method === "beginLogin" && running) return rejected("PI_AI_LOGIN_IN_PROGRESS");
    if (method === "selectAccount") {
      if (request.expectedRevision !== current.revision) return rejected("PI_AI_ACCOUNTS_REVISION_CONFLICT");
      if (running || !current.accounts.some((account) => account.ref === request.ref && account.status === "ready")) {
        return rejected("PI_AI_ACCOUNT_UNAVAILABLE");
      }
    }
    if ((method === "answer" || method === "cancel") && (!running || request.attemptId !== current.attempt.id || method === "answer" && current.attempt.prompt === void 0)) return rejected("PI_AI_ATTEMPT_STALE");
    const generation = state.generation;
    const version = state.version;
    let result;
    try {
      result = await this.api[method](request);
    } catch (_error) {
      return rejected("codex-accounts/unavailable");
    }
    if (!result?.ok) return safeResult(result);
    const parsed = snapshotSchema.safeParse(result.value);
    if (!parsed.success) return rejected("codex-accounts/invalid-snapshot");
    if (state.closed || generation !== state.generation) return rejected("codex-accounts/unavailable");
    if (version === state.version) this.publish(parsed.data);
    return { ok: true, value: parsed.data };
  }
  beginLogin(request) {
    return this.request("beginLogin", request);
  }
  selectAccount(request) {
    return this.request("selectAccount", request);
  }
  answer(request) {
    return this.request("answer", request);
  }
  cancel(request) {
    return this.request("cancel", request);
  }
};
var inject = ["remote"];
var Config = configSchema;
async function apply(ctx, config) {
  await ctx.remote.$mount(remoteContribution);
  await ctx.plugin(CodexAccountsUi, config);
}

// accounts/client.js
var client_exports = {};
__export(client_exports, {
  apply: () => apply2,
  inject: () => inject2
});
var import_react = __toESM(require("react"), 1);
var { createElement: h, useEffect, useId, useRef, useState } = import_react.default;
var NS = "nbstarry.codexAccounts";
var en = {
  title: "Codex accounts",
  loading: "Loading accounts\u2026",
  empty: "No saved accounts",
  scope: "All Codex tasks, including running tasks, use the selected account for their next model request. Existing conversations continue with their context under that account. Requests already sent finish on the previous account.",
  current: "Global account",
  add: "Add account",
  label: "Account label (optional)",
  addHint: "Adding an account keeps your saved accounts and does not switch accounts. Confirm or choose another OpenAI account on the authorization page; an existing browser sign-in may reuse the same account.",
  ready: "Ready",
  expired: "Sign-in required",
  unavailable: "Unavailable",
  readonly: "Account changes are not available with your current access.",
  serviceUnavailable: "Account management is unavailable. Refresh after native support is enabled.",
  disconnected: "Account updates stopped. Refresh to reconnect; saved accounts remain read-only.",
  failed: "Could not update accounts. Refresh and try again.",
  retry: "Refresh",
  pending: "Saving\u2026",
  login: "Signing in to {label}",
  authorized: "Account saved. Select it to use it.",
  cancelled: "Sign-in cancelled",
  loginFailed: "Sign-in failed. Add the account again to retry.",
  answer: "Continue",
  cancel: "Cancel sign-in",
  open: "Open sign-in page",
  code: "Authorization code",
  response: "Authorization answer",
  unknown: "Unknown account"
};
var zh = {
  title: "Codex \u8D26\u53F7",
  loading: "\u6B63\u5728\u52A0\u8F7D\u8D26\u53F7\u2026",
  empty: "\u6682\u65E0\u5DF2\u4FDD\u5B58\u8D26\u53F7",
  scope: "\u9009\u4E2D\u540E\uFF0C\u6240\u6709 Codex \u4EFB\u52A1\uFF08\u5305\u62EC\u8FD0\u884C\u4E2D\u7684\u4EFB\u52A1\uFF09\u4ECE\u4E0B\u4E00\u6B21\u6A21\u578B\u8BF7\u6C42\u8D77\u4F7F\u7528\u8BE5\u8D26\u53F7\u3002\u5DF2\u6709\u5BF9\u8BDD\u5C06\u7531\u8BE5\u8D26\u53F7\u63A5\u7740\u5904\u7406\u539F\u6709\u4E0A\u4E0B\u6587\u3002\u5DF2\u53D1\u51FA\u7684\u8BF7\u6C42\u4ECD\u7531\u539F\u8D26\u53F7\u5B8C\u6210\uFF0C\u4E0D\u4F1A\u4E2D\u65AD\u3002",
  current: "\u5168\u5C40\u8D26\u53F7",
  add: "\u6DFB\u52A0\u8D26\u53F7",
  label: "\u8D26\u53F7\u540D\u79F0\uFF08\u53EF\u9009\uFF09",
  addHint: "\u6DFB\u52A0\u4E0D\u4F1A\u8986\u76D6\u5DF2\u4FDD\u5B58\u7684\u8D26\u53F7\uFF0C\u4E5F\u4E0D\u4F1A\u5207\u6362\u8D26\u53F7\u3002\u8BF7\u5728\u6388\u6743\u9875\u786E\u8BA4\u6216\u9009\u62E9\u53E6\u4E00\u4E2A OpenAI \u8D26\u53F7\uFF1B\u6D4F\u89C8\u5668\u5DF2\u6709\u767B\u5F55\u53EF\u80FD\u590D\u7528\u540C\u4E00\u8D26\u53F7\u3002",
  ready: "\u53EF\u7528",
  expired: "\u9700\u8981\u767B\u5F55",
  unavailable: "\u4E0D\u53EF\u7528",
  serviceUnavailable: "\u8D26\u53F7\u7BA1\u7406\u4E0D\u53EF\u7528\uFF0C\u8BF7\u542F\u7528\u539F\u751F\u652F\u6301\u540E\u5237\u65B0",
  disconnected: "\u8D26\u53F7\u66F4\u65B0\u5DF2\u65AD\u5F00\uFF0C\u8BF7\u5237\u65B0\u91CD\u8FDE\uFF1B\u5DF2\u4FDD\u5B58\u8D26\u53F7\u4EC5\u53EF\u67E5\u770B",
  readonly: "\u5F53\u524D\u6743\u9650\u4E0D\u5141\u8BB8\u66F4\u6539\u8D26\u53F7",
  failed: "\u672A\u80FD\u66F4\u65B0\u8D26\u53F7\uFF0C\u8BF7\u5237\u65B0\u540E\u91CD\u8BD5",
  retry: "\u5237\u65B0",
  pending: "\u6B63\u5728\u4FDD\u5B58\u2026",
  login: "\u6B63\u5728\u767B\u5F55 {label}",
  authorized: "\u8D26\u53F7\u5DF2\u4FDD\u5B58\uFF0C\u8BF7\u9009\u4E2D\u540E\u4F7F\u7528",
  cancelled: "\u767B\u5F55\u5DF2\u53D6\u6D88",
  loginFailed: "\u767B\u5F55\u5931\u8D25\uFF0C\u8BF7\u91CD\u65B0\u6DFB\u52A0\u8D26\u53F7\u540E\u91CD\u8BD5",
  answer: "\u7EE7\u7EED",
  cancel: "\u53D6\u6D88\u767B\u5F55",
  open: "\u6253\u5F00\u767B\u5F55\u9875\u9762",
  code: "\u6388\u6743\u7801",
  response: "\u6388\u6743\u56DE\u7B54",
  unknown: "\u672A\u547D\u540D\u8D26\u53F7"
};
var css = `
.nbstarry-accounts{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-settings-card-fill);font:inherit;margin-block:20px;padding:12px 14px;border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:12px}
.nbstarry-accounts h3{font-size:16px;font-weight:500;margin:0 0 12px}
.nbstarry-accounts fieldset{border:0;padding:0;margin:0;min-width:0}
.nbstarry-accounts legend{font-size:13px;margin-bottom:8px}
.nbstarry-accounts .ca-row{display:flex;align-items:center;gap:8px;padding-block:8px;overflow-wrap:anywhere}
.nbstarry-accounts .ca-meta{color:var(--dsw-alias-label-secondary);font-size:13px}
.nbstarry-accounts .ca-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:12px}
.nbstarry-accounts button,.nbstarry-accounts input:not([type=radio]),.nbstarry-accounts select{box-sizing:border-box;font:inherit;font-size:13px;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-module-platform);border:1px solid var(--dsw-alias-border-l3);border-radius:6px;padding:7px 10px;max-width:100%}
.nbstarry-accounts button{cursor:pointer}.nbstarry-accounts button:disabled{opacity:.5;cursor:default}
.nbstarry-accounts :focus-visible{outline:2px solid var(--dsw-alias-label-primary);outline-offset:2px}
.nbstarry-accounts p{font-size:13px;overflow-wrap:anywhere}.nbstarry-accounts [role=alert]{color:var(--dsw-alias-state-error-primary)}.nbstarry-accounts a{color:inherit;text-decoration:underline}
@media(hover:hover){.nbstarry-accounts button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}}
@media(max-width:560px){.nbstarry-accounts .ca-row{flex-wrap:wrap}.nbstarry-accounts .ca-actions input{width:100%}}
.nbstarry-accounts input[type=radio]{flex-shrink:0}.nbstarry-accounts .ca-status{margin-left:auto}
`;
var safeUrl = (value) => {
  try {
    const url = new URL(value);
    if (url.origin !== "https://auth.openai.com" || url.username || url.password || url.hash) return;
    if (url.pathname === "/oauth/authorize" || url.href === "https://auth.openai.com/codex/device") return url.href;
  } catch {
    return void 0;
  }
};
function AccountsCard({ useAccounts, useAvailability, load, beginLogin, selectAccount, answer, cancel, t }) {
  const snapshot = useAccounts((value) => value);
  const availability = useAvailability((value) => value);
  const connected = availability === "ready";
  const [label, setLabel] = useState("");
  const [reply, setReply] = useState({ attemptId: null, value: "" });
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState(false);
  const live = useRef({ mounted: true, sequence: 0, pending: false });
  const id = useId();
  useEffect(() => {
    live.current.mounted = true;
    live.current.pending = false;
    void refresh();
    return () => {
      live.current.mounted = false;
      ++live.current.sequence;
    };
  }, []);
  const attempt = snapshot?.attempt;
  const running = attempt?.phase === "running";
  const writable = connected && snapshot?.writable === true;
  const disabled = !writable || pending;
  const operation = async (action) => {
    if (live.current.pending) return;
    live.current.pending = true;
    const sequence = ++live.current.sequence;
    setPending(true);
    setFailure(false);
    try {
      const result = await action();
      if (live.current.mounted && sequence === live.current.sequence && result?.ok === false) setFailure(true);
    } catch {
      if (live.current.mounted && sequence === live.current.sequence) setFailure(true);
    } finally {
      if (live.current.mounted && sequence === live.current.sequence) {
        live.current.pending = false;
        setPending(false);
      }
    }
  };
  function refresh() {
    return operation(load);
  }
  const submitAnswer = (event) => {
    event.preventDefault();
    if (disabled || !running || !attempt.prompt || reply.attemptId !== attempt.id || !reply.value) return;
    const value = reply.value;
    setReply({ attemptId: null, value: "" });
    return operation(() => answer({ attemptId: attempt.id, value }));
  };
  const loginUrl = safeUrl(attempt?.notice?.url);
  const prompt = attempt?.prompt;
  const response = reply.attemptId === attempt?.id ? reply.value : "";
  const field = prompt?.kind === "select" ? h(
    "select",
    {
      id: `${id}-answer`,
      value: response,
      disabled,
      onChange: (event) => setReply({ attemptId: attempt.id, value: event.target.value })
    },
    h("option", { value: "", disabled: true }, t("response")),
    ...(prompt.options ?? []).map((option) => h("option", { key: option.id, value: option.id }, option.label))
  ) : h("input", {
    id: `${id}-answer`,
    type: prompt?.kind === "secret" ? "password" : "text",
    autoComplete: "off",
    value: response,
    disabled,
    onChange: (event) => setReply({ attemptId: attempt.id, value: event.target.value })
  });
  return h(
    "section",
    { className: "nbstarry-accounts", "aria-labelledby": `${id}-title`, "aria-busy": pending || availability === "loading" },
    h("style", null, css),
    h("h3", { id: `${id}-title` }, t("title")),
    (!connected || snapshot === null) && h("p", { role: "status" }, t(
      availability === "loading" ? "loading" : availability === "disconnected" ? "disconnected" : "serviceUnavailable"
    )),
    snapshot !== null && h(
      import_react.default.Fragment,
      null,
      connected && !writable && h("p", { role: "status" }, t("readonly")),
      snapshot.accounts.length === 0 ? h("p", null, t("empty")) : h(
        "fieldset",
        { disabled: disabled || running, "aria-describedby": `${id}-scope` },
        h("legend", null, t("current")),
        h("p", { id: `${id}-scope`, className: "ca-meta" }, t("scope")),
        ...snapshot.accounts.map((account) => h(
          "label",
          { key: account.ref, className: "ca-row" },
          h("input", {
            type: "radio",
            name: `${id}-current`,
            value: account.ref,
            checked: snapshot.activeRef === account.ref,
            disabled: disabled || running || account.status !== "ready",
            onChange: () => {
              if (!disabled && !running && account.status === "ready" && account.ref !== snapshot.activeRef)
                return operation(() => selectAccount({ ref: account.ref, expectedRevision: snapshot.revision }));
            }
          }),
          h("span", null, account.label || t("unknown")),
          h("span", { className: "ca-meta" }, account.maskedAccountId),
          h("span", { className: "ca-meta ca-status" }, t(["ready", "expired"].includes(account.status) ? account.status : "unavailable"))
        ))
      ),
      h(
        "form",
        { className: "ca-actions", onSubmit: (event) => {
          event.preventDefault();
          if (!disabled && !running) return operation(() => beginLogin(label.trim() ? { label: label.trim() } : {}));
        } },
        h("label", { htmlFor: `${id}-label` }, t("label")),
        h("input", {
          id: `${id}-label`,
          value: label,
          maxLength: 100,
          disabled: disabled || running,
          onChange: (event) => setLabel(event.target.value)
        }),
        h("button", { type: "submit", disabled: disabled || running, "aria-describedby": `${id}-add-hint` }, t("add"))
      ),
      h("p", { id: `${id}-add-hint`, className: "ca-meta" }, t("addHint"))
    ),
    writable && running && h(
      "div",
      { "aria-live": "polite" },
      h("p", null, t("login", { label: attempt.targetLabel || t("unknown") })),
      attempt.notice?.message && h("p", null, attempt.notice.message),
      loginUrl && h("a", { href: loginUrl, target: "_blank", rel: "noopener noreferrer" }, t("open")),
      attempt.notice?.code && h("p", null, t("code"), ": ", h("code", null, attempt.notice.code)),
      prompt && h(
        "form",
        { onSubmit: submitAnswer },
        h("label", { htmlFor: `${id}-answer` }, prompt.message || t("response")),
        field,
        h("button", { type: "submit", disabled: disabled || !response }, t("answer"))
      ),
      h("button", { type: "button", disabled, onClick: () => {
        if (!disabled) return operation(() => cancel({ attemptId: attempt.id }));
      } }, t("cancel"))
    ),
    connected && attempt && attempt.phase !== "running" && h("p", { role: "status" }, t(
      attempt.phase === "authorized" ? "authorized" : attempt.phase === "cancelled" ? "cancelled" : "loginFailed"
    )),
    pending && h("p", { role: "status" }, t("pending")),
    failure && connected && h("p", { role: "alert" }, t("failed")),
    h("button", { type: "button", disabled: pending, onClick: refresh }, t("retry"))
  );
}
var inject2 = ["slots", "locale", "codexAccountsUi"];
function apply2(ctx) {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), "codex-accounts: locale");
  const adapter = ctx.codexAccountsUi;
  ctx.slots.inject("settings.models.footer", () => ctx.slots.register({
    name: "settings.models.footer",
    id: "nbstarry-codex-accounts",
    order: 20,
    locale: NS,
    inject: () => ({
      hooks: { accounts: adapter.snapshot, availability: adapter.availability },
      load: () => adapter.load(),
      beginLogin: (request) => adapter.beginLogin(request),
      selectAccount: (request) => adapter.selectAccount(request),
      answer: (request) => adapter.answer(request),
      cancel: (request) => adapter.cancel(request)
    })
  }, AccountsCard));
}

// controls.js
var React2 = __toESM(require("react"), 1);
var inject3 = ["slots", "locale", "sessions", "remote", "remote.commands", "modelDirectories"];
var h2 = React2.createElement;
var ns = "codex-controls";
var slot = "conversation.input.right";
var zh2 = {
  fast: "Fast",
  fastOn: "Codex Fast\uFF1A\u5DF2\u5F00\u542F\uFF08\u70B9\u51FB\u5173\u95ED\uFF09",
  fastOff: "Codex Fast\uFF1A\u5DF2\u5173\u95ED\uFF08\u70B9\u51FB\u5F00\u542F\uFF09",
  priority: "\u4F7F\u7528 Codex \u4F18\u5148\u5904\u7406\uFF0C\u53EF\u80FD\u4EA7\u751F\u989D\u5916\u7528\u91CF\u8D39\u7528\u3002",
  inherit: "\u5B50\u4EE3\u7406\u4F1A\u7EE7\u627F Fast \u8BBE\u7F6E\u3002",
  separate: "\u5B50\u4EE3\u7406\u4E0D\u4F1A\u7EE7\u627F Fast \u8BBE\u7F6E\u3002",
  persistent: "\u6301\u7EED",
  persistentOn: "Codex \u6301\u7EED\u6A21\u5F0F\uFF1A\u5DF2\u5F00\u542F\uFF08\u70B9\u51FB\u5173\u95ED\uFF09",
  persistentOff: "Codex \u6301\u7EED\u6A21\u5F0F\uFF1A\u5DF2\u5173\u95ED\uFF08\u70B9\u51FB\u5F00\u542F\uFF09",
  deadline: "\u5F53\u524D\u622A\u6B62",
  busy: "\u5207\u6362\u4E2D\u2026",
  failed: "\u5207\u6362\u5931\u8D25",
  unavailable: "\u547D\u4EE4\u4E0D\u53EF\u7528",
  malformed: "\u8FD4\u56DE\u683C\u5F0F\u65E0\u6548"
};
var en2 = {
  fast: "Fast",
  fastOn: "Codex Fast: ON (click to turn off)",
  fastOff: "Codex Fast: OFF (click to turn on)",
  priority: "Use Codex priority processing. Additional usage costs may apply.",
  inherit: "Subagents inherit the Fast setting.",
  separate: "Subagents do not inherit the Fast setting.",
  persistent: "Persistent",
  persistentOn: "Codex Persistent Mode: ON (click to turn off)",
  persistentOff: "Codex Persistent Mode: OFF (click to turn on)",
  deadline: "Deadline",
  busy: "Updating\u2026",
  failed: "Toggle failed",
  unavailable: "Command unavailable",
  malformed: "Invalid response"
};
var css2 = [
  ".codex-toggle{display:inline-flex;align-items:center;gap:5px;height:28px;padding:0 8px;border-radius:var(--dsw-radius-sm,6px);border:1px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary);font-size:12px;font-weight:500;line-height:18px;cursor:pointer;outline:none;white-space:nowrap;user-select:none;transition:background .12s ease,color .12s ease,border-color .12s ease}",
  ".codex-toggle:focus-visible{box-shadow:0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary))}",
  "@media (hover:hover){.codex-toggle:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}}",
  ".codex-toggle:disabled{opacity:.6;cursor:wait}",
  '.codex-toggle[data-active="true"]{color:var(--dsw-alias-state-business-primary);background:var(--dsw-alias-interactive-bg-hover);background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 12%,transparent);border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 32%,transparent)}',
  '@media (hover:hover){.codex-toggle[data-active="true"]:hover:not(:disabled){background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 18%,transparent)}}',
  '.codex-toggle[data-error="true"]{color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary)}',
  ".codex-toggle-icon{flex:none;display:block}",
  "@media (max-width:640px){.codex-toggle-label{display:none}.codex-toggle{padding:0 6px}}",
  "@media (prefers-reduced-motion:reduce){.codex-toggle{transition:none}}"
].join("\n");
function parseCommandPayload(response, mode, t) {
  if (!response?.ok) throw new Error(response?.error?.message || t("failed"));
  const result = response.value?.result;
  if (!result) throw new Error(t("unavailable"));
  if (result.kind === "error") throw new Error(result.text || t("failed"));
  let payload;
  try {
    payload = JSON.parse(result.text);
  } catch {
    throw new Error(t("malformed"));
  }
  const enabled = payload?.state?.enabled;
  if (payload?.ok !== true || typeof enabled !== "boolean" && !(mode === "fast" && enabled === null)) {
    throw new Error(t("malformed"));
  }
  return payload.state;
}
function Toggle({ mode, projection, execute, t, inherit }) {
  const fast = mode === "fast";
  const [fallback, setFallback] = React2.useState(null);
  const [busy, setBusy] = React2.useState(false);
  const [error, setError] = React2.useState("");
  const probe = React2.useRef(null);
  const pending = React2.useRef(null);
  const missing = projection == null;
  React2.useEffect(() => {
    if (!missing || pending.current) return;
    const controller = new AbortController();
    probe.current = controller;
    execute(mode, "status", controller.signal, t).then((state2) => {
      if (!controller.signal.aborted) setFallback(state2);
    }).catch(() => {
    });
    return () => controller.abort();
  }, [missing, mode, execute, t]);
  React2.useEffect(() => () => pending.current?.abort(), []);
  const state = projection ?? fallback;
  const enabled = state?.enabled === true;
  let title = t(mode + (enabled ? "On" : "Off"));
  if (fast) {
    title += `
${t("priority")} ${t(inherit ? "inherit" : "separate")}`;
  } else if (enabled && Number.isFinite(state.deadlineAt)) {
    const utc = new Date(state.deadlineAt).toISOString().slice(0, 16).replace("T", " ");
    title += ` \xB7 ${t("deadline")}: ${utc} UTC`;
  }
  if (error) title += ` (${error})`;
  if (busy) title = `${t(mode)} \xB7 ${t("busy")}`;
  async function onToggle() {
    if (pending.current) return;
    probe.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError("");
    try {
      const next = await execute(mode, enabled ? "off" : "on", controller.signal, t);
      if (!controller.signal.aborted) setFallback(next);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause?.message || t("failed"));
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return h2(
    "button",
    {
      type: "button",
      className: "codex-toggle",
      "data-testid": `codex-${mode}-toggle`,
      "data-active": String(enabled),
      "data-error": String(Boolean(error)),
      "aria-pressed": enabled,
      "aria-busy": busy,
      "aria-label": title,
      title,
      disabled: busy,
      onClick: onToggle
    },
    h2("svg", {
      className: "codex-toggle-icon",
      width: 15,
      height: 15,
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      strokeWidth: 2,
      strokeLinecap: "round",
      strokeLinejoin: "round",
      "aria-hidden": true
    }, h2("path", {
      d: fast ? "M14 2 4 14h7l-1 8 10-12h-7z" : "M18.178 8c5.096 0 5.096 8 0 8-5.095 0-7.133-8-12.739-8-4.585 0-4.585 8 0 8 5.606 0 7.644-8 12.74-8z"
    })),
    h2("span", { className: "codex-toggle-label" }, t(mode))
  );
}
function useValue({ useProjection, useSessions, sessionId }, key) {
  const direct = useProjection(key);
  const cached = useSessions((s) => s.projectionsBySession[sessionId]?.values[key]);
  return direct === void 0 ? cached : direct;
}
function Controls(props) {
  const { sessionId, isRoot, useDirectory, useInherit, load, execute, t } = props;
  const inherit = useInherit((value) => value ?? true);
  const persistent = useValue(props, "codexPersistent");
  const fast = useValue(props, "codexFast");
  const subagent = useValue(props, "subagent");
  const model = useValue(props, "modelSelection");
  const selection = useDirectory((s) => s.current) ?? model?.next;
  const root = sessionId && isRoot && !subagent && !persistent?.isSubagent && persistent?.eligible !== false;
  React2.useEffect(() => {
    if (root) load();
  }, [root, load]);
  if (!root || selection?.provider !== "openai-codex") return null;
  return h2(
    React2.Fragment,
    null,
    h2("style", null, css2),
    h2(Toggle, { key: `fast:${sessionId}`, mode: "fast", projection: fast, execute, t, inherit }),
    selection.model === "gpt-6.3-astra" && h2(Toggle, {
      key: `persistent:${sessionId}`,
      mode: "persistent",
      projection: persistent,
      execute,
      t
    })
  );
}
function fixed(value) {
  return { getSnapshot: () => value, subscribe: () => () => {
  } };
}
function apply3(ctx, { fastInheritSubagents = true } = {}) {
  const inherit = typeof fastInheritSubagents === "boolean" ? fixed(fastInheritSubagents) : fastInheritSubagents;
  ctx.effect(() => ctx.locale.register(ns, { zh: zh2, en: en2 }));
  ctx.slots.inject(slot, () => ctx.slots.register({
    name: slot,
    id: "codex-controls",
    order: 10,
    locale: ns,
    inject(sessionId) {
      const isRoot = ctx.sessions.subagentAddress(sessionId) === void 0;
      let directory;
      if (isRoot) {
        try {
          directory = ctx.modelDirectories.directoryFor(sessionId);
        } catch {
        }
      }
      return {
        isRoot,
        hooks: { directory: directory?.store ?? fixed({ current: null }), inherit },
        load: () => directory?.load().catch(() => {
        }),
        async execute(mode, action, signal, t) {
          const input = mode === "fast" ? `/fast ${action} --json` : `/persistent ${JSON.stringify({ action })}`;
          const result = await ctx.remote.commands.execute(sessionId, input, [], signal);
          return parseCommandPayload(result, mode, t);
        }
      };
    }
  }, Controls));
}

// settings.js
var import_react2 = require("react");
var ns2 = "codex-settings";
var flags = ["fastDefaultForNewSessions", "fastInheritSubagents", "overloadRetry"];
var timeout = "accountsFirstSnapshotTimeoutMs";
var zh3 = {
  fastDefaultForNewSessions: "\u65B0\u5EFA\u7A7A\u767D\u6839\u4F1A\u8BDD\u9ED8\u8BA4\u5F00\u542F Fast",
  defaultHint: "\u4EC5\u5BF9 Codex \u8BF7\u6C42\u751F\u6548\uFF0C\u4F18\u5148\u5904\u7406\u53EF\u80FD\u989D\u5916\u6D88\u8017\u989D\u5EA6\u3002",
  fastInheritSubagents: "\u5B50\u4EE3\u7406\u548C\u56E2\u961F\u6210\u5458\u7EE7\u627F Fast",
  inheritHint: "\u8DDF\u968F\u6839\u4F1A\u8BDD\u5B9E\u65F6\u5207\u6362\uFF0C\u9664\u975E\u6210\u5458\u5DF2\u6709\u5355\u72EC\u8BBE\u7F6E\u3002",
  overloadRetry: "\u8BC6\u522B\u53EF\u91CD\u8BD5\u7684 Codex \u77AC\u6001\u9519\u8BEF",
  retryHint: "\u53EA\u6807\u8BB0\u7279\u5B9A\u8FC7\u8F7D\u548C WebSocket \u9519\u8BEF\uFF0C\u91CD\u8BD5\u6B21\u6570\u7531\u5BBF\u4E3B\u51B3\u5B9A\u3002",
  accountsFirstSnapshotTimeoutMs: "\u8D26\u53F7\u9996\u6B21\u52A0\u8F7D\u8D85\u65F6\uFF08\u6BEB\u79D2\uFF09",
  timeoutHint: "\u4E0B\u6B21\u52A0\u8F7D\u65F6\u751F\u6548\uFF0C\u8303\u56F4 1\u2013120000\u3002",
  save: "\u4FDD\u5B58",
  saved: "\u5DF2\u4FDD\u5B58",
  pending: "\u6B63\u5728\u4FDD\u5B58\u2026",
  cancel: "\u64A4\u9500\u66F4\u6539",
  unavailable: "\u5F53\u524D\u65E0\u6CD5\u7F16\u8F91\u63D2\u4EF6\u8BBE\u7F6E\u3002",
  error: "\u672A\u4FDD\u5B58\u3002\u8BF7\u64A4\u9500\u66F4\u6539\uFF0C\u6838\u5BF9\u6700\u65B0\u8BBE\u7F6E\u540E\u91CD\u8BD5\u3002",
  title: "Codex \u8BBE\u7F6E"
};
var en3 = {
  fastDefaultForNewSessions: "Default to Fast in new blank sessions",
  defaultHint: "Priority processing applies to Codex only and may use extra credits.",
  fastInheritSubagents: "Share Fast with subagents and teammates",
  inheritHint: "Follow the root session unless a member has an explicit selection.",
  overloadRetry: "Classify transient Codex failures",
  retryHint: "Only exact overload and WebSocket failures are included. Host retry limits still apply.",
  accountsFirstSnapshotTimeoutMs: "First account snapshot timeout (ms)",
  timeoutHint: "Applies on the next load. Enter 1\u2013120000.",
  save: "Save",
  saved: "Saved",
  pending: "Saving\u2026",
  cancel: "Discard changes",
  unavailable: "Settings are unavailable for editing.",
  error: "Not saved. Discard changes and review the latest settings before retrying.",
  title: "Codex settings"
};
var css3 = `
.codex-settings label{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:16px 0;border-bottom:1px solid var(--dsw-alias-border-l3);font-size:14px;font-weight:500}
.codex-settings small{display:block;margin-top:4px;color:var(--dsw-alias-label-secondary);font-size:12px;font-weight:400}
.codex-settings input[type=checkbox]{appearance:auto;width:18px;height:18px;accent-color:var(--dsw-alias-state-business-primary);cursor:pointer}
.codex-settings input[type=number],.codex-settings button{font:inherit;color:inherit;border:1px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-module-platform);border-radius:7px;padding:6px 12px}
.codex-settings input[type=number]{width:100px;min-width:78px}
.codex-settings footer{display:flex;align-items:center;flex-wrap:wrap;gap:12px;margin:20px 0;font-size:13px}
.codex-settings button{cursor:pointer}
.codex-settings button[type=submit]{background:var(--dsw-alias-label-primary);color:var(--dsw-alias-bg-module-platform)}
.codex-settings :disabled{opacity:.55;cursor:default}
`;
function Settings({ view, form, t }) {
  const [draft, setDraft] = (0, import_react2.useState)(null);
  const [status, setStatus] = (0, import_react2.useState)("");
  const saving = (0, import_react2.useRef)(false);
  if (view !== "page") return null;
  if (!form?.state.value) return (0, import_react2.createElement)("p", null, t("unavailable"));
  const current = draft ?? form.state;
  const disabled = !form.state.writable || status === "pending";
  const ops = [...flags, timeout].flatMap((key) => {
    const value = current.value[key];
    return value === form.state.value[key] ? [] : [{ op: "set", path: [key], value }];
  });
  const field = (name, hint) => {
    const numeric = name === timeout;
    return (0, import_react2.createElement)(
      "label",
      { key: name },
      (0, import_react2.createElement)("span", null, t(name), (0, import_react2.createElement)("small", null, t(hint))),
      (0, import_react2.createElement)("input", {
        name,
        disabled,
        "aria-label": t(name),
        ...numeric ? { type: "number", min: 1, max: 12e4, step: 1, required: true, value: current.value[name] } : { type: "checkbox", checked: current.value[name] },
        onChange({ target }) {
          const input = numeric ? target.value === "" ? "" : target.valueAsNumber : target.checked;
          setDraft({ revision: current.revision, value: { ...current.value, [name]: input } });
          setStatus("");
        }
      })
    );
  };
  async function submit(event) {
    event.preventDefault();
    if (disabled || saving.current || !ops.length || !event.currentTarget.reportValidity()) return;
    saving.current = true;
    setStatus("pending");
    try {
      const accepted = await form.mutate(ops, current.revision);
      if (accepted) setDraft(null);
      setStatus(accepted ? "saved" : "error");
    } catch (_error) {
      setStatus("error");
    } finally {
      saving.current = false;
    }
  }
  return (0, import_react2.createElement)(
    "form",
    { className: "codex-settings", "aria-label": t("title"), onSubmit: submit },
    (0, import_react2.createElement)("style", null, css3),
    field(flags[0], "defaultHint"),
    field(flags[1], "inheritHint"),
    field(flags[2], "retryHint"),
    field(timeout, "timeoutHint"),
    (0, import_react2.createElement)(
      "footer",
      null,
      (0, import_react2.createElement)("button", { type: "submit", disabled: disabled || !ops.length }, t("save")),
      draft && (0, import_react2.createElement)("button", { type: "button", disabled, onClick() {
        setDraft(null);
        setStatus("");
      } }, t("cancel")),
      (0, import_react2.createElement)("span", { role: "status" }, !form.state.writable ? t("unavailable") : status && t(status))
    )
  );
}
function registerSettings(ctx) {
  ctx.effect(() => ctx.locale.register(ns2, { zh: zh3, en: en3 }));
  ctx.slots.inject("plugins.row.config", () => ctx.slots.register({
    name: "plugins.row.config",
    key: "@nbstarry/dsh-codex#nbstarry-codex",
    locale: ns2
  }, Settings));
}

// client-entry.js
var inject4 = inject3;
async function apply4(ctx, config) {
  apply3(ctx, config);
  registerSettings(ctx);
  await ctx.plugin(client_adapter_exports, { firstSnapshotTimeoutMs: () => config.accountsFirstSnapshotTimeoutMs.get() ?? 1e4 });
  await ctx.plugin(client_exports);
}
return module.exports;}});
