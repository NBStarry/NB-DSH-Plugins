window.__ModuleLoader__.load({
  id: '@local/dsh-agent-team-fork',
  factory(require) {
    const module = { exports: {} };
    const exports = module.exports;
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target2, all) => {
  for (var name in all)
    __defProp(target2, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target2) => (target2 = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target2, "default", { value: mod, enumerable: true }) : target2,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// packages/experimental/client-ui-agent-team/src/client/index.ts
var index_exports = {};
__export(index_exports, {
  apply: () => apply,
  inject: () => inject
});
module.exports = __toCommonJS(index_exports);

// packages/experimental/client-ui-agent-team/src/client/mount.ts
var import_react4 = require("react");

// packages/experimental/client-ui-agent-team/src/client/board-adapter.ts
var import_react = require("react");

// board/contract.js
var import_zod = require("zod");
var PACKAGE = "@local/dsh-agent-team-fork";
var obj = import_zod.z.strictObject;
var id = import_zod.z.string().min(1);
var seq = import_zod.z.number().int().nonnegative();
var time = import_zod.z.iso.datetime();
var targetPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
var target = import_zod.z.string().max(64).regex(targetPattern);
var text = import_zod.z.string().min(1).max(16e3).refine((s) => !!s.trim(), "message is blank");
var status = import_zod.z.enum(["pending", "in_progress", "blocked", "done"]);
var title = import_zod.z.string().max(120);
var goal = import_zod.z.string().max(2e3);
var groupFields = { id, title, status, owners: import_zod.z.array(target), summary: goal };
var groupInput = obj({ ...groupFields, updatedAt: time.optional() });
var bulk = { title: title.optional(), goal: goal.optional(), groups: import_zod.z.array(groupInput).max(32).optional() };
var milestone = obj({ text, groupId: id.optional() });
var MAX_IMAGE_BYTES = 4194304;
var MAX_VISUAL_SNAPSHOTS = 40;
var imageMediaTypeSchema = import_zod.z.enum(["image/png", "image/jpeg", "image/webp", "image/gif"]);
var filename = import_zod.z.string().min(1).max(200);
var bytes = import_zod.z.number().int().positive().max(MAX_IMAGE_BYTES);
var imageInputSchema = obj({
  path: import_zod.z.string().min(1).max(4096).describe("Raster image path inside this session\u2019s workspace (PNG/JPEG/WebP/GIF, up to 4 MiB)."),
  caption: import_zod.z.string().max(300).optional(),
  groupId: id.optional()
});
var imageRefSchema = obj({ id, mediaType: imageMediaTypeSchema, filename, caption: import_zod.z.string().max(300), bytes, groupId: id.optional() });
var visualSnapshotSchema = imageRefSchema.extend({ seq: seq.positive(), time, author: target, postSeq: seq.positive().optional() });
var imageDataSchema = obj({
  id,
  mediaType: imageMediaTypeSchema,
  filename,
  dataBase64: import_zod.z.string().min(1).max(Math.ceil(MAX_IMAGE_BYTES / 3) * 4),
  bytes
});
var storedImageSchema = imageDataSchema.extend({ teamId: id, createdAt: time });
var progressPatchSchema = obj({
  ...bulk,
  expectedRevision: seq.optional(),
  groupUpdate: obj({ id, status: status.optional(), summary: goal.optional() }).optional(),
  milestone: milestone.optional(),
  snapshot: imageInputSchema.optional()
});
var overviewSchema = obj({
  title,
  goal,
  groups: import_zod.z.array(obj({ ...groupFields, updatedAt: time })).max(32),
  milestones: import_zod.z.array(milestone.extend({ seq: seq.positive(), time, author: target })).max(100),
  revision: seq,
  updatedAt: time.nullable(),
  snapshots: import_zod.z.array(visualSnapshotSchema).max(MAX_VISUAL_SNAPSHOTS).optional()
});
var postSchema = obj({
  seq: seq.positive(),
  id,
  time,
  author: target,
  kind: import_zod.z.enum(["brief", "update", "discussion", "decision", "user"]),
  text,
  mentions: import_zod.z.array(target),
  deliveries: import_zod.z.array(obj({ target, status: import_zod.z.enum(["delivered", "failed"]), error: import_zod.z.string().optional() })),
  images: import_zod.z.array(imageRefSchema).max(4).optional()
});
var memberSchema = obj({
  id,
  name: target,
  role: import_zod.z.enum(["lead", "teammate"]),
  status: import_zod.z.enum(["running", "inactive", "provisioning", "failed"]),
  description: import_zod.z.string().optional(),
  provider: import_zod.z.string().optional(),
  context: import_zod.z.enum(["fresh", "fork"]).optional(),
  model: import_zod.z.string().optional(),
  diagnostics: import_zod.z.array(import_zod.z.string()).optional()
});
var taskSchema = obj({
  id,
  revision: seq,
  subject: id,
  description: import_zod.z.string(),
  status: import_zod.z.enum(["pending", "in_progress", "completed", "deleted"]),
  blockedBy: import_zod.z.array(id),
  writeScopes: import_zod.z.array(id),
  ownerName: id.optional(),
  ready: import_zod.z.boolean(),
  writeScopeWarnings: import_zod.z.array(import_zod.z.string()),
  archived: import_zod.z.boolean(),
  archivedAt: import_zod.z.string().optional()
});
var activitySchema = obj({ running: import_zod.z.boolean(), waitingApproval: import_zod.z.boolean(), pendingTool: import_zod.z.string().nullable(), lastActivityText: import_zod.z.string(), updatedAt: time.nullable() });
var snapshotSchema = obj({
  teamId: id.nullable(),
  leadSessionId: id.nullable(),
  writable: import_zod.z.boolean(),
  isTeam: import_zod.z.boolean(),
  overview: overviewSchema,
  posts: import_zod.z.array(postSchema).max(500),
  members: import_zod.z.array(memberSchema),
  tasks: import_zod.z.array(taskSchema),
  activity: import_zod.z.record(id, activitySchema),
  latestBoardSeq: seq
});
var session = obj({ sessionId: id });
var requests = {
  snapshot: session,
  watch: session,
  readImage: session.extend({ imageId: id }),
  postUserMessage: session.extend({ message: text, mentions: import_zod.z.array(target).optional(), notify: import_zod.z.boolean().optional() }),
  updateOverview: session.extend({ ...bulk, expectedRevision: seq }),
  interruptMember: session.extend({ target })
};
var codec = (name, schema) => ({ mode: "strict", typeSymbol: `${PACKAGE}#teamBoard/${name}`, create: () => schema });
var descriptors = Object.entries(requests).map(([method, schema]) => ({
  id: `${PACKAGE}#teamBoard/${method}`,
  service: "teamBoard",
  namespace: "teamBoard",
  method,
  invocation: { kind: "direct" },
  parameters: [{ name: "request", wire: "request", source: "json", codec: codec(`${method}:request`, schema) }],
  ...method === "watch" ? { mode: "stream", cancellation: { parameter: "signal" } } : {},
  result: method === "readImage" ? codec("ImageData", imageDataSchema) : codec("Snapshot", snapshotSchema)
}));
var remoteContribution = { package: PACKAGE, descriptors };

// packages/experimental/client-ui-agent-team/src/client/board-adapter.ts
var INITIAL = { status: "loading", snapshot: null, lastError: null, unreadCount: 0 };
var CONFLICT = "team-board/revision-conflict";
function asError(cause) {
  if (cause instanceof Error) return cause;
  const error = cause;
  return Object.assign(new Error(error?.message ?? String(cause)), { code: error?.code });
}
function unavailable() {
  return Object.assign(new Error("Team Board is unavailable on this Host."), { code: "team-board/unavailable" });
}
function newer(next, current) {
  return current?.isTeam && next.isTeam && next.teamId === current.teamId && next.latestBoardSeq >= current.latestBoardSeq && next.overview.revision >= current.overview.revision && (next.latestBoardSeq > current.latestBoardSeq || next.overview.revision > current.overview.revision);
}
function isUnavailable(error) {
  return ["team-board/unavailable", "gateway/method-unavailable", "gateway/service-unavailable", "gateway/invocation-unavailable", "gateway/endpoint-not-found"].includes(error.code ?? "");
}
function decode(reply) {
  if (!reply.ok) throw asError(reply.error);
  return snapshotSchema.parse(reply.value);
}
function createBoardAdapter(mount) {
  const entries = /* @__PURE__ */ new Map();
  const readCursors = /* @__PURE__ */ new Map();
  let closed = false, mounting;
  const get = (id2) => {
    let entry = entries.get(id2);
    if (!entry) {
      const cursor = readCursors.get(id2);
      entry = {
        state: INITIAL,
        listeners: /* @__PURE__ */ new Set(),
        viewing: 0,
        lastRead: cursor?.seq ?? 0,
        teamId: cursor?.teamId,
        generation: 0,
        watching: false
      };
      entries.set(id2, entry);
    }
    return entry;
  };
  function set(entry, state) {
    entry.state = state;
    for (const listener of entry.listeners) listener();
  }
  function emit(entry, snapshot) {
    const current = entry.state.snapshot;
    if (snapshot.isTeam && current?.isTeam && snapshot.teamId === current.teamId && (snapshot.latestBoardSeq < current.latestBoardSeq || snapshot.overview.revision < current.overview.revision)) return;
    if (snapshot.teamId && snapshot.teamId !== entry.teamId) {
      entry.teamId = snapshot.teamId;
      entry.lastRead = 0;
    }
    if (snapshot.isTeam && entry.viewing) entry.lastRead = snapshot.latestBoardSeq;
    set(entry, {
      status: "ready",
      snapshot,
      lastError: null,
      unreadCount: snapshot.isTeam ? Math.max(0, snapshot.latestBoardSeq - entry.lastRead) : 0
    });
  }
  function fail(entry, cause) {
    const lastError = asError(cause);
    set(entry, { ...entry.state, status: isUnavailable(lastError) ? "unavailable" : "error", lastError });
  }
  async function service() {
    if (closed || !mount) throw unavailable();
    mounting ??= Promise.resolve().then(() => mount(remoteContribution)).catch((error) => {
      mounting = void 0;
      throw error;
    });
    const { api } = await mounting;
    if (closed) throw unavailable();
    return api;
  }
  function stop(entry) {
    ++entry.generation;
    entry.watching = false;
    const watch = entry.watch;
    entry.watch = void 0;
    watch?.dispose();
  }
  function start(id2, entry) {
    if (closed || entry.watching || !entry.listeners.size) return;
    const generation = ++entry.generation;
    const live = () => generation === entry.generation && !closed;
    entry.watching = true;
    set(entry, { ...entry.state, status: "loading", lastError: null });
    void (async () => {
      let watch, first = true;
      try {
        const api = await service();
        if (!live()) return;
        watch = entry.watch = api.watch({ sessionId: id2 });
        for await (const frame of watch) {
          if (!live()) return;
          const snapshot = snapshotSchema.parse(frame);
          if (first && snapshot.isTeam && entry.state.status === "loading") {
            entry.state = { ...entry.state, snapshot: null };
            entry.lastRead = Math.min(entry.lastRead, snapshot.latestBoardSeq);
          }
          first = false;
          emit(entry, snapshot);
        }
        if (live()) throw new Error("Team Board live stream ended. Refresh to reconnect.");
      } catch (error) {
        if (live()) fail(entry, error);
      } finally {
        if (live()) {
          entry.watching = false;
          entry.watch = void 0;
          watch?.dispose();
        }
      }
    })();
  }
  async function refresh(id2) {
    const entry = entries.get(id2);
    const generation = entry?.generation;
    const previous = entry?.state.snapshot;
    try {
      const snapshot = decode(await (await service()).snapshot({ sessionId: id2 }));
      if (entry && !closed && entry.generation === generation) {
        if (entry.state.snapshot === previous || newer(snapshot, entry.state.snapshot)) emit(entry, snapshot);
        if (!entry.watching) start(id2, entry);
      }
    } catch (error) {
      if (entry && !closed && entry.generation === generation && !entry.watching) fail(entry, error);
    }
  }
  function markRead(id2) {
    const entry = entries.get(id2);
    if (!entry?.state.snapshot?.isTeam) return;
    entry.lastRead = entry.state.snapshot.latestBoardSeq;
    if (entry.state.unreadCount) set(entry, { ...entry.state, unreadCount: 0 });
  }
  async function mutate(id2, request) {
    const entry = entries.get(id2), generation = entry?.generation, previous = entry?.state.snapshot;
    try {
      const snapshot = decode(await request(await service()));
      if (entry && !closed && entry.generation === generation && (entry.state.snapshot === previous || newer(snapshot, entry.state.snapshot))) emit(entry, snapshot);
      return snapshot;
    } catch (cause) {
      const error = asError(cause);
      if (!closed && error.code === CONFLICT) await refresh(id2);
      throw error;
    }
  }
  return {
    getSnapshot: (id2) => entries.get(id2)?.state ?? INITIAL,
    subscribe(id2, listener) {
      if (closed) return () => {
      };
      const entry = get(id2);
      entry.listeners.add(listener);
      if (entry.listeners.size === 1) start(id2, entry);
      return () => {
        entry.listeners.delete(listener);
        if (entry.listeners.size || entries.get(id2) !== entry) return;
        stop(entry);
        entries.delete(id2);
        if (!entry.teamId) return;
        readCursors.delete(id2);
        readCursors.set(id2, { teamId: entry.teamId, seq: entry.lastRead });
        if (readCursors.size > 128) readCursors.delete(readCursors.keys().next().value);
      };
    },
    setDiscussionVisible(id2) {
      const entry = get(id2);
      ++entry.viewing;
      markRead(id2);
      return () => {
        --entry.viewing;
      };
    },
    markRead,
    refresh,
    async readImage(sessionId, imageId) {
      const api = await service();
      const reply = await api.readImage({ sessionId, imageId });
      if (!reply.ok) throw asError(reply.error);
      const image = imageDataSchema.parse(reply.value);
      if (image.id !== imageId) throw new Error("Board image ID does not match its request");
      return image;
    },
    postUserMessage: (id2, req) => mutate(id2, (api) => api.postUserMessage({ ...req, sessionId: id2 })),
    updateOverview: (id2, req) => mutate(id2, (api) => api.updateOverview({ ...req, sessionId: id2 })),
    interruptMember: (id2, target2) => mutate(id2, (api) => api.interruptMember({ sessionId: id2, target: target2 })),
    sessionChanged(id2) {
      const entry = entries.get(id2);
      if (entry?.state.snapshot?.isTeam === false && !entry.watching) start(id2, entry);
    },
    reset() {
      for (const [id2, entry] of entries) {
        stop(entry);
        start(id2, entry);
      }
    },
    async dispose() {
      closed = true;
      for (const entry of entries.values()) stop(entry);
      entries.clear();
      readCursors.clear();
      const mounted = await mounting?.catch(() => void 0);
      await mounted?.dispose();
    }
  };
}
function createBoardImageCache(adapter, sessionId, scopeId) {
  const urls = /* @__PURE__ */ new Map();
  const pending = /* @__PURE__ */ new Map();
  const capacity = 64;
  return {
    load(imageId) {
      const key = JSON.stringify([scopeId, imageId]);
      const hit = urls.get(key);
      if (hit) {
        urls.delete(key);
        urls.set(key, hit);
        return Promise.resolve(hit);
      }
      const inFlight = pending.get(key);
      if (inFlight) return inFlight;
      const request = adapter.readImage(sessionId, imageId).then((image) => {
        if (pending.get(key) !== request) throw new DOMException("Board image view closed", "AbortError");
        const bytes2 = Uint8Array.from(atob(image.dataBase64), (char) => char.charCodeAt(0));
        if (!bytes2.length || bytes2.length !== image.bytes) throw new Error("Invalid Board image byte count");
        const url = URL.createObjectURL(new Blob([bytes2], { type: image.mediaType }));
        urls.set(key, url);
        if (urls.size > capacity) {
          const first = urls.keys().next().value;
          URL.revokeObjectURL(urls.get(first));
          urls.delete(first);
        }
        return url;
      }).finally(() => {
        if (pending.get(key) === request) pending.delete(key);
      });
      pending.set(key, request);
      return request;
    },
    clear() {
      pending.clear();
      for (const url of urls.values()) URL.revokeObjectURL(url);
      urls.clear();
    }
  };
}
function useBoardState(adapter, sessionId) {
  const subscribe = (0, import_react.useCallback)((listener) => adapter.subscribe(sessionId, listener), [adapter, sessionId]);
  const snapshot = (0, import_react.useCallback)(() => adapter.getSnapshot(sessionId), [adapter, sessionId]);
  return (0, import_react.useSyncExternalStore)(subscribe, snapshot);
}

// packages/experimental/client-ui-agent-team/src/client/TeamBoardPane.tsx
var import_react2 = require("react");

// packages/experimental/client-ui-agent-team/src/client/TeamBoardPane.module.css
var TeamBoardPane_default = {
  title: "TeamBoardPane_title",
  shortcut: "TeamBoardPane_shortcut",
  shortcutLabel: "TeamBoardPane_shortcutLabel",
  shortcutBadge: "TeamBoardPane_shortcutBadge",
  tabBadge: "TeamBoardPane_tabBadge",
  root: "TeamBoardPane_root",
  srOnly: "TeamBoardPane_srOnly",
  posts: "TeamBoardPane_posts",
  spin: "TeamBoardPane_spin",
  "tb-spin": "TeamBoardPane_tb-spin",
  "tb-pulse": "TeamBoardPane_tb-pulse",
  dot: "TeamBoardPane_dot",
  memberDot: "TeamBoardPane_memberDot",
  topBar: "TeamBoardPane_topBar",
  topBarTitle: "TeamBoardPane_topBarTitle",
  segmented: "TeamBoardPane_segmented",
  segment: "TeamBoardPane_segment",
  segmentCount: "TeamBoardPane_segmentCount",
  segmentUnread: "TeamBoardPane_segmentUnread",
  iconButton: "TeamBoardPane_iconButton",
  primaryButton: "TeamBoardPane_primaryButton",
  outlineButton: "TeamBoardPane_outlineButton",
  accentOutlineButton: "TeamBoardPane_accentOutlineButton",
  subtleButton: "TeamBoardPane_subtleButton",
  ghostButton: "TeamBoardPane_ghostButton",
  dangerButton: "TeamBoardPane_dangerButton",
  notice: "TeamBoardPane_notice",
  errorNotice: "TeamBoardPane_errorNotice",
  noticeIcon: "TeamBoardPane_noticeIcon",
  emptyWrap: "TeamBoardPane_emptyWrap",
  empty: "TeamBoardPane_empty",
  emptyIcon: "TeamBoardPane_emptyIcon",
  emptyInline: "TeamBoardPane_emptyInline",
  overview: "TeamBoardPane_overview",
  discussion: "TeamBoardPane_discussion",
  section: "TeamBoardPane_section",
  sectionHeader: "TeamBoardPane_sectionHeader",
  sectionTitle: "TeamBoardPane_sectionTitle",
  heroEyebrow: "TeamBoardPane_heroEyebrow",
  lightboxHeader: "TeamBoardPane_lightboxHeader",
  sectionIcon: "TeamBoardPane_sectionIcon",
  accentIcon: "TeamBoardPane_accentIcon",
  sectionCount: "TeamBoardPane_sectionCount",
  filterCount: "TeamBoardPane_filterCount",
  hero: "TeamBoardPane_hero",
  heroHeader: "TeamBoardPane_heroHeader",
  published: "TeamBoardPane_published",
  publishedConflict: "TeamBoardPane_publishedConflict",
  publishedHeading: "TeamBoardPane_publishedHeading",
  heroTitle: "TeamBoardPane_heroTitle",
  heroGoal: "TeamBoardPane_heroGoal",
  heroMeta: "TeamBoardPane_heroMeta",
  editForm: "TeamBoardPane_editForm",
  field: "TeamBoardPane_field",
  fieldLabel: "TeamBoardPane_fieldLabel",
  input: "TeamBoardPane_input",
  textarea: "TeamBoardPane_textarea",
  conflictBanner: "TeamBoardPane_conflictBanner",
  errorBanner: "TeamBoardPane_errorBanner",
  formActions: "TeamBoardPane_formActions",
  visualCard: "TeamBoardPane_visualCard",
  imageMain: "TeamBoardPane_imageMain",
  imageSurface: "TeamBoardPane_imageSurface",
  zoomBadge: "TeamBoardPane_zoomBadge",
  visualFooter: "TeamBoardPane_visualFooter",
  imageDetails: "TeamBoardPane_imageDetails",
  imageCaption: "TeamBoardPane_imageCaption",
  imageMetaRow: "TeamBoardPane_imageMetaRow",
  imageCounter: "TeamBoardPane_imageCounter",
  imageStrip: "TeamBoardPane_imageStrip",
  postImageStrip: "TeamBoardPane_postImageStrip",
  imageThumb: "TeamBoardPane_imageThumb",
  imageStatus: "TeamBoardPane_imageStatus",
  lightbox: "TeamBoardPane_lightbox",
  lightboxInner: "TeamBoardPane_lightboxInner",
  lightboxClose: "TeamBoardPane_lightboxClose",
  lightboxStage: "TeamBoardPane_lightboxStage",
  lightboxFooter: "TeamBoardPane_lightboxFooter",
  lightboxNav: "TeamBoardPane_lightboxNav",
  progressCard: "TeamBoardPane_progressCard",
  progressItem: "TeamBoardPane_progressItem",
  progressHeader: "TeamBoardPane_progressHeader",
  progressLabel: "TeamBoardPane_progressLabel",
  progressPct: "TeamBoardPane_progressPct",
  progressBar: "TeamBoardPane_progressBar",
  groupGrid: "TeamBoardPane_groupGrid",
  memberGrid: "TeamBoardPane_memberGrid",
  list: "TeamBoardPane_list",
  card: "TeamBoardPane_card",
  taskCard: "TeamBoardPane_taskCard",
  memberCard: "TeamBoardPane_memberCard",
  cardHeader: "TeamBoardPane_cardHeader",
  cardTitle: "TeamBoardPane_cardTitle",
  taskSubject: "TeamBoardPane_taskSubject",
  memberHandle: "TeamBoardPane_memberHandle",
  cardBody: "TeamBoardPane_cardBody",
  cardMeta: "TeamBoardPane_cardMeta",
  metaChip: "TeamBoardPane_metaChip",
  metaText: "TeamBoardPane_metaText",
  monoTag: "TeamBoardPane_monoTag",
  time: "TeamBoardPane_time",
  badge: "TeamBoardPane_badge",
  taskSubjectRow: "TeamBoardPane_taskSubjectRow",
  blockedRow: "TeamBoardPane_blockedRow",
  selectWrap: "TeamBoardPane_selectWrap",
  selectLabel: "TeamBoardPane_selectLabel",
  selectControl: "TeamBoardPane_selectControl",
  selectChevron: "TeamBoardPane_selectChevron",
  select: "TeamBoardPane_select",
  memberIdentity: "TeamBoardPane_memberIdentity",
  roleBadge: "TeamBoardPane_roleBadge",
  memberModel: "TeamBoardPane_memberModel",
  memberDesc: "TeamBoardPane_memberDesc",
  pendingTool: "TeamBoardPane_pendingTool",
  memberActivity: "TeamBoardPane_memberActivity",
  memberActions: "TeamBoardPane_memberActions",
  timeline: "TeamBoardPane_timeline",
  timelineItem: "TeamBoardPane_timelineItem",
  timelineDot: "TeamBoardPane_timelineDot",
  timelineBody: "TeamBoardPane_timelineBody",
  timelineMeta: "TeamBoardPane_timelineMeta",
  timelineText: "TeamBoardPane_timelineText",
  filters: "TeamBoardPane_filters",
  postList: "TeamBoardPane_postList",
  postCard: "TeamBoardPane_postCard",
  postHeader: "TeamBoardPane_postHeader",
  postAuthorRow: "TeamBoardPane_postAuthorRow",
  avatar: "TeamBoardPane_avatar",
  authorName: "TeamBoardPane_authorName",
  postSeq: "TeamBoardPane_postSeq",
  postBody: "TeamBoardPane_postBody",
  mention: "TeamBoardPane_mention",
  postFooter: "TeamBoardPane_postFooter",
  deliveryList: "TeamBoardPane_deliveryList",
  deliveryChip: "TeamBoardPane_deliveryChip",
  deliveryQuiet: "TeamBoardPane_deliveryQuiet",
  composerDock: "TeamBoardPane_composerDock",
  composerBox: "TeamBoardPane_composerBox",
  composerField: "TeamBoardPane_composerField",
  composerInput: "TeamBoardPane_composerInput",
  chipBar: "TeamBoardPane_chipBar",
  chip: "TeamBoardPane_chip",
  wakeHint: "TeamBoardPane_wakeHint",
  composerFooter: "TeamBoardPane_composerFooter",
  checkLabel: "TeamBoardPane_checkLabel",
  checkbox: "TeamBoardPane_checkbox",
  composerSubmitRow: "TeamBoardPane_composerSubmitRow",
  shortcutHint: "TeamBoardPane_shortcutHint"
};

// packages/experimental/client-ui-agent-team/src/client/TeamBoardPane.tsx
var import_jsx_runtime = require("react/jsx-runtime");
var taskStatuses = ["in_progress", "pending", "completed"];
var postKinds = ["brief", "update", "discussion", "decision", "user"];
var messageLimit = 16e3;
var bottomDistance = 64;
var mentionPattern = /(?<![\w@.+-])@([a-z0-9]+(?:-[a-z0-9]+)*)(?![\w@-])/gu;
var isReachable = (member) => member.status === "running" || member.status === "inactive";
var memberActivity = (snapshot, member) => Object.hasOwn(snapshot.activity, member.id) ? snapshot.activity[member.id] : void 0;
var isRunning = (snapshot, member) => isReachable(member) && (member.status === "running" || memberActivity(snapshot, member)?.running === true);
var isRevisionConflict = (error) => error?.code === "team-board/revision-conflict";
var errorMessage = (error) => error instanceof Error ? error.message : String(error);
var handles = (names) => names.map((name) => `@${name}`).join(", ");
function expectedRecipients(text2, members, announceOnly) {
  if (announceOnly || !text2.trim()) return [];
  const reachable = members.filter(isReachable).map((member) => member.name);
  const mentions = new Set(Array.from(text2.matchAll(mentionPattern), (match) => match[1]).filter((name) => name.length <= 64));
  if (!mentions.size) mentions.add("lead");
  return reachable.filter((name) => mentions.has("all") || mentions.has(name));
}
function formatCompactTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const sameYear = date.getFullYear() === (/* @__PURE__ */ new Date()).getFullYear();
  return date.toLocaleString(void 0, sameYear ? { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false } : { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
}
function Time({ value }) {
  const full = new Date(value);
  const title2 = Number.isNaN(full.getTime()) ? value : full.toLocaleString();
  return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("time", { className: TeamBoardPane_default.time, dateTime: value, title: title2, children: formatCompactTime(value) });
}
function authorLabel(name, t) {
  return name === "user" ? t("board.user") : `@${name}`;
}
function authorTone(name) {
  if (name === "user") return "user";
  if (name === "lead") return "lead";
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = hash * 31 + name.charCodeAt(i) >>> 0;
  return ["a", "b", "c", "d"][hash % 4];
}
function authorInitial(name, t) {
  const text2 = name === "user" ? t("board.user") : name;
  return (text2.trim()[0] ?? "?").toUpperCase();
}
function entryBadge(snapshot, unreadCount, t) {
  if (!snapshot?.isTeam) return null;
  if (unreadCount > 0) return { count: unreadCount, label: t("board.unread", { count: unreadCount }), tone: "info" };
  const count = snapshot.members.filter((member) => isRunning(snapshot, member)).length;
  return count ? { count, label: t("board.runningCount", { count }), tone: "success" } : null;
}
function Icon({ size = 14, className, children }) {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
    "svg",
    {
      className,
      width: size,
      height: size,
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      strokeWidth: 1.75,
      strokeLinecap: "round",
      strokeLinejoin: "round",
      "aria-hidden": "true",
      children
    }
  );
}
function IconBoard({ size = 14 }) {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(Icon, { size, children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("rect", { x: "3", y: "3", width: "18", height: "18", rx: "3" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M9 3v18" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M14 8h3" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M14 12h3" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M14 16h2" })
  ] });
}
function IconRefresh({ spinning = false }) {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(Icon, { size: 14, className: spinning ? TeamBoardPane_default.spin : void 0, children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M21 12a9 9 0 1 1-2.64-6.36" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M21 3v6h-6" })
  ] });
}
function IconOverview() {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(Icon, { size: 13, children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("rect", { x: "3", y: "3", width: "7", height: "7", rx: "1.5" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("rect", { x: "14", y: "3", width: "7", height: "7", rx: "1.5" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("rect", { x: "3", y: "14", width: "7", height: "7", rx: "1.5" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("rect", { x: "14", y: "14", width: "7", height: "7", rx: "1.5" })
  ] });
}
function IconDiscussion() {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsx)(Icon, { size: 13, children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M21 15a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" }) });
}
function IconTarget() {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(Icon, { size: 14, className: TeamBoardPane_default.accentIcon, children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("circle", { cx: "12", cy: "12", r: "9" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("circle", { cx: "12", cy: "12", r: "5" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("circle", { cx: "12", cy: "12", r: "1.5", fill: "currentColor", stroke: "none" })
  ] });
}
function IconEdit() {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(Icon, { size: 12, children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M12 20h9" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z" })
  ] });
}
function IconImage() {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(Icon, { size: 14, className: TeamBoardPane_default.sectionIcon, children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("rect", { x: "3", y: "3", width: "18", height: "18", rx: "2.5" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("circle", { cx: "8.5", cy: "8.5", r: "1.5" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "m21 15-5-5L5 21" })
  ] });
}
function IconExpand() {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(Icon, { size: 13, children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M15 3h6v6" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M9 21H3v-6" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "m21 3-7 7" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "m3 21 7-7" })
  ] });
}
function IconClose() {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(Icon, { size: 14, children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M18 6 6 18" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "m6 6 12 12" })
  ] });
}
function IconChevronLeft() {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsx)(Icon, { size: 14, children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "m15 18-6-6 6-6" }) });
}
function IconChevronRight() {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsx)(Icon, { size: 14, children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "m9 18 6-6-6-6" }) });
}
function IconChevronDown() {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsx)(Icon, { size: 12, className: TeamBoardPane_default.selectChevron, children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "m6 9 6 6 6-6" }) });
}
function IconExternal() {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(Icon, { size: 12, children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M7 17 17 7" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M7 7h10v10" })
  ] });
}
function IconAt() {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(Icon, { size: 12, children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("circle", { cx: "12", cy: "12", r: "4" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8" })
  ] });
}
function IconStop() {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(Icon, { size: 12, children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("circle", { cx: "12", cy: "12", r: "9" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("rect", { x: "9", y: "9", width: "6", height: "6", rx: "1", fill: "currentColor", stroke: "none" })
  ] });
}
function IconTool() {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(Icon, { size: 11, children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "m14.7 6.3 1 1-9.4 9.4a2 2 0 0 1-2.8-2.8l9.4-9.4 1 1" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M14.5 3.5a3.5 3.5 0 0 1 6 2.5 3.5 3.5 0 0 1-5 3.1" })
  ] });
}
function IconSend() {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(Icon, { size: 12, children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M12 19V5" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "m5 12 7-7 7 7" })
  ] });
}
function IconFilter() {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(Icon, { size: 13, className: TeamBoardPane_default.sectionIcon, children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M3 6h18" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M7 12h10" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M10 18h4" })
  ] });
}
function IconAlert() {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(Icon, { size: 13, className: TeamBoardPane_default.noticeIcon, children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("circle", { cx: "12", cy: "12", r: "9" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M12 8v4" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M12 16h.01" })
  ] });
}
function TeamBoardTitle({ adapter, sessionId, t }) {
  const { snapshot, unreadCount } = useBoardState(adapter, sessionId);
  const badge = entryBadge(snapshot, unreadCount, t);
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: TeamBoardPane_default.title, children: [
    t("board.title"),
    badge && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: TeamBoardPane_default.tabBadge, "data-tone": badge.tone, title: badge.label, children: badge.count })
  ] });
}
function TeamBoardShortcut({ adapter, sessionId, t, onOpen }) {
  const { snapshot, unreadCount } = useBoardState(adapter, sessionId);
  const title2 = t("board.title");
  const badge = entryBadge(snapshot, unreadCount, t);
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
    "button",
    {
      type: "button",
      className: TeamBoardPane_default.shortcut,
      title: t("board.guideDesc"),
      onClick: onOpen,
      "aria-label": badge ? `${title2} \xB7 ${badge.label}` : title2,
      children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(IconBoard, { size: 14 }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: TeamBoardPane_default.shortcutLabel, children: title2 }),
        badge && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: TeamBoardPane_default.shortcutBadge, "data-tone": badge.tone, "aria-hidden": "true", children: badge.count })
      ]
    }
  );
}
function TeamBoardPane({ adapter, sessionId, visible = true, t, openTeammate }) {
  const { snapshot, status: status2, lastError, unreadCount } = useBoardState(adapter, sessionId);
  const isTeam = Boolean(snapshot?.isTeam);
  const refreshButton = /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
    "button",
    {
      type: "button",
      className: TeamBoardPane_default.iconButton,
      disabled: status2 === "loading",
      "aria-label": t("board.refresh"),
      title: t("board.refresh"),
      onClick: () => {
        void adapter.refresh(sessionId);
      },
      children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(IconRefresh, { spinning: status2 === "loading" })
    }
  );
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: TeamBoardPane_default.root, "aria-label": t("board.title"), hidden: !visible, children: [
    !isTeam && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("header", { className: TeamBoardPane_default.topBar, children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: TeamBoardPane_default.topBarTitle, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(IconBoard, { size: 14 }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h2", { children: t("board.title") })
      ] }),
      refreshButton
    ] }),
    status2 === "loading" && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: TeamBoardPane_default.notice, role: "status", children: t("board.loading") }),
    status2 === "error" && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: TeamBoardPane_default.errorNotice, role: "alert", children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)(IconAlert, {}),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: t("board.error", { message: lastError?.message ?? t("board.unavailable") }) })
    ] }),
    status2 === "unavailable" && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: TeamBoardPane_default.notice, role: "status", children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)(IconAlert, {}),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: t("board.unavailable") })
    ] }),
    snapshot && (snapshot.isTeam ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
      TeamViews,
      {
        ...{ adapter, sessionId, t, openTeammate, visible, snapshot, unreadCount, refreshButton },
        writable: status2 === "ready" && snapshot.writable
      },
      JSON.stringify([sessionId, snapshot.teamId])
    ) : status2 === "ready" && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: TeamBoardPane_default.emptyWrap, children: /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: TeamBoardPane_default.empty, children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: TeamBoardPane_default.emptyIcon, "aria-hidden": "true", children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(IconBoard, { size: 20 }) }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("strong", { children: t("board.nonTeam") }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { children: t("board.nonTeamGuide") })
    ] }) }))
  ] });
}
function TeamViews(props) {
  const { t, snapshot, writable, visible, adapter, sessionId, unreadCount, refreshButton } = props;
  const [discussion, setDiscussion] = (0, import_react2.useState)(false);
  const [message, setMessage] = (0, import_react2.useState)("");
  const [mentionFocus, setMentionFocus] = (0, import_react2.useState)(0);
  const visibleDiscussion = visible && discussion;
  const cache = (0, import_react2.useMemo)(() => createBoardImageCache(adapter, sessionId, snapshot.teamId ?? sessionId), [adapter, sessionId, snapshot.teamId]);
  const [gallery, setGallery] = (0, import_react2.useState)(null);
  const openGallery = (...args) => setGallery(args);
  (0, import_react2.useLayoutEffect)(() => {
    if (!visible) setGallery(null);
    return () => cache.clear();
  }, [cache, visible]);
  const tasks = activeTasks(snapshot);
  const done = tasks.filter((task) => task.status === "completed").length;
  (0, import_react2.useEffect)(() => {
    if (!visibleDiscussion) return;
    const cleanup = adapter.setDiscussionVisible(sessionId);
    void adapter.markRead(sessionId);
    return cleanup;
  }, [adapter, sessionId, visibleDiscussion]);
  function mentionMember(name) {
    if (!writable) return;
    const suffix = `@${name} `;
    setMessage((current) => {
      const separator = current && !/\s$/u.test(current) ? "\n" : "";
      const next = current + separator + suffix;
      return next.length <= messageLimit ? next : current;
    });
    setMentionFocus((count) => count + 1);
    setDiscussion(true);
  }
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("header", { className: TeamBoardPane_default.topBar, children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h2", { className: TeamBoardPane_default.srOnly, children: t("board.title") }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: TeamBoardPane_default.segmented, role: "group", "aria-label": t("board.title"), children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("button", { type: "button", className: TeamBoardPane_default.segment, "aria-pressed": !discussion, onClick: () => setDiscussion(false), children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(IconOverview, {}),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: t("board.overview") }),
          tasks.length > 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: TeamBoardPane_default.segmentCount, "aria-hidden": "true", title: t("board.tasksDone", { done, total: tasks.length }), children: [
            done,
            "/",
            tasks.length
          ] })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("button", { type: "button", className: TeamBoardPane_default.segment, "aria-pressed": discussion, onClick: () => setDiscussion(true), children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(IconDiscussion, {}),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: t("board.discussion") }),
          !discussion && unreadCount > 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: TeamBoardPane_default.segmentUnread, "aria-hidden": "true", title: t("board.unread", { count: unreadCount }), children: unreadCount })
        ] })
      ] }),
      refreshButton
    ] }),
    !snapshot.writable && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: TeamBoardPane_default.notice, role: "status", children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)(IconAlert, {}),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: t("board.readOnly") })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: TeamBoardPane_default.overview, hidden: discussion, children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)(OverviewEditor, { ...props }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)(VisualProgress, { snapshot, t, cache, openGallery, active: Boolean(visible && !discussion) }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)(TeamProgress, { ...{ snapshot, t } }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)(NativeTasks, { ...{ snapshot, t } }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: TeamBoardPane_default.section, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: TeamBoardPane_default.sectionHeader, children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h3", { children: t("roster") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: TeamBoardPane_default.sectionCount, children: snapshot.members.length })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: TeamBoardPane_default.memberGrid, children: snapshot.members.map((member) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)(MemberCard, { ...props, ...{ member, mentionMember } }, member.id)) })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: TeamBoardPane_default.section, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: TeamBoardPane_default.sectionHeader, children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h3", { children: t("board.milestones") }),
          snapshot.overview.milestones.length > 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: TeamBoardPane_default.sectionCount, children: snapshot.overview.milestones.length })
        ] }),
        snapshot.overview.milestones.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: TeamBoardPane_default.emptyInline, children: t("board.noMilestones") }) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("ol", { className: TeamBoardPane_default.timeline, children: [...snapshot.overview.milestones].sort((a, b) => b.seq - a.seq).map((milestone2, idx) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("li", { className: TeamBoardPane_default.timelineItem, children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: TeamBoardPane_default.timelineDot, "data-latest": idx === 0 || void 0, "aria-hidden": "true" }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: TeamBoardPane_default.timelineBody, children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: TeamBoardPane_default.timelineMeta, children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("strong", { className: TeamBoardPane_default.authorName, children: authorLabel(milestone2.author, t) }),
              milestone2.groupId && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: TeamBoardPane_default.badge, "data-tone": "neutral", children: snapshot.overview.groups.find((group) => group.id === milestone2.groupId)?.title || milestone2.groupId }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)(Time, { value: milestone2.time })
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: TeamBoardPane_default.timelineText, children: milestone2.text })
          ] })
        ] }, milestone2.seq)) })
      ] })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)(Discussion, { ...props, shown: discussion, active: Boolean(visibleDiscussion), ...{ message, setMessage, mentionFocus, cache, openGallery } }),
    visible && gallery && /* @__PURE__ */ (0, import_jsx_runtime.jsx)(ImageLightbox, { images: gallery[0], initialIndex: gallery[1], trigger: gallery[2], cache, t, close: () => setGallery(null) })
  ] });
}
function OverviewEditor({ snapshot, adapter, sessionId, t, writable }) {
  const { overview } = snapshot;
  const [draft, setDraft] = (0, import_react2.useState)(null);
  const [saving, setSaving] = (0, import_react2.useState)(false);
  const [conflict, setConflict] = (0, import_react2.useState)(false);
  const [error, setError] = (0, import_react2.useState)(null);
  const saveLock = (0, import_react2.useRef)(false);
  const titleInput = (0, import_react2.useRef)(null);
  const editButton = (0, import_react2.useRef)(null);
  const titleChanged = draft !== null && draft.title !== draft.base.title;
  const goalChanged = draft !== null && draft.goal !== draft.base.goal;
  async function save() {
    if (!draft || saveLock.current || !writable || conflict || !titleChanged && !goalChanged) return;
    saveLock.current = true;
    setSaving(true);
    setError(null);
    try {
      await adapter.updateOverview(sessionId, {
        expectedRevision: draft.base.revision,
        ...titleChanged ? { title: draft.title } : {},
        ...goalChanged ? { goal: draft.goal } : {}
      });
      setDraft(null);
    } catch (cause) {
      if (isRevisionConflict(cause)) setConflict(true);
      else setError(errorMessage(cause));
    } finally {
      saveLock.current = false;
      setSaving(false);
    }
  }
  function rebase() {
    if (!draft || !conflict || !writable || saving || overview.revision === draft.base.revision) return;
    setDraft({ base: overview, title: titleChanged ? draft.title : overview.title, goal: goalChanged ? draft.goal : overview.goal });
    setConflict(false);
  }
  const editing = draft !== null;
  (0, import_react2.useLayoutEffect)(() => {
    if (editing) titleInput.current?.focus();
  }, [editing]);
  const headingId = (0, import_react2.useId)();
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: TeamBoardPane_default.hero, "aria-labelledby": headingId, children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: TeamBoardPane_default.heroHeader, children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: TeamBoardPane_default.heroEyebrow, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(IconTarget, {}),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h3", { id: headingId, children: t("board.goal") })
      ] }),
      !draft && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("button", { type: "button", className: TeamBoardPane_default.ghostButton, ref: editButton, disabled: !writable, onClick: () => {
        setError(null);
        setConflict(false);
        setDraft({ base: overview, title: overview.title, goal: overview.goal });
      }, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(IconEdit, {}),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: t("board.edit") })
      ] })
    ] }),
    (!draft || conflict) && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: conflict ? TeamBoardPane_default.publishedConflict : TeamBoardPane_default.published, children: [
      conflict && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h4", { className: TeamBoardPane_default.publishedHeading, children: t("board.published") }),
      overview.title && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("strong", { className: TeamBoardPane_default.heroTitle, children: overview.title }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: overview.goal ? TeamBoardPane_default.heroGoal : TeamBoardPane_default.emptyInline, children: overview.goal || t("board.noGoal") }),
      overview.updatedAt && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: TeamBoardPane_default.heroMeta, children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(Time, { value: overview.updatedAt }) })
    ] }),
    draft && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("form", { className: TeamBoardPane_default.editForm, onSubmit: (event) => {
      event.preventDefault();
      void save();
    }, children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("label", { className: TeamBoardPane_default.field, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: TeamBoardPane_default.fieldLabel, children: t("board.teamTitle") }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          "input",
          {
            className: TeamBoardPane_default.input,
            ref: titleInput,
            value: draft.title,
            maxLength: 120,
            disabled: !writable || saving,
            onChange: (event) => setDraft({ ...draft, title: event.target.value })
          }
        )
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("label", { className: TeamBoardPane_default.field, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: TeamBoardPane_default.fieldLabel, children: t("board.goal") }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          "textarea",
          {
            className: TeamBoardPane_default.textarea,
            rows: 4,
            value: draft.goal,
            maxLength: 2e3,
            disabled: !writable || saving,
            onChange: (event) => setDraft({ ...draft, goal: event.target.value })
          }
        )
      ] }),
      conflict && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: TeamBoardPane_default.conflictBanner, role: "alert", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(IconAlert, {}),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: t("board.conflict") })
      ] }),
      error && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: TeamBoardPane_default.errorBanner, role: "alert", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(IconAlert, {}),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: t("board.saveError", { message: error }) })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: TeamBoardPane_default.formActions, children: [
        conflict && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: TeamBoardPane_default.accentOutlineButton, onClick: rebase, disabled: !writable || saving || overview.revision === draft.base.revision, children: t("board.useLatestRevision") }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "submit", className: TeamBoardPane_default.primaryButton, disabled: !writable || saving || conflict || !titleChanged && !goalChanged, children: t(saving ? "board.saving" : "board.save") }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: TeamBoardPane_default.ghostButton, disabled: saving, onClick: () => {
          setDraft(null);
          setConflict(false);
          requestAnimationFrame(() => editButton.current?.focus());
        }, children: t("board.cancel") })
      ] })
    ] })
  ] });
}
function imageLabel(image) {
  return image.caption || image.filename;
}
function BoardImage({ image, cache, t, active, lazy = false }) {
  const node = (0, import_react2.useRef)(null);
  const [result, setResult] = (0, import_react2.useState)(null);
  const url = result?.id === image.id ? result.url : void 0;
  (0, import_react2.useEffect)(() => {
    if (!active) {
      setResult(null);
      return;
    }
    let current = true;
    let observer;
    let inView = false;
    const load = () => {
      void cache.load(image.id).then(
        (url2) => {
          if (current && inView) setResult({ id: image.id, url: url2 });
        },
        () => {
          if (current && inView) setResult({ id: image.id });
        }
      );
    };
    if (lazy && typeof IntersectionObserver !== "undefined" && node.current) {
      observer = new IntersectionObserver((entries) => {
        const next = entries.at(-1)?.isIntersecting ?? false;
        if (!current || next === inView) return;
        inView = next;
        if (inView) load();
        else setResult(null);
      });
      observer.observe(node.current);
    } else {
      inView = true;
      load();
    }
    return () => {
      current = false;
      observer?.disconnect();
    };
  }, [active, cache, image.id, lazy]);
  return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { ref: node, className: TeamBoardPane_default.imageSurface, children: active && url ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
    "img",
    {
      src: url,
      alt: imageLabel(image),
      decoding: "async",
      onError: () => setResult({ id: image.id })
    }
  ) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: TeamBoardPane_default.imageStatus, children: t(active && result?.id === image.id ? "board.imageUnavailable" : "board.imageLoading") }) });
}
function VisualProgress({ snapshot, active, cache, openGallery, t }) {
  const heading = (0, import_react2.useId)();
  const [selected, setSelected] = (0, import_react2.useState)(null);
  const images = [...snapshot.overview.snapshots ?? []].sort((a, b) => b.seq - a.seq).map((image2) => ({
    ...image2,
    group: image2.groupId ? snapshot.overview.groups.find((group) => group.id === image2.groupId)?.title || image2.groupId : void 0
  }));
  const index = Math.max(0, images.findIndex((image2) => image2.id === selected));
  const image = images[index];
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: TeamBoardPane_default.section, "aria-labelledby": heading, children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: TeamBoardPane_default.sectionHeader, children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: TeamBoardPane_default.sectionTitle, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(IconImage, {}),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h3", { id: heading, children: t("board.visualProgress") })
      ] }),
      images.length > 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: TeamBoardPane_default.sectionCount, children: images.length })
    ] }),
    !image ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: TeamBoardPane_default.emptyInline, children: t("board.noVisualProgress") }) : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: TeamBoardPane_default.visualCard, children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
        "button",
        {
          type: "button",
          className: TeamBoardPane_default.imageMain,
          "aria-label": t("board.openImage", { label: imageLabel(image) }),
          onClick: (event) => openGallery(images, index, event.currentTarget),
          children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(BoardImage, { ...{ image, cache, t, active } }, image.id),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: TeamBoardPane_default.zoomBadge, "aria-hidden": "true", children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(IconExpand, {}) })
          ]
        }
      ),
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: TeamBoardPane_default.visualFooter, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(ImageDetails, { ...{ image, index, t }, total: images.length }),
        images.length > 1 && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: TeamBoardPane_default.imageStrip, role: "group", "aria-label": t("board.chooseSnapshot"), children: images.map((item) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          "button",
          {
            type: "button",
            className: TeamBoardPane_default.imageThumb,
            "aria-label": t("board.selectImage", { label: imageLabel(item) }),
            "aria-pressed": item.id === image.id,
            onClick: () => setSelected(item.id),
            children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(BoardImage, { image: item, ...{ cache, t, active }, lazy: true })
          },
          item.id
        )) })
      ] })
    ] })
  ] });
}
function ImageDetails({ image, index, total, t }) {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: TeamBoardPane_default.imageDetails, children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: TeamBoardPane_default.imageCaption, children: imageLabel(image) }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: TeamBoardPane_default.imageMetaRow, children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("strong", { className: TeamBoardPane_default.authorName, children: authorLabel(image.author, t) }),
      image.group && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: TeamBoardPane_default.badge, "data-tone": "info", children: image.group }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)(Time, { value: image.time }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: TeamBoardPane_default.imageCounter, "aria-live": "polite", children: t("board.imagePosition", { index: index + 1, total }) })
    ] })
  ] });
}
function ImageLightbox({ images, initialIndex, trigger, cache, t, close }) {
  const [index, setIndex] = (0, import_react2.useState)(initialIndex);
  const dialog = (0, import_react2.useRef)(null);
  const closeButton = (0, import_react2.useRef)(null);
  const heading = (0, import_react2.useId)();
  const image = images[index];
  const move = (step) => setIndex((value) => Math.min(images.length - 1, Math.max(0, value + step)));
  (0, import_react2.useLayoutEffect)(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    closeButton.current?.focus();
    return () => {
      if (element.open) element.close();
      if (trigger.isConnected) trigger.focus();
    };
  }, [trigger]);
  return /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
    "dialog",
    {
      className: TeamBoardPane_default.lightbox,
      "aria-labelledby": heading,
      ref: dialog,
      onCancel: (event) => {
        event.preventDefault();
        close();
      },
      onClick: (event) => {
        if (event.target === event.currentTarget) close();
      },
      onKeyDown: (event) => {
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault();
          move(event.key === "ArrowLeft" ? -1 : 1);
        }
      },
      children: /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: TeamBoardPane_default.lightboxInner, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("header", { className: TeamBoardPane_default.lightboxHeader, children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: TeamBoardPane_default.sectionTitle, children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(IconImage, {}),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h3", { id: heading, children: t("board.imageViewer") })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: TeamBoardPane_default.lightboxClose, ref: closeButton, "aria-label": t("board.closeImage"), title: t("board.closeImage"), onClick: close, children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(IconClose, {}) })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: TeamBoardPane_default.lightboxStage, children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(BoardImage, { ...{ image, cache, t }, active: true }, image.id) }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("footer", { className: TeamBoardPane_default.lightboxFooter, children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(ImageDetails, { ...{ image, index, t }, total: images.length }),
          images.length > 1 && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: TeamBoardPane_default.lightboxNav, children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("button", { type: "button", className: TeamBoardPane_default.outlineButton, disabled: index === 0, onClick: () => move(-1), children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)(IconChevronLeft, {}),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: t("board.previousImage") })
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("button", { type: "button", className: TeamBoardPane_default.outlineButton, disabled: index === images.length - 1, onClick: () => move(1), children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: t("board.nextImage") }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)(IconChevronRight, {})
            ] })
          ] })
        ] })
      ] })
    }
  );
}
function Progress({ label, done, total }) {
  const pct = total > 0 ? Math.round(done / total * 100) : 0;
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: TeamBoardPane_default.progressItem, children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: TeamBoardPane_default.progressHeader, children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: TeamBoardPane_default.progressLabel, children: label }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: TeamBoardPane_default.progressPct, "aria-hidden": "true", children: [
        pct,
        "%"
      ] })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
      "progress",
      {
        className: TeamBoardPane_default.progressBar,
        "data-complete": total > 0 && done >= total || void 0,
        "aria-label": label,
        max: Math.max(1, total),
        value: done
      }
    )
  ] });
}
function groupStatusTone(status2) {
  switch (status2) {
    case "done":
      return "success";
    case "in_progress":
      return "info";
    case "blocked":
      return "warn";
    case "pending":
      return "neutral";
  }
}
function TeamProgress({ snapshot, t }) {
  const { overview: { groups } } = snapshot;
  const tasks = activeTasks(snapshot);
  const doneGroups = groups.filter((group) => group.status === "done").length;
  const doneTasks = tasks.filter((task) => task.status === "completed").length;
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: TeamBoardPane_default.section, children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: TeamBoardPane_default.sectionHeader, children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h3", { children: t("board.progress") }) }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: TeamBoardPane_default.progressCard, children: [
        groups.length > 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsx)(Progress, { label: t("board.groupsDone", { done: doneGroups, total: groups.length }), done: doneGroups, total: groups.length }),
        tasks.length > 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsx)(Progress, { label: t("board.tasksDone", { done: doneTasks, total: tasks.length }), done: doneTasks, total: tasks.length }),
        groups.length === 0 && tasks.length === 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: TeamBoardPane_default.emptyInline, children: [
          t("board.groupsDone", { done: 0, total: 0 }),
          " \xB7 ",
          t("board.tasksDone", { done: 0, total: 0 })
        ] })
      ] })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: TeamBoardPane_default.section, children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: TeamBoardPane_default.sectionHeader, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h3", { children: t("board.groups") }),
        groups.length > 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: TeamBoardPane_default.sectionCount, children: groups.length })
      ] }),
      groups.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: TeamBoardPane_default.emptyInline, children: t("board.noGroups") }) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: TeamBoardPane_default.groupGrid, children: groups.map((group) => {
        const tone = groupStatusTone(group.status);
        return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("article", { className: TeamBoardPane_default.card, children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("header", { className: TeamBoardPane_default.cardHeader, children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h4", { className: TeamBoardPane_default.cardTitle, children: group.title || group.id }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: TeamBoardPane_default.badge, "data-tone": tone, children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: TeamBoardPane_default.dot, "data-tone": tone, "data-pulse": group.status === "in_progress" || void 0, "aria-hidden": "true" }),
              t(`board.groupStatus.${group.status}`)
            ] })
          ] }),
          group.summary && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: TeamBoardPane_default.cardBody, children: group.summary }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: TeamBoardPane_default.cardMeta, children: [
            group.owners.length > 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: TeamBoardPane_default.metaChip, children: [
              t("owner"),
              ": ",
              handles(group.owners)
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(Time, { value: group.updatedAt })
          ] })
        ] }, group.id);
      }) })
    ] })
  ] });
}
function activeTasks(snapshot) {
  return snapshot.tasks.filter((task) => !task.archived && task.status !== "deleted");
}
function taskStatusTone(status2) {
  switch (status2) {
    case "completed":
      return "success";
    case "in_progress":
      return "info";
    default:
      return "neutral";
  }
}
function NativeTasks({ snapshot, t }) {
  const [status2, setStatus] = (0, import_react2.useState)("");
  const tasks = activeTasks(snapshot);
  const matching = tasks.filter((task) => !status2 || status2 === task.status);
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: TeamBoardPane_default.section, children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("header", { className: TeamBoardPane_default.sectionHeader, children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: TeamBoardPane_default.sectionTitle, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h3", { children: t("tasks") }),
        tasks.length > 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: TeamBoardPane_default.sectionCount, children: [
          matching.length,
          "/",
          tasks.length
        ] })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("label", { className: TeamBoardPane_default.selectWrap, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: TeamBoardPane_default.selectLabel, children: t("board.taskFilter") }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: TeamBoardPane_default.selectControl, children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("select", { className: TeamBoardPane_default.select, value: status2, onChange: (event) => setStatus(event.target.value), children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("option", { value: "", children: t("board.all") }),
            taskStatuses.map((value) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)("option", { value, children: t(`status.${value}`) }, value))
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(IconChevronDown, {})
        ] })
      ] })
    ] }),
    matching.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: TeamBoardPane_default.emptyInline, children: t(tasks.length ? "board.noMatchingTasks" : "empty") }) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("ul", { className: TeamBoardPane_default.list, children: matching.map((task) => task.status !== "deleted" && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("li", { className: TeamBoardPane_default.taskCard, children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: TeamBoardPane_default.cardHeader, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: TeamBoardPane_default.taskSubjectRow, children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: TeamBoardPane_default.dot, "data-tone": taskStatusTone(task.status), "data-pulse": task.status === "in_progress" || void 0, "aria-hidden": "true" }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("strong", { className: TeamBoardPane_default.taskSubject, children: task.subject })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: TeamBoardPane_default.badge, "data-tone": taskStatusTone(task.status), children: t(`status.${task.status}`) })
      ] }),
      task.description && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: TeamBoardPane_default.cardBody, children: task.description }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: TeamBoardPane_default.cardMeta, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: TeamBoardPane_default.monoTag, children: task.id }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: TeamBoardPane_default.metaText, children: [
          t("owner"),
          ": ",
          task.ownerName ? `@${task.ownerName}` : t("unowned")
        ] }),
        task.status === "pending" && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: TeamBoardPane_default.badge, "data-tone": task.ready ? "success" : "warn", children: t(task.ready ? "ready" : "blocked") })
      ] }),
      task.blockedBy.length > 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: TeamBoardPane_default.blockedRow, children: [
        t("blockedBy"),
        ": ",
        task.blockedBy.join(", ")
      ] })
    ] }, task.id)) })
  ] });
}
function MemberCard({ member, snapshot, adapter, sessionId, t, openTeammate, writable, mentionMember }) {
  const [interrupting, setInterrupting] = (0, import_react2.useState)(false);
  const [error, setError] = (0, import_react2.useState)(null);
  const interruptLock = (0, import_react2.useRef)(false);
  const activity = memberActivity(snapshot, member);
  const reachable = isReachable(member);
  const running = isRunning(snapshot, member);
  const approval = activity?.waitingApproval === true;
  const status2 = approval ? "board.approval" : running ? "memberStatus.running" : `memberStatus.${member.status}`;
  const statusTone = approval ? "warn" : running ? "success" : member.status === "failed" ? "danger" : member.status === "provisioning" ? "info" : "neutral";
  const leadId = snapshot.leadSessionId;
  const canOpen = Boolean(leadId && reachable);
  async function open() {
    if (!leadId || !canOpen) return;
    setError(null);
    try {
      await openTeammate(leadId, member.id);
    } catch (cause) {
      setError({ key: "board.openError", message: errorMessage(cause) });
    }
  }
  async function interrupt() {
    if (!writable || !running || member.role !== "teammate" || interruptLock.current) return;
    interruptLock.current = true;
    setInterrupting(true);
    setError(null);
    try {
      await adapter.interruptMember(sessionId, member.name);
    } catch (cause) {
      setError({ key: "board.interruptError", message: errorMessage(cause) });
    } finally {
      interruptLock.current = false;
      setInterrupting(false);
    }
  }
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("article", { className: TeamBoardPane_default.memberCard, "data-state": statusTone, "aria-label": `@${member.name}`, children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("header", { className: TeamBoardPane_default.cardHeader, children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: TeamBoardPane_default.memberIdentity, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: TeamBoardPane_default.memberDot, "data-tone": statusTone, "data-pulse": running && !approval || void 0, "aria-hidden": "true" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("h4", { className: TeamBoardPane_default.memberHandle, children: [
          "@",
          member.name
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: TeamBoardPane_default.roleBadge, "data-role": member.role, children: t(`board.role.${member.role}`) })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: TeamBoardPane_default.badge, "data-tone": statusTone, children: t(status2) })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: TeamBoardPane_default.memberModel, children: [
      t("model"),
      ": ",
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: member.model ?? t("board.notSpecified") })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: TeamBoardPane_default.memberDesc, children: [
      t("board.responsibility"),
      ": ",
      member.description || t("board.notSpecified")
    ] }),
    activity?.pendingTool && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: TeamBoardPane_default.pendingTool, children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)(IconTool, {}),
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { children: [
        t("board.pendingTool"),
        ":"
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("code", { children: activity.pendingTool })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: TeamBoardPane_default.memberActivity, children: [
      activity?.lastActivityText ? `${t("board.lastActivity")}: ${activity.lastActivityText}` : t("board.noActivity"),
      activity?.updatedAt && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
        " \xB7 ",
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(Time, { value: activity.updatedAt })
      ] })
    ] }),
    error && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: TeamBoardPane_default.errorBanner, role: "alert", children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)(IconAlert, {}),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: t(error.key, { message: error.message }) })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: TeamBoardPane_default.memberActions, children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("button", { type: "button", className: TeamBoardPane_default.subtleButton, disabled: !canOpen, onClick: () => {
        void open();
      }, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(IconExternal, {}),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: t("open") })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("button", { type: "button", className: TeamBoardPane_default.ghostButton, disabled: !writable || !reachable, onClick: () => mentionMember(member.name), children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(IconAt, {}),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: t("board.mention") })
      ] }),
      member.role === "teammate" && (running || interrupting) && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("button", { type: "button", className: TeamBoardPane_default.dangerButton, disabled: !writable || !running || interrupting, onClick: () => {
        void interrupt();
      }, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(IconStop, {}),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: t(interrupting ? "board.interrupting" : "board.interrupt") })
      ] })
    ] })
  ] });
}
function highlightMentions(text2) {
  return text2.split(/((?<![\w@.+-])@[a-z0-9]+(?:-[a-z0-9]+)*(?![\w@-]))/gu).map((part, index) => index % 2 && part.length <= 65 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("mark", { className: TeamBoardPane_default.mention, children: part }, index) : part);
}
var PostText = (0, import_react2.memo)(function PostText2({ text: text2 }) {
  const blocks = [];
  let cursor = 0;
  let opening;
  for (const fence of text2.matchAll(/^```([^\r\n]*)\r?($|\n)/gmu)) {
    if (!opening) {
      opening = fence;
    } else if (!fence[1].trim()) {
      const start = opening.index ?? 0;
      const end = fence.index ?? text2.length;
      const rawPreceding = text2.slice(cursor, start);
      const preceding = (cursor > 0 ? rawPreceding.replace(/^\r?\n+/, "") : rawPreceding).replace(/\r?\n+$/, "");
      if (preceding) blocks.push(/* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: highlightMentions(preceding) }, cursor));
      const code = text2.slice(start + opening[0].length, end).replace(/^\r?\n/, "").replace(/\r?\n$/, "");
      blocks.push(/* @__PURE__ */ (0, import_jsx_runtime.jsx)("pre", { children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("code", { children: code }) }, "code-" + start));
      cursor = end + fence[0].length;
      opening = void 0;
    }
  }
  if (cursor < text2.length) {
    const rawTail = text2.slice(cursor);
    const tail = cursor > 0 ? rawTail.replace(/^\r?\n+/, "") : rawTail;
    if (tail) blocks.push(/* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: highlightMentions(tail) }, cursor));
  }
  return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: TeamBoardPane_default.postBody, children: blocks });
});
function postKindTone(kind) {
  switch (kind) {
    case "brief":
      return "info";
    case "update":
      return "success";
    case "decision":
      return "done";
    case "user":
      return "user";
    case "discussion":
      return "neutral";
  }
}
function PostCard({ post, t, cache, openGallery, active }) {
  const images = post.images?.map((image) => ({ ...image, author: post.author, time: post.time })) ?? [];
  const targets = /* @__PURE__ */ new Set([...post.mentions, ...post.deliveries.map((delivery) => delivery.target)]);
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("article", { className: TeamBoardPane_default.postCard, "data-kind": post.kind, children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("header", { className: TeamBoardPane_default.postHeader, children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: TeamBoardPane_default.postAuthorRow, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: TeamBoardPane_default.avatar, "data-tone": authorTone(post.author), "aria-hidden": "true", children: authorInitial(post.author, t) }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("strong", { className: TeamBoardPane_default.authorName, children: authorLabel(post.author, t) }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: TeamBoardPane_default.postSeq, children: [
          "#",
          post.seq
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: TeamBoardPane_default.badge, "data-tone": postKindTone(post.kind), children: t(`board.kind.${post.kind}`) })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)(Time, { value: post.time })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)(PostText, { text: post.text }),
    images.length > 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: TeamBoardPane_default.postImageStrip, role: "group", "aria-label": t("board.postImages"), children: images.map((image, index) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
      "button",
      {
        type: "button",
        className: TeamBoardPane_default.imageThumb,
        "aria-label": t("board.openImage", { label: imageLabel(image) }),
        onClick: (event) => openGallery(images, index, event.currentTarget),
        children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(BoardImage, { ...{ image, cache, t, active }, lazy: true })
      },
      image.id
    )) }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("footer", { className: TeamBoardPane_default.postFooter, children: targets.size ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: TeamBoardPane_default.deliveryList, "aria-label": t("board.recipients"), children: [...targets].map((target2) => {
      const delivery = post.deliveries.find((row) => row.target === target2);
      const deliveryStatus = delivery?.status ?? "unconfirmed";
      const tone = deliveryStatus === "failed" ? "warn" : deliveryStatus === "delivered" ? "delivered" : "neutral";
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: TeamBoardPane_default.deliveryChip, "data-tone": tone, title: delivery?.error, children: [
        "@",
        target2,
        " \xB7 ",
        t(`board.delivery.${deliveryStatus}`)
      ] }, target2);
    }) }) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: TeamBoardPane_default.deliveryQuiet, children: t("board.delivery.none") }) })
  ] });
}
function Discussion({ shown, active, snapshot, t, sessionId, adapter, writable, message, setMessage, mentionFocus, cache, openGallery }) {
  const [kind, setKind] = (0, import_react2.useState)("");
  const [author, setAuthor] = (0, import_react2.useState)("");
  const [announceOnly, setAnnounceOnly] = (0, import_react2.useState)(false);
  const [sending, setSending] = (0, import_react2.useState)(false);
  const [error, setError] = (0, import_react2.useState)(null);
  const sendLock = (0, import_react2.useRef)(false);
  const textarea = (0, import_react2.useRef)(null);
  const focusHandled = (0, import_react2.useRef)(0);
  const postsRegion = (0, import_react2.useRef)(null);
  const nearBottom = (0, import_react2.useRef)(true);
  const { posts, members } = snapshot;
  const authors = [.../* @__PURE__ */ new Set([...members.map((member) => member.name), ...posts.map((post) => post.author)])].sort();
  const matching = posts.filter((post) => (!kind || post.kind === kind) && (!author || post.author === author)).sort((a, b) => a.seq - b.seq);
  const recipients = expectedRecipients(message, members, announceOnly);
  const chips = [.../* @__PURE__ */ new Set(["all", "lead", ...members.filter(isReachable).map((member) => member.name)])];
  const canSend = writable && !sending && Boolean(message.trim()) && message.length <= messageLimit;
  const hintId = (0, import_react2.useId)();
  const wakeId = (0, import_react2.useId)();
  (0, import_react2.useLayoutEffect)(() => {
    const element = postsRegion.current;
    if (active && element && nearBottom.current) element.scrollTop = element.scrollHeight;
  }, [active, posts, kind, author]);
  (0, import_react2.useLayoutEffect)(() => {
    if (active && writable && !sending && focusHandled.current !== mentionFocus && textarea.current) {
      focusHandled.current = mentionFocus;
      textarea.current.focus();
      textarea.current.setSelectionRange(textarea.current.value.length, textarea.current.value.length);
    }
  }, [active, mentionFocus, sending, writable]);
  function insertMention(name) {
    const field = textarea.current;
    if (!field || !writable || sending) return;
    const start = field.selectionStart ?? message.length;
    const end = field.selectionEnd ?? start;
    const before = message.slice(0, start);
    const after = message.slice(end);
    const insertion = `${before && !/\s$/u.test(before) ? " " : ""}@${name}${/^\s/u.test(after) ? "" : " "}`;
    if (before.length + insertion.length + after.length > messageLimit) return;
    field.setRangeText(insertion, start, end, "end");
    setMessage(field.value);
    field.focus();
  }
  async function send() {
    if (!canSend || sendLock.current) return;
    sendLock.current = true;
    setSending(true);
    setError(null);
    try {
      await adapter.postUserMessage(sessionId, { message, notify: !announceOnly });
      setMessage((current) => current === message ? "" : current);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      sendLock.current = false;
      setSending(false);
    }
  }
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: TeamBoardPane_default.discussion, hidden: !shown, children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: TeamBoardPane_default.filters, children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)(IconFilter, {}),
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("label", { className: TeamBoardPane_default.selectWrap, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: TeamBoardPane_default.selectLabel, children: t("board.postType") }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: TeamBoardPane_default.selectControl, children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("select", { className: TeamBoardPane_default.select, value: kind, onChange: (event) => setKind(event.target.value), children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("option", { value: "", children: t("board.all") }),
            postKinds.map((value) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)("option", { value, children: t(`board.kind.${value}`) }, value))
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(IconChevronDown, {})
        ] })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("label", { className: TeamBoardPane_default.selectWrap, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: TeamBoardPane_default.selectLabel, children: t("board.author") }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: TeamBoardPane_default.selectControl, children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("select", { className: TeamBoardPane_default.select, value: author, onChange: (event) => setAuthor(event.target.value), children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("option", { value: "", children: t("board.all") }),
            author && !authors.includes(author) && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("option", { value: author, children: authorLabel(author, t) }),
            authors.map((name) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)("option", { value: name, children: authorLabel(name, t) }, name))
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(IconChevronDown, {})
        ] })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: TeamBoardPane_default.filterCount, children: matching.length })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
      "div",
      {
        className: TeamBoardPane_default.posts,
        role: "region",
        "aria-label": t("board.posts"),
        tabIndex: 0,
        ref: postsRegion,
        onScroll: (event) => {
          if (!active) return;
          const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
          nearBottom.current = scrollHeight - clientHeight - scrollTop <= bottomDistance;
        },
        children: matching.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: TeamBoardPane_default.emptyInline, children: t(posts.length ? "board.noMatchingPosts" : "board.noPosts") }) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("ol", { className: TeamBoardPane_default.postList, children: matching.map((post) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)("li", { children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(PostCard, { ...{ post, t, cache, openGallery, active } }) }, post.id)) })
      }
    ),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("form", { className: TeamBoardPane_default.composerDock, onSubmit: (event) => {
      event.preventDefault();
      void send();
    }, children: /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: TeamBoardPane_default.composerBox, children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("label", { className: TeamBoardPane_default.composerField, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: TeamBoardPane_default.srOnly, children: t("board.message") }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          "textarea",
          {
            className: TeamBoardPane_default.composerInput,
            ref: textarea,
            rows: 2,
            maxLength: messageLimit,
            value: message,
            placeholder: t("board.message"),
            disabled: !writable || sending,
            "aria-describedby": `${wakeId} ${hintId}`,
            onChange: (event) => setMessage(event.target.value),
            onKeyDown: (event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.repeat && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void send();
              }
            }
          }
        )
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: TeamBoardPane_default.chipBar, role: "group", "aria-label": t("board.mentions"), children: chips.map((name) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("button", { type: "button", className: TeamBoardPane_default.chip, disabled: !writable || sending, onClick: () => insertMention(name), children: [
        "@",
        name
      ] }, name)) }),
      error && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { role: "alert", className: TeamBoardPane_default.errorBanner, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(IconAlert, {}),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: t("board.sendError", { message: error }) })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { id: wakeId, className: TeamBoardPane_default.wakeHint, children: recipients.length ? t("board.expectedWake", { members: handles(recipients) }) : t("board.noWake") }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: TeamBoardPane_default.composerFooter, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("label", { className: TeamBoardPane_default.checkLabel, children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("input", { className: TeamBoardPane_default.checkbox, type: "checkbox", checked: announceOnly, disabled: !writable || sending, onChange: (event) => setAnnounceOnly(event.target.checked) }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: t("board.announceOnly") })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: TeamBoardPane_default.composerSubmitRow, children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { id: hintId, className: TeamBoardPane_default.shortcutHint, children: t("board.shortcutHint") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("button", { className: TeamBoardPane_default.primaryButton, type: "submit", disabled: !canSend, "aria-keyshortcuts": "Meta+Enter Control+Enter", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(IconSend, {}),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: t(sending ? "board.sending" : "board.send") })
          ] })
        ] })
      ] })
    ] }) })
  ] });
}

// packages/experimental/client-ui-agent-team/src/client/management.js
var R = __toESM(require("react"), 1);
var h = R.createElement;
var zh = {
  title: "\u56E2\u961F\u7BA1\u7406",
  close: "\u5173\u95ED",
  refresh: "\u5237\u65B0\u6210\u5458",
  loading: "\u6B63\u5728\u8BFB\u53D6\u56E2\u961F\u2026",
  save: "\u4FDD\u5B58\u8BBE\u5B9A",
  saving: "\u6B63\u5728\u4FDD\u5B58\u2026",
  label: "\u663E\u793A\u540D\u79F0",
  description: "\u804C\u8D23\u7B80\u4ECB",
  instructions: "\u5DE5\u4F5C\u6307\u4EE4",
  select: "\u9009\u62E9\u56E2\u961F\u6210\u5458",
  empty: "\u5C1A\u65E0\u56E2\u961F\u6210\u5458\u3002\u9700\u8981\u5206\u5DE5\u65F6\u8BA9\u8D1F\u8D23\u4EBA\u6309\u89D2\u8272\u521B\u5EFA\u3002",
  hint: "\u4FEE\u6539\u4FDD\u7559\u6210\u5458\u4E0A\u4E0B\u6587\uFF0C\u4ECE\u4E0B\u4E00\u6B21\u6A21\u578B\u8BF7\u6C42\u751F\u6548\uFF0C\u4E0D\u4F1A\u5524\u9192\u6216\u4E2D\u65AD\u6210\u5458\u3002\u5185\u90E8 target \u4E0D\u53D8\uFF1B\u4E0D\u4FEE\u6539\u6A21\u578B\u548C\u5DE5\u5177\u6743\u9650\u3002\u6E05\u7A7A\u5DE5\u4F5C\u6307\u4EE4\u53EF\u64A4\u9500\u9644\u52A0\u6307\u4EE4\u3002",
  readonly: "\u8BF7\u56DE\u5230\u56E2\u961F\u4E3B\u4F1A\u8BDD\u7F16\u8F91\u6210\u5458\u3002",
  saved: "\u5DF2\u4FDD\u5B58\uFF1B\u4E0B\u4E00\u6B21\u6A21\u578B\u8BF7\u6C42\u751F\u6548\u3002",
  capacity: "\u56E2\u961F\u6210\u5458",
  mode: "\u4EC5\u56E2\u961F\u6A21\u5F0F \xB7 \u666E\u901A\u5B50 Agent / workflow \u5DF2\u7981\u7528",
  failed: "\u8BE5\u6210\u5458\u521B\u5EFA\u5931\u8D25\u6216\u4ECD\u5728\u51C6\u5907\u4E2D\uFF0C\u4E0D\u80FD\u7F16\u8F91\u3002",
  error: "\u8BF7\u6C42\u5931\u8D25",
  dirty: "\u6709\u672A\u4FDD\u5B58\u7684\u4FEE\u6539\uFF0C\u8BF7\u5148\u4FDD\u5B58\u6216\u64A4\u9500\u4FEE\u6539\u3002",
  discard: "\u653E\u5F03\u4FEE\u6539",
  target: "\u5185\u90E8 target",
  revision: "\u8BBE\u5B9A\u7248\u672C",
  safety: "\u89D2\u8272\u6307\u4EE4\u4E0D\u80FD\u8986\u76D6\u7CFB\u7EDF\u89C4\u5219\u6216\u6388\u4E88\u989D\u5916\u6743\u9650\u3002",
  capacityTitle: "\u56E2\u961F\u6210\u5458\u6570\u91CF\u4E0A\u9650",
  capacitySave: "\u4FDD\u5B58\u4E0A\u9650",
  capacityReset: "\u6062\u590D\u5F53\u524D\u503C",
  capacityHint: "\u9650\u5236\u6BCF\u4E2A\u56E2\u961F\u7D2F\u8BA1\u521B\u5EFA\u7684\u6210\u5458\u6570\uFF0C\u4E0D\u542B\u8D1F\u8D23\u4EBA\uFF0C\u521B\u5EFA\u5931\u8D25\u7684\u6210\u5458\u4E5F\u5360\u540D\u989D\u3002\u964D\u4F4E\u4E0A\u9650\u4E0D\u4F1A\u5220\u9664\u5DF2\u6709\u6210\u5458\u6216\u5386\u53F2\uFF1B\u5DF2\u8FBE\u5230\u4E0A\u9650\u7684\u56E2\u961F\u4E0D\u80FD\u7EE7\u7EED\u521B\u5EFA\u6210\u5458\u3002",
  capacityScope: "\u5F71\u54CD\u5F53\u524D\u914D\u7F6E\u4E0B\u7684\u5168\u90E8\u56E2\u961F\u3002\u4FDD\u5B58\u4F1A\u91CD\u8F7D\u56E2\u961F\u670D\u52A1\uFF0C\u4EC5\u5728\u5168\u90E8\u6210\u5458\u7A7A\u95F2\u65F6\u5141\u8BB8\u3002",
  capacitySaved: "\u4EBA\u6570\u4E0A\u9650\u5DF2\u4FDD\u5B58\uFF0C\u65E0\u9700\u65B0\u5EFA\u4F1A\u8BDD\u3002",
  policySummary: "\u4E3B\u4F1A\u8BDD\u5DE5\u4F5C\u6A21\u5F0F\u4E0E\u53EF\u7F16\u8F91\u63D0\u793A\u8BCD",
  policyMode: "\u4E3B\u4F1A\u8BDD\u5DE5\u4F5C\u6A21\u5F0F",
  coordinator: "\u9ED8\u8BA4\u56E2\u961F\u6267\u884C\uFF08\u4E3B\u4F1A\u8BDD\u8D1F\u8D23\u534F\u8C03\uFF09",
  balanced: "\u6309\u9700\u59D4\u6D3E\uFF08\u4E3B\u4F1A\u8BDD\u4E5F\u76F4\u63A5\u6267\u884C\uFF09",
  coordinatorPrompt: "\u9ED8\u8BA4\u534F\u8C03\u6A21\u5F0F \xB7 \u8D1F\u8D23\u4EBA\u63D0\u793A\u8BCD",
  balancedPrompt: "\u6309\u9700\u59D4\u6D3E\u6A21\u5F0F \xB7 \u8D1F\u8D23\u4EBA\u63D0\u793A\u8BCD",
  memberPrompt: "\u56E2\u961F\u6210\u5458\u901A\u7528\u63D0\u793A\u8BCD",
  policyHint: "\u8D1F\u8D23\u4EBA\u548C\u6267\u884C\u6210\u5458\u5206\u522B\u4F7F\u7528\u81EA\u5DF1\u7684\u63D0\u793A\u8BCD\uFF0C\u907F\u514D\u4E92\u76F8\u8F6C\u4EA4\u4EFB\u52A1\u3002\u4FDD\u5B58\u540E\u5728\u4E0B\u4E00\u6B21\u6A21\u578B\u6B65\u9AA4\u751F\u6548\uFF0C\u4E0D\u5524\u9192\u6210\u5458\uFF0C\u4E0D\u6E05\u7A7A\u4F1A\u8BDD\u3002\u4F5C\u7528\u4E8E\u5F53\u524D\u914D\u7F6E\u4E0B\u5168\u90E8\u4F1A\u8BDD\u3002",
  policyGuard: "\u8FD9\u91CC\u4FEE\u6539\u7684\u662F\u884C\u4E3A\u6307\u5BFC\uFF1B\u666E\u901A\u5B50 Agent / workflow \u4ECD\u88AB\u7981\u7528\u3002\u4E00\u7EA7\u6210\u5458\u4EC5\u53EF\u5728\u5B9E\u65F6\u6DF1\u5EA6\u914D\u7F6E\u5141\u8BB8\u65F6\u4F7F\u7528\u53D7\u63A7\u672C\u5730\u4E8C\u7EA7\u59D4\u6D3E\u3002",
  policyReset: "\u5168\u90E8\u6062\u590D\u7EE7\u627F\u9ED8\u8BA4\u503C",
  policyDiscard: "\u653E\u5F03\u672C\u9875\u4FEE\u6539",
  tasksTitle: "\u4EFB\u52A1\u4E0E\u5F52\u6863",
  activeTasks: "\u6D3B\u52A8\u4EFB\u52A1",
  archivedTasks: "\u5DF2\u5F52\u6863",
  archive: "\u5F52\u6863",
  unarchive: "\u6062\u590D",
  taskRefresh: "\u5237\u65B0\u4EFB\u52A1",
  taskSelect: "\u9009\u62E9\u4EFB\u52A1",
  taskEmpty: "\u6B64\u5217\u8868\u6682\u65E0\u4EFB\u52A1\u3002",
  taskHint: "\u5B8C\u6210\u4F46\u672A\u5F52\u6863\u7684\u4EFB\u52A1\u4ECD\u5360\u989D\u5EA6\uFF1B\u4EC5\u660E\u786E\u5F52\u6863\u624D\u91CA\u653E\u3002\u6062\u590D\u4FDD\u7559 ID\u3001\u8D1F\u8D23\u4EBA\u548C\u4F9D\u8D56\uFF0C\u4F46\u9700\u8981\u53EF\u7528\u989D\u5EA6\u3002",
  archiveUnsupported: "\u6B64 Host \u4E0D\u652F\u6301\u4EFB\u52A1\u5F52\u6863 v1\uFF1A\u4EC5\u53EF\u67E5\u770B\uFF0C\u4E0D\u4F1A\u6267\u884C\u5199\u5165\u3002",
  taskConfirm: "\u786E\u8BA4\u5904\u7406\u4EE5\u4E0B\u4EFB\u52A1\uFF1F\u9010\u9879\u68C0\u67E5\u7248\u672C\uFF1B\u6279\u91CF\u53EF\u80FD\u90E8\u5206\u6210\u529F\uFF0C\u4E0D\u4F1A\u81EA\u52A8\u91CD\u8BD5\u3002",
  cancel: "\u53D6\u6D88",
  confirm: "\u786E\u8BA4",
  partial: "\u90E8\u5206\u6216\u5168\u90E8\u64CD\u4F5C\u672A\u786E\u8BA4\uFF1B\u8BF7\u9010\u9879\u67E5\u770B\u7ED3\u679C\u5E76\u5237\u65B0\uFF0C\u52FF\u76F2\u76EE\u91CD\u8BD5\u3002",
  previous: "\u4E0A\u4E00\u9875",
  next: "\u4E0B\u4E00\u9875",
  rejected: "\u5DF2\u62D2\u7EDD",
  applied: "\u5DF2\u5E94\u7528",
  unconfirmed: "\u672A\u786E\u8BA4",
  "not-attempted": "\u672A\u5C1D\u8BD5",
  revisionLabel: "\u7248\u672C",
  modelsTitle: "\u6210\u5458\u6A21\u578B",
  modelsRefresh: "\u67E5\u8BE2\u6388\u6743\u6A21\u578B",
  modelsHint: "\u53EA\u5217\u51FA Host \u6743\u5A01\u6388\u6743\u8DEF\u7EBF\u3002\u4FDD\u5B58\u9700\u518D\u6B21\u6388\u6743\uFF0C\u4E0D\u4F1A\u81EA\u52A8\u5524\u9192\u6210\u5458\u6216\u6539\u53D8\u5168\u5C40\u9ED8\u8BA4\u503C\u3002",
  modelsUnsupported: "\u6388\u6743\u80FD\u529B\u4E0D\u53EF\u7528\u6216\u672A\u5141\u8BB8\u663E\u5F0F\u9009\u62E9\uFF1B\u6B64\u5904\u4EC5\u67E5\u770B\u3002",
  coldModel: "\u6210\u5458\u672A\u5728\u7EBF\uFF1A\u6B64\u5904\u4E0D\u5524\u9192\u3001\u4E0D\u5199\u5165\uFF0C\u8BF7\u5728\u660E\u786E\u6388\u6743\u5524\u9192\u540E\u53E6\u884C\u64CD\u4F5C\u3002",
  modelSelect: "\u6388\u6743\u6A21\u578B",
  modelSave: "\u5E94\u7528\u6240\u9009\u6A21\u578B",
  modelConfirm: "\u786E\u8BA4\u5728\u6B64\u6210\u5458\u4E0B\u4E00\u6B21\u672A\u51C6\u5907\u7684\u6A21\u578B\u6B65\u9AA4\u5E94\u7528\u6240\u9009\u8DEF\u7EBF\uFF1F",
  modelSaved: "\u9009\u62E9\u5DF2\u5E94\u7528\u5E76\u6301\u4E45\u5316\u3002",
  modelUnconfirmed: "\u7ED3\u679C\u672A\u5B8C\u5168\u786E\u8BA4\uFF1B\u9009\u62E9\u53EF\u80FD\u5DF2\u5E94\u7528\uFF0C\u8BF7\u5237\u65B0\u72B6\u6001\uFF0C\u4E0D\u8981\u76F4\u63A5\u91CD\u8BD5\u3002",
  policyUnavailable: "\u914D\u7F6E\u5C1A\u672A\u52A0\u8F7D\u6216\u63D2\u4EF6\u672A\u542F\u7528\u3002",
  policyConflict: "\u914D\u7F6E\u5DF2\u5728\u5176\u4ED6\u9875\u9762\u66F4\u6539\uFF1B\u8BF7\u653E\u5F03\u672C\u9875\u4FEE\u6539\u540E\u91CD\u65B0\u7F16\u8F91\u3002",
  policyFailed: "\u4FDD\u5B58\u672A\u88AB\u63A5\u53D7\uFF0C\u4FEE\u6539\u5DF2\u4FDD\u7559\u3002",
  policySaved: "\u6A21\u5F0F\u4E0E\u63D0\u793A\u8BCD\u5DF2\u4FDD\u5B58\u3002"
};
var en = {
  title: "Team management",
  close: "Close",
  refresh: "Refresh members",
  loading: "Reading team\u2026",
  save: "Save settings",
  saving: "Saving\u2026",
  label: "Display name",
  description: "Responsibility",
  instructions: "Work instructions",
  select: "Select a teammate",
  empty: "No teammates yet. Ask the Lead to create a role when needed.",
  hint: "Edits preserve context and apply on the next model request, without waking or interrupting a member. Internal targets, models and tool permissions stay unchanged. Clear instructions to remove the extra guidance.",
  readonly: "Open the Team Lead conversation to edit members.",
  saved: "Saved; applies on the next model request.",
  capacity: "Team members",
  mode: "Team-only mode \xB7 ordinary subagents / workflow disabled",
  failed: "Failed or provisioning members cannot be edited.",
  error: "Request failed",
  dirty: "Unsaved edits: save or discard before changing members.",
  discard: "Discard edits",
  target: "Internal target",
  revision: "Settings revision",
  safety: "Role instructions cannot override system policy or grant permissions.",
  capacityTitle: "Team member limit",
  capacitySave: "Save limit",
  capacityReset: "Reset to current value",
  capacityHint: "Limits cumulative teammate creation per Team, excluding the Lead and including failed creations. Lowering the limit deletes no members or history; Teams at the limit cannot create more members.",
  capacityScope: "Applies to every Team in this profile. Saving reloads the Team service and is allowed only when all teammates are idle.",
  capacitySaved: "Member limit saved; keep using this conversation.",
  policySummary: "Conversation mode and editable prompts",
  policyMode: "Main conversation mode",
  coordinator: "Team executes by default; main conversation coordinates",
  balanced: "Delegate as needed; main conversation may execute",
  coordinatorPrompt: "Coordinator mode \xB7 Lead prompt",
  balancedPrompt: "On-demand mode \xB7 Lead prompt",
  memberPrompt: "Shared teammate prompt",
  policyHint: "Leads and executors receive different prompts to avoid delegation loops. Saving applies on the next model step, without waking members or clearing conversations. Applies to every conversation in this profile.",
  policyGuard: "These fields guide behavior; ordinary subagent / workflow tools remain blocked. Level-1 members may use controlled local level-2 delegation only when the live depth policy allows it.",
  policyReset: "Restore all inherited defaults",
  policyDiscard: "Discard page edits",
  tasksTitle: "Tasks and archive",
  activeTasks: "Active tasks",
  archivedTasks: "Archived",
  archive: "Archive",
  unarchive: "Restore",
  taskRefresh: "Refresh tasks",
  taskSelect: "Select task",
  taskEmpty: "No tasks in this list.",
  taskHint: "Completed tasks still consume capacity until explicitly archived. Restore preserves IDs, owners and dependencies but requires capacity.",
  archiveUnsupported: "This Host lacks task archive v1. Read-only; no writes will be attempted.",
  taskConfirm: "Confirm these tasks? Each revision is checked separately. Batches may partially succeed; no automatic retries.",
  cancel: "Cancel",
  confirm: "Confirm",
  partial: "Some outcomes are unconfirmed. Inspect each result and refresh; do not blindly retry.",
  previous: "Previous page",
  next: "Next page",
  rejected: "Rejected",
  applied: "Applied",
  unconfirmed: "Unconfirmed",
  "not-attempted": "Not attempted",
  revisionLabel: "Revision",
  modelsTitle: "Member model",
  modelsRefresh: "Read authorized models",
  modelsHint: "Only Host-authorized routes are listed. Saving rechecks authorization, never wakes members or changes global defaults.",
  modelsUnsupported: "Authority is unavailable or explicit selection is disallowed. Read-only here.",
  coldModel: "Member is cold: this panel never wakes or writes to it. A wake requires a separate explicit request.",
  modelSelect: "Authorized model",
  modelSave: "Apply selected model",
  modelConfirm: "Apply this route on the member\u2019s next unprepared model step?",
  modelSaved: "Selection applied and durably saved.",
  modelUnconfirmed: "Outcome is not fully confirmed; selection may have applied. Refresh status before any retry.",
  policyUnavailable: "Configuration has not loaded or the plugin is disabled.",
  policyConflict: "Settings changed elsewhere. Discard these edits and edit again.",
  policyFailed: "Save was not accepted; your edits were kept.",
  policySaved: "Mode and prompts saved."
};
var css = `
/* Geometry follows DSH Modal, Button and Input; colors stay theme-owned.
   No runtime dependency on private UI components or hashed native classes. */
.local-team-admin-dialog{box-sizing:border-box;width:min(640px,calc(100vw - 48px));max-height:calc(100dvh - 48px);margin:auto;padding:0 0 24px;border:0;border-radius:28px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-family:inherit;font-size:14px;line-height:22px;overflow:auto;box-shadow:0 0 0 .5px var(--dsw-alias-border-l1),0 3px 8px color-mix(in srgb,var(--dsw-alias-label-primary) 4%,transparent),0 0 20px color-mix(in srgb,var(--dsw-alias-label-primary) 5%,transparent)}
.local-team-admin-dialog::backdrop{background:var(--dsw-alias-bg-mask-1,color-mix(in srgb,var(--dsw-alias-label-primary) 24%,transparent));backdrop-filter:blur(4px)}
.local-team-admin-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.local-team-admin-dialog>.local-team-admin-head{padding:22px 14px 12px 24px}
.local-team-admin-dialog h2{margin:0;font-size:16px;line-height:24px;font-weight:500}
.local-team-admin-body{padding:0 24px;min-width:0}
.local-team-admin-dialog p{margin:0 0 12px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.local-team-admin-dialog .local-team-admin-mode{display:inline-flex;align-items:center;gap:6px;margin-bottom:12px;padding:3px 8px;border-radius:8px;background:var(--dsw-alias-bg-layer-1)}
.local-team-admin-dialog label{display:grid;gap:6px;margin-top:16px;font-size:14px;line-height:22px;color:var(--dsw-alias-label-primary)}
.local-team-admin-dialog input:not([type=checkbox]),.local-team-admin-dialog textarea,.local-team-admin-dialog select{box-sizing:border-box;width:100%;min-width:0;height:32px;padding:0 8px;border:.5px solid var(--dsw-alias-border-l4,var(--dsw-alias-border-l2));border-radius:12px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;outline:none}
.local-team-admin-dialog textarea{height:144px;min-height:96px;padding:8px;resize:vertical;line-height:22px}
.local-team-admin-dialog select{padding-right:8px}
.local-team-admin-dialog input:not([type=checkbox]):focus,.local-team-admin-dialog textarea:focus,.local-team-admin-dialog select:focus{border-color:var(--dsw-alias-brand-primary)}
.local-team-admin-dialog input:disabled,.local-team-admin-dialog textarea:disabled,.local-team-admin-dialog select:disabled{opacity:.5;cursor:default}
.local-team-admin-dialog button,.local-team-admin-trigger{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;gap:4px;height:36px;padding:0 14px;border:0;border-radius:12px;background:transparent;color:var(--dsw-alias-label-primary);font-family:inherit;font-size:14px;line-height:22px;cursor:pointer;white-space:nowrap}
.local-team-admin-dialog button:disabled,.local-team-admin-trigger:disabled{opacity:.4;cursor:not-allowed}
.local-team-admin-dialog button:focus-visible,.local-team-admin-trigger:focus-visible,.local-team-admin-dialog summary:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.local-team-admin-dialog .local-team-admin-close{flex:none;width:28px;height:28px;padding:0;border-radius:8px;color:var(--dsw-alias-label-secondary)}
.local-team-admin-dialog .local-team-admin-compact{height:28px;padding:0 10px;border-radius:8px;font-size:12px;line-height:18px}
.local-team-admin-trigger{height:28px;padding:3px 2px;border-radius:8px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.local-team-admin-dialog .local-team-admin-primary{background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-brand-primary));color:var(--dsw-alias-label-primary-foreground,var(--dsw-alias-bg-base))}
.local-team-admin-footer{display:flex;align-items:center;justify-content:flex-end;gap:8px;margin-top:20px;padding-top:16px;border-top:.5px solid var(--dsw-alias-border-l1)}
.local-team-admin-dialog .local-team-admin-meta{margin-top:8px;font-size:12px;line-height:18px}
.local-team-admin-dialog .local-team-admin-capacity{margin:16px 0;padding:12px 0;border-top:.5px solid var(--dsw-alias-border-l1);border-bottom:.5px solid var(--dsw-alias-border-l1)}
.local-team-admin-dialog summary{cursor:pointer;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.local-team-admin-dialog .local-team-admin-capacity[open] summary{margin-bottom:10px}
.local-team-admin-dialog .local-team-admin-check{display:flex;align-items:center;gap:6px;margin:10px 0;font-size:12px;line-height:20px;cursor:pointer}
.local-team-admin-dialog .local-team-admin-check input{flex:none;width:16px;height:16px;margin:0;padding:0;accent-color:var(--dsw-alias-brand-primary);cursor:inherit}
.local-team-admin-check input:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.local-team-admin-dialog .local-team-admin-error,.local-team-admin-dialog .local-team-admin-saved{margin-top:12px;padding:8px 10px;border-radius:8px;background:var(--dsw-alias-bg-layer-1)}
.local-team-admin-dialog .local-team-admin-error{color:var(--dsw-alias-state-error-primary)}
.local-team-admin-dialog .local-team-admin-saved{color:var(--dsw-alias-state-success-primary)}
@media(hover:hover){.local-team-admin-dialog button:hover:not(:disabled),.local-team-admin-trigger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-1))}.local-team-admin-dialog .local-team-admin-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover,var(--dsw-alias-brand-primary))}}
@media(max-width:480px){.local-team-admin-dialog{width:calc(100vw - 32px);max-height:calc(100dvh - 32px);border-radius:20px}.local-team-admin-body{padding:0 20px}.local-team-admin-dialog>.local-team-admin-head{padding-left:20px}.local-team-admin-footer{flex-wrap:wrap}}
`;
function TaskManagement({ execute, t }) {
  const [data, setData] = R.useState(null), [archived, setArchived] = R.useState(false), [selected, setSelected] = R.useState([]);
  const [pending, setPending] = R.useState(null), [results, setResults] = R.useState(null), [busy, setBusy] = R.useState(false), [error, setError] = R.useState("");
  const request = R.useRef(null);
  R.useEffect(() => () => request.current?.abort(), []);
  const run = async (args, after) => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError("");
    try {
      const value = await execute(args, controller.signal);
      if (!controller.signal.aborted) after(value);
    } catch (e) {
      if (!controller.signal.aborted) setError(e.message);
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  };
  const load = (offset = 0, showArchived = archived) => run({ action: "list", archived: showArchived, offset, limit: 25 }, (value) => {
    setData(value);
    setArchived(showArchived);
    setSelected([]);
    setPending(null);
  });
  const rows = (data?.tasks ?? []).filter((task) => !!task.archived === archived);
  const prepare = (items) => {
    setPending({ action: archived ? "unarchive" : "archive", items: items.map((task) => ({ taskId: task.id, expectedRevision: task.revision })) });
    setResults(null);
  };
  return h(
    "details",
    { className: "local-team-admin-capacity" },
    h("summary", null, t("tasksTitle")),
    h("p", null, t("taskHint")),
    h("button", { type: "button", disabled: busy || !!pending, onClick: () => load() }, t("taskRefresh")),
    data && !data.archiveSupported && h("p", null, t("archiveUnsupported")),
    h("div", null, ...[false, true].map((value) => h("button", { key: String(value), type: "button", disabled: busy || !!pending, "aria-pressed": archived === value, onClick: () => load(0, value) }, t(value ? "archivedTasks" : "activeTasks")))),
    data && h(
      "div",
      null,
      h("button", { type: "button", disabled: busy || !!pending || !data.offset, onClick: () => load(Math.max(0, data.offset - 25)) }, t("previous")),
      h("span", null, `${rows.length ? data.offset + 1 : data.offset}\u2013${data.offset + rows.length}`),
      h("button", { type: "button", disabled: busy || !!pending || data.nextOffset === null, onClick: () => load(data.nextOffset) }, t("next"))
    ),
    data && !rows.length && h("p", null, t("taskEmpty")),
    h("ul", { style: { paddingLeft: 20 } }, rows.map((task) => h(
      "li",
      { key: task.id },
      h("label", { className: "local-team-admin-check" }, h("input", { type: "checkbox", checked: selected.includes(task.id), disabled: busy || !!pending || !data.canEdit || task.status !== "completed", onChange: (e) => setSelected((old) => e.target.checked ? [...old, task.id] : old.filter((id2) => id2 !== task.id)), "aria-label": `${t("taskSelect")} ${task.id}` }), `${task.subject ?? task.id} \xB7 ${task.status} \xB7 ${t("revisionLabel")} ${task.revision}`),
      h("button", { type: "button", disabled: busy || !!pending || !data.canEdit || task.status !== "completed", onClick: () => prepare([task]) }, t(archived ? "unarchive" : "archive"))
    ))),
    h("button", { type: "button", disabled: busy || !!pending || !data?.canEdit || !selected.length, onClick: () => prepare(rows.filter((task) => selected.includes(task.id))) }, `${t(archived ? "unarchive" : "archive")} (${selected.length})`),
    pending && h(
      "div",
      { role: "group", "aria-label": t("taskConfirm") },
      h("p", null, t("taskConfirm")),
      h("p", null, pending.items.map((item) => `${item.taskId}@${item.expectedRevision}`).join(", ")),
      h("button", { type: "button", disabled: busy, onClick: () => setPending(null) }, t("cancel")),
      h("button", { type: "button", disabled: busy, onClick: () => run(pending, (value) => {
        setResults(value);
        setPending(null);
        setSelected([]);
        setData(null);
      }) }, t(busy ? "saving" : "confirm"))
    ),
    error && h("p", { role: "alert" }, error),
    results && h("div", { role: "status" }, !results.allApplied && h("p", null, t("partial")), h("ul", null, results.results.map((result) => h("li", { key: result.taskId }, `${result.taskId}: ${t(result.outcome)}${result.error ? ` \u2014 ${result.error}` : ""}`))))
  );
}
function MemberModel({ target: target2, execute, t, canEdit }) {
  const [data, setData] = R.useState(null), [route, setRoute] = R.useState(""), [confirm, setConfirm] = R.useState(false);
  const [busy, setBusy] = R.useState(false), [error, setError] = R.useState(""), [notice, setNotice] = R.useState("");
  const request = R.useRef(null);
  R.useEffect(() => {
    setData(null);
    setRoute("");
    setConfirm(false);
    setError("");
    setNotice("");
    return () => request.current?.abort();
  }, [target2]);
  const run = async (work, after) => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const value = await work(controller.signal);
      if (!controller.signal.aborted) after(value);
    } catch (e) {
      if (!controller.signal.aborted) setError(e.message);
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  };
  const load = () => run((signal) => Promise.all([execute({ action: "routes", target: target2 }, signal), execute({ action: "status", target: target2 }, signal)]), ([authority, status2]) => {
    setData({ authority, status: status2 });
    setRoute("");
    setConfirm(false);
  });
  const options = data?.authority?.routes ?? [];
  const writable = canEdit && data?.status.live && data?.authority.explicitSelection && !data?.authority.failClosed;
  return h(
    "details",
    { className: "local-team-admin-capacity" },
    h("summary", null, t("modelsTitle")),
    h("p", null, t("modelsHint")),
    h("button", { type: "button", disabled: busy, onClick: load }, t("modelsRefresh")),
    data && !data.status.live && h("p", null, t("coldModel")),
    data && !writable && h("p", null, `${t("modelsUnsupported")} ${data.authority.reason ?? ""}`),
    data && h("p", null, `${data.status.selection?.provider ?? "\u2014"} / ${data.status.selection?.model ?? "\u2014"}`),
    h("label", null, t("modelSelect"), h("select", { value: route, disabled: busy || !writable || confirm, onChange: (e) => setRoute(e.target.value) }, h("option", { value: "" }, "\u2014"), options.map((item, index) => h("option", { key: `${item.provider}/${item.model}`, value: String(index) }, `${item.provider} / ${item.model}`)))),
    h("button", { type: "button", disabled: busy || !writable || route === "" || confirm, onClick: () => setConfirm(true) }, t("modelSave")),
    confirm && h(
      "div",
      { role: "group", "aria-label": t("modelConfirm") },
      h("p", null, t("modelConfirm")),
      h("button", { type: "button", disabled: busy, onClick: () => setConfirm(false) }, t("cancel")),
      h("button", { type: "button", disabled: busy || !writable, onClick: () => run(async (signal) => {
        try {
          return await execute({ action: "set", target: target2, expectedSelection: data.status.selection, ...options[Number(route)], wake: false }, signal);
        } finally {
          if (!signal.aborted) {
            setData(null);
            setConfirm(false);
          }
        }
      }, (value) => {
        setNotice(t(value.applied === true && value.saved === true && !value.error ? "modelSaved" : "modelUnconfirmed"));
        setData(null);
        setConfirm(false);
      }) }, t(busy ? "saving" : "confirm"))
    ),
    error && h("p", { role: "alert" }, error),
    notice && h("p", { role: "status" }, notice)
  );
}
function TeamSettings({ sessionId, execute, executeCapacity, executeTasks, executeModel, t, useAccess, onOpenChange }) {
  const allowed = useAccess("commands/execute");
  const [open, setOpen] = R.useState(false);
  R.useEffect(() => {
    onOpenChange?.(open);
    return () => onOpenChange?.(false);
  }, [open, onOpenChange]);
  const [data, setData] = R.useState(null);
  const [target2, setTarget] = R.useState("");
  const [draft, setDraft] = R.useState(null);
  const [dirty, setDirty] = R.useState(false);
  const [busy, setBusy] = R.useState(false);
  const [notice, setNotice] = R.useState("");
  const [error, setError] = R.useState("");
  const [capacityDraft, setCapacityDraft] = R.useState("");
  const capacityDirty = data !== null && capacityDraft !== String(data.limit);
  const capacityValid = /^\d+$/.test(capacityDraft) && Number.isSafeInteger(Number(capacityDraft)) && Number(capacityDraft) >= 1;
  const dialog = R.useRef(null);
  const trigger = R.useRef(null);
  const request = R.useRef(null);
  const titleId = R.useId();
  const row = data?.members.find((x) => x.target === target2);
  const select = (member) => {
    setTarget(member?.target ?? "");
    setDraft(member ? { displayName: member.displayName, description: member.description, instructions: member.instructions } : null);
    setDirty(false);
  };
  const run = async (args, after, executor = execute) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const value = await executor(args, controller.signal);
      if (controller.signal.aborted) return;
      after(value);
    } catch (e) {
      if (!controller.signal.aborted) setError(e.message || t("error"));
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  };
  const load = () => {
    if (dirty || capacityDirty) {
      setError(t("dirty"));
      return;
    }
    run({ action: "list" }, (value) => {
      setData(value);
      setCapacityDraft(String(value.limit));
      select(value.members.find((x) => x.target === target2) ?? value.members[0]);
    });
  };
  R.useEffect(() => {
    setOpen(false);
    setData(null);
    setDraft(null);
    setTarget("");
    setDirty(false);
    setCapacityDraft("");
    setError("");
    setNotice("");
  }, [sessionId]);
  R.useEffect(() => {
    if (!open) return;
    dialog.current?.showModal();
    load();
    return () => {
      request.current?.abort();
      dialog.current?.close();
    };
  }, [open, sessionId]);
  const close = () => {
    if (busy) return;
    if (dirty || capacityDirty) {
      setError(t("dirty"));
      return;
    }
    setOpen(false);
    queueMicrotask(() => trigger.current?.focus());
  };
  const change = (name, value) => {
    setDraft((old) => ({ ...old, [name]: value }));
    setDirty(true);
    setNotice("");
  };
  const save = () => run({ action: "update", target: target2, expectedRevision: row.revision, ...draft }, (value) => {
    const member = value.member;
    setData((old) => ({ ...old, members: old.members.map((x) => x.target === member.target ? member : x) }));
    select(member);
    setNotice(t("saved"));
  });
  return h(
    R.Fragment,
    null,
    h("style", null, css),
    h("button", { ref: trigger, type: "button", className: "local-team-admin-trigger", disabled: !allowed, onClick: () => setOpen(true), "aria-haspopup": "dialog" }, t("title")),
    open && h(
      "dialog",
      { ref: dialog, className: "local-team-admin-dialog", "aria-labelledby": titleId, onCancel: (e) => {
        e.preventDefault();
        close();
      }, onClick: (e) => {
        if (e.target === dialog.current) {
          const r = dialog.current.getBoundingClientRect();
          if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) close();
        }
      } },
      h("div", { className: "local-team-admin-head" }, h("h2", { id: titleId }, t("title")), h("button", { type: "button", className: "local-team-admin-close", "aria-label": t("close"), title: t("close"), disabled: busy, onClick: close }, h("svg", { width: 16, height: 16, viewBox: "0 0 20 20", fill: "none", "aria-hidden": true }, h("path", { d: "M5 5l10 10M15 5L5 15", stroke: "currentColor", strokeWidth: 1.5, strokeLinecap: "round" })))),
      h(
        "div",
        { className: "local-team-admin-body" },
        h("p", { className: "local-team-admin-mode" }, t("mode")),
        h("p", null, t("hint")),
        h("div", { className: "local-team-admin-head" }, h("span", null, data ? `${t("capacity")} ${data.members.length} / ${data.limit ?? "\u2014"}` : t("loading")), h("button", { type: "button", className: "local-team-admin-compact", disabled: busy || dirty || capacityDirty, onClick: load }, t("refresh"))),
        data && !data.canEdit && h("p", null, t("readonly")),
        data?.canEdit && h(
          "details",
          { className: "local-team-admin-capacity" },
          h("summary", null, t("capacityTitle")),
          h(
            "form",
            { onSubmit: (e) => {
              e.preventDefault();
              if (busy || dirty || !capacityDirty || !capacityValid) return;
              run({ action: "set", limit: Number(capacityDraft), expectedLimit: data.limit }, (value) => {
                setData((old) => ({ ...old, limit: value.limit }));
                setCapacityDraft(String(value.limit));
                setNotice(t("capacitySaved"));
              }, executeCapacity);
            } },
            h("label", null, t("capacityTitle"), h("input", { type: "number", min: 1, max: Number.MAX_SAFE_INTEGER, step: 1, inputMode: "numeric", required: true, value: capacityDraft, disabled: busy, onChange: (e) => {
              setCapacityDraft(e.target.value);
              setNotice("");
            } })),
            h("p", null, t("capacityHint")),
            h("p", null, t("capacityScope")),
            h(
              "div",
              { className: "local-team-admin-footer" },
              h("button", { type: "button", disabled: busy || !capacityDirty, onClick: () => {
                setCapacityDraft(String(data.limit));
                setError("");
              } }, t("capacityReset")),
              h("button", { type: "submit", className: "local-team-admin-primary", disabled: busy || dirty || !capacityDirty || !capacityValid }, t(busy ? "saving" : "capacitySave"))
            )
          )
        ),
        error && h("p", { role: "alert", className: "local-team-admin-error" }, error),
        notice && h("p", { role: "status", className: "local-team-admin-saved" }, notice),
        executeTasks && h(TaskManagement, { execute: executeTasks, t }),
        target2 && executeModel && h(MemberModel, { key: target2, target: target2, execute: executeModel, canEdit: !!data?.canEdit, t }),
        data?.members.length === 0 && h("p", null, t("empty")),
        !!data?.members.length && h("label", null, t("select"), h("select", { value: target2, disabled: busy || dirty, onChange: (e) => {
          select(data.members.find((x) => x.target === e.target.value));
          setNotice("");
          setError("");
        } }, data.members.map((x) => h("option", { value: x.target, key: x.target }, `${x.displayName} \xB7 ${x.target} \xB7 ${x.status}`)))),
        row && draft && h(
          "form",
          { onSubmit: (e) => {
            e.preventDefault();
            save();
          } },
          h("p", { className: "local-team-admin-meta" }, `${t("target")}: ${target2} \xB7 ${t("revision")}: ${row.revision}${row.model ? ` \xB7 ${row.model}` : ""}`),
          (row.status === "failed" || row.status === "provisioning") && h("p", null, t("failed")),
          h(
            "fieldset",
            { disabled: busy || !data.canEdit || row.status === "failed" || row.status === "provisioning", style: { border: 0, padding: 0, margin: 0 } },
            h("label", null, t("label"), h("input", { value: draft.displayName, maxLength: 64, required: true, onChange: (e) => change("displayName", e.target.value) })),
            h("label", null, t("description"), h("input", { value: draft.description, maxLength: 200, onChange: (e) => change("description", e.target.value) })),
            h("label", null, t("instructions"), h("textarea", { value: draft.instructions, maxLength: 4e3, onChange: (e) => change("instructions", e.target.value) })),
            h("p", null, t("safety")),
            h("div", { className: "local-team-admin-footer" }, h("button", { type: "button", disabled: !dirty, onClick: () => {
              select(row);
              setError("");
            } }, t("discard")), h("button", { type: "submit", className: "local-team-admin-primary", disabled: !dirty }, t(busy ? "saving" : "save")))
          )
        )
      )
    )
  );
}
var policyKeys = ["mode", "coordinatorPrompt", "balancedPrompt", "memberPrompt"];
var policyCss = `.local-team-policy{font:inherit;color:var(--dsw-alias-label-primary);max-width:760px}.local-team-policy p{margin:0 0 12px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}.local-team-policy label{display:grid;gap:6px;margin-top:20px;font-size:14px;line-height:22px}.local-team-policy select,.local-team-policy textarea{box-sizing:border-box;width:100%;min-width:0;border:.5px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;padding:8px;outline:none}.local-team-policy select{height:36px;padding:0 8px}.local-team-policy textarea{min-height:160px;resize:vertical;line-height:22px}.local-team-policy select:focus,.local-team-policy textarea:focus{border-color:var(--dsw-alias-brand-primary)}.local-team-policy footer{display:flex;justify-content:flex-end;flex-wrap:wrap;gap:8px;margin-top:20px}.local-team-policy button{height:36px;padding:0 14px;border:0;border-radius:12px;background:transparent;color:inherit;font:inherit;cursor:pointer}.local-team-policy button:hover:not(:disabled){background:var(--dsw-alias-bg-layer-1)}.local-team-policy button[type=submit]{background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-brand-primary));color:var(--dsw-alias-label-primary-foreground,var(--dsw-alias-bg-base))}.local-team-policy button:disabled,.local-team-policy fieldset:disabled{opacity:.5;cursor:default}.local-team-policy button:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}.local-team-policy [role=alert]{color:var(--dsw-alias-state-error-primary)}.local-team-policy [role=status]{color:var(--dsw-alias-state-success-primary)}`;
function PolicyConfig({ view, form, t }) {
  if (view === "summary") return h("span", null, t("policySummary"));
  return h(PolicyEditor, { form, t });
}
function PolicyEditor({ form, t }) {
  const [edits, setEdits] = R.useState(null);
  const [busy, setBusy] = R.useState(false);
  const [error, setError] = R.useState("");
  const [saved, setSaved] = R.useState(false);
  const state = form?.state;
  if (state?.status !== "ready" || !state.value) return h("p", null, t("policyUnavailable"));
  const values = edits?.value ?? state.value;
  const conflict = edits !== null && edits.revision !== state.revision;
  const change = (key, value) => {
    setEdits((old) => ({ value: { ...old?.value ?? state.value, [key]: value }, revision: old?.revision ?? state.revision }));
    setSaved(false);
    setError("");
  };
  const submit = async (reset) => {
    if (busy || !state.writable || !reset && (!edits || conflict)) return;
    setBusy(true);
    setSaved(false);
    setError("");
    try {
      const ops = (reset ? policyKeys : policyKeys.filter((key) => edits.value[key] !== state.value[key])).map((key) => reset ? { op: "unset", path: [key] } : { op: "set", path: [key], value: edits.value[key] });
      if (!ops.length) {
        setEdits(null);
        return;
      }
      const accepted = await form.mutate(ops, reset ? state.revision : edits.revision);
      if (!accepted) {
        setError(t("policyFailed"));
        return;
      }
      setEdits(null);
      setSaved(true);
    } catch (e) {
      setError(e.message || t("policyFailed"));
    } finally {
      setBusy(false);
    }
  };
  const leadField = values.mode === "coordinator" ? "coordinatorPrompt" : "balancedPrompt";
  return h(
    "form",
    { className: "local-team-policy", onSubmit: (e) => {
      e.preventDefault();
      submit(false);
    } },
    h("style", null, policyCss),
    h("p", null, t("policyHint")),
    h("p", null, t("policyGuard")),
    conflict && h("p", { role: "alert" }, t("policyConflict")),
    error && h("p", { role: "alert" }, error),
    saved && h("p", { role: "status" }, t("policySaved")),
    h(
      "fieldset",
      { disabled: busy || !state.writable, style: { padding: 0, border: 0, margin: 0 } },
      h("label", null, t("policyMode"), h(
        "select",
        { value: values.mode, onChange: (e) => change("mode", e.target.value) },
        h("option", { value: "coordinator" }, t("coordinator")),
        h("option", { value: "balanced" }, t("balanced"))
      )),
      h("label", null, t(leadField), h("textarea", { value: values[leadField], maxLength: 12e3, rows: 8, onChange: (e) => change(leadField, e.target.value) })),
      h("label", null, t("memberPrompt"), h("textarea", { value: values.memberPrompt, maxLength: 12e3, rows: 6, onChange: (e) => change("memberPrompt", e.target.value) })),
      h(
        "footer",
        null,
        h("button", { type: "button", disabled: !!edits, onClick: () => submit(true) }, t("policyReset")),
        h("button", { type: "button", disabled: !edits, onClick: () => {
          setEdits(null);
          setError("");
          setSaved(false);
        } }, t("policyDiscard")),
        h("button", { type: "submit", disabled: !edits || conflict }, t(busy ? "saving" : "save"))
      )
    )
  );
}

// packages/experimental/client-ui-agent-team/src/client/TeamAction.tsx
var import_react3 = require("react");
var import_react_dom = require("react-dom");
var import_dsh_client_ui_primitives = require("@deepseek-ai/dsh-client-ui-primitives");

// packages/experimental/client-ui-agent-team/src/client/TeamAction.module.css
var TeamAction_default = {
  root: "TeamAction_root",
  trigger: "TeamAction_trigger",
  triggerLabel: "TeamAction_triggerLabel",
  count: "TeamAction_count",
  panel: "TeamAction_panel",
  panelCompact: "TeamAction_panelCompact",
  roster: "TeamAction_roster",
  body: "TeamAction_body",
  taskTitle: "TeamAction_taskTitle",
  member: "TeamAction_member",
  memberCurrent: "TeamAction_memberCurrent",
  memberDot: "TeamAction_memberDot",
  inactiveIcon: "TeamAction_inactiveIcon",
  memberText: "TeamAction_memberText",
  memberName: "TeamAction_memberName",
  memberNameText: "TeamAction_memberNameText",
  memberModel: "TeamAction_memberModel",
  currentTag: "TeamAction_currentTag",
  meta: "TeamAction_meta",
  diagnostic: "TeamAction_diagnostic",
  error: "TeamAction_error",
  warning: "TeamAction_warning",
  tasks: "TeamAction_tasks",
  emptyNotice: "TeamAction_emptyNotice",
  task: "TeamAction_task",
  taskState: "TeamAction_taskState",
  clampedDescription: "TeamAction_clampedDescription",
  expandToggle: "TeamAction_expandToggle",
  expandToggleOpen: "TeamAction_expandToggleOpen",
  notice: "TeamAction_notice"
};

// packages/experimental/client-ui-agent-team/src/client/TeamAction.tsx
var import_jsx_runtime2 = require("react/jsx-runtime");
function statusKey(status2) {
  switch (status2) {
    case "pending":
      return "status.pending";
    case "in_progress":
      return "status.in_progress";
    case "completed":
      return "status.completed";
    /* v8 ignore next -- Team views omit deleted task tombstones. */
    case "deleted":
      return "status.completed";
  }
}
function memberStatusKey(status2) {
  switch (status2) {
    case "running":
      return "memberStatus.running";
    case "inactive":
      return "memberStatus.inactive";
    case "provisioning":
      return "memberStatus.provisioning";
    case "failed":
      return "memberStatus.failed";
  }
}
function memberDotState(status2) {
  switch (status2) {
    case "running":
    case "provisioning":
      return "ongoing";
    case "failed":
      return "error";
  }
}
function taskDotState(task) {
  switch (task.status) {
    case "pending":
      return task.ready ? "idle" : "warning";
    case "in_progress":
      return "ongoing";
    case "completed":
      return "done";
    /* v8 ignore next -- Team views omit deleted task tombstones. */
    case "deleted":
      return "idle";
  }
}
function TeamMemberRow({
  member,
  memberCount,
  sessionId,
  useSessions,
  useSessionStatus,
  openTeammate,
  onError,
  t
}) {
  const model = useSessions((state) => state.projectionsBySession[member.id]?.values.modelSelection?.next?.model);
  const running = useSessionStatus((state) => state.get(member.id)?.running);
  const summaryRunning = useSessions((state) => state.byId[member.id]?.running);
  const status2 = member.phase === "active" ? (running ?? summaryRunning) === true ? "running" : "inactive" : member.phase;
  const isCurrent = member.id === sessionId;
  const highlightCurrent = isCurrent && memberCount > 1;
  const inert = isCurrent || status2 === "failed" || status2 === "provisioning";
  return /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(import_dsh_client_ui_primitives.Tooltip, { label: t("open"), side: "bottom", gap: 4, disabled: inert, children: /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(
    "button",
    {
      type: "button",
      className: highlightCurrent ? `${TeamAction_default.member} ${TeamAction_default.memberCurrent}` : TeamAction_default.member,
      disabled: inert,
      onClick: () => {
        try {
          openTeammate(sessionId, member.id);
        } catch (reason) {
          onError(String(reason));
        }
      },
      children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: TeamAction_default.memberDot, children: status2 === "inactive" ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(import_dsh_client_ui_primitives.IconUserOutlineRegular, { size: 14, className: TeamAction_default.inactiveIcon }) : /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(import_dsh_client_ui_primitives.StateDot, { state: memberDotState(status2) }) }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { className: TeamAction_default.memberText, children: [
          /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { className: TeamAction_default.memberName, children: [
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: TeamAction_default.memberNameText, children: member.name }),
            isCurrent && /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(import_dsh_client_ui_primitives.Tag, { tone: "info", className: TeamAction_default.currentTag, children: t("current") })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("small", { children: [
            t(memberStatusKey(status2)),
            model !== void 0 && /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: TeamAction_default.memberModel, children: ` \xB7 ${t("model")}: ${model}` })
          ] }),
          member.error !== void 0 && /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("small", { className: TeamAction_default.diagnostic, children: member.error })
        ] })
      ]
    }
  ) });
}
function TaskCard({ task, t }) {
  const [expanded, setExpanded] = (0, import_react3.useState)(false);
  const [clamped, setClamped] = (0, import_react3.useState)(false);
  const textRef = (0, import_react3.useRef)(null);
  (0, import_react3.useLayoutEffect)(() => {
    if (expanded) return;
    const paragraph = textRef.current;
    if (paragraph === null) return;
    const measure = () => {
      setClamped(paragraph.scrollHeight > paragraph.clientHeight + 1);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(paragraph);
    return () => {
      observer.disconnect();
    };
  }, [task.description, expanded]);
  return /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("article", { className: TeamAction_default.task, children: [
    /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: TeamAction_default.taskTitle, children: [
      /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("strong", { children: task.subject }),
      /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { className: TeamAction_default.taskState, children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(import_dsh_client_ui_primitives.StateDot, { state: taskDotState(task) }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { children: t(statusKey(task.status)) })
      ] })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("p", { ref: textRef, className: expanded ? void 0 : TeamAction_default.clampedDescription, children: task.description }),
    /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: TeamAction_default.meta, children: [
      (clamped || expanded) && /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(
        "button",
        {
          type: "button",
          className: TeamAction_default.expandToggle,
          "aria-expanded": expanded,
          onClick: () => {
            setExpanded((current) => !current);
          },
          children: [
            t(expanded ? "task.collapse" : "task.expand"),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(import_dsh_client_ui_primitives.IconChevronDownOutlineRegular, { size: 12, className: expanded ? TeamAction_default.expandToggleOpen : void 0 })
          ]
        }
      ),
      /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { children: task.id }),
      /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { children: [
        t("owner"),
        ": ",
        task.ownerName ?? t("unowned")
      ] }),
      task.status === "pending" && /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { children: task.ready ? t("ready") : t("blocked") }),
      task.blockedBy.length > 0 && /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { children: [
        t("blockedBy"),
        ": ",
        task.blockedBy.join(", ")
      ] }),
      task.writeScopes.length > 0 && /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { children: [
        t("writeScopes"),
        ": ",
        task.writeScopes.join(", ")
      ] }),
      task.writeScopeWarnings.map((warning) => /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: TeamAction_default.warning, children: warning }, warning))
    ] })
  ] });
}
function TeamAction({
  sessionId,
  useSession,
  useSessions,
  useSessionStatus,
  useAccess,
  openTeammate,
  executeManagement,
  t
}) {
  const [open, setOpen] = (0, import_react3.useState)(false);
  const [managementOpen, setManagementOpen] = (0, import_react3.useState)(false);
  const [error, setError] = (0, import_react3.useState)(null);
  const rootRef = (0, import_react3.useRef)(null);
  const triggerRef = (0, import_react3.useRef)(null);
  const triggerLabelRef = (0, import_react3.useRef)(null);
  const panelRef = (0, import_react3.useRef)(null);
  const position = (0, import_dsh_client_ui_primitives.useAnchoredPosition)({
    open,
    anchorRef: triggerRef,
    panelRef,
    gap: 5,
    margin: 16
  });
  const positioned = position !== null;
  const leadSessionId = useSession((snapshot) => snapshot.subagent?.address.parentSessionId) ?? sessionId;
  const team = useSessions((state) => state.projectionsBySession[leadSessionId]?.values.agentTeam);
  const opening = useSession((snapshot) => snapshot.openState === "loading");
  const listing = useSessions((state) => state.phase === "pending");
  const hoverTimer = (0, import_react3.useRef)(void 0);
  const pinnedRef = (0, import_react3.useRef)(false);
  const cancelHoverChange = () => {
    clearTimeout(hoverTimer.current);
    hoverTimer.current = void 0;
  };
  (0, import_react3.useEffect)(() => {
    cancelHoverChange();
    pinnedRef.current = false;
    setOpen(false);
    setError(null);
  }, [sessionId]);
  (0, import_react3.useEffect)(() => cancelHoverChange, []);
  const managementChanged = (0, import_react3.useCallback)((next) => {
    clearTimeout(hoverTimer.current);
    hoverTimer.current = void 0;
    if (next) pinnedRef.current = true;
    setManagementOpen(next);
  }, []);
  (0, import_react3.useLayoutEffect)(() => {
    if (open && positioned && pinnedRef.current) panelRef.current?.focus();
  }, [open, positioned]);
  const changeOpen = (next) => {
    cancelHoverChange();
    if (!next) pinnedRef.current = false;
    setOpen(next);
  };
  const scheduleHoverOpen = () => {
    cancelHoverChange();
    if (open) return;
    const label = triggerLabelRef.current;
    if (label === null) return;
    if (getComputedStyle(label).display === "none") return;
    hoverTimer.current = setTimeout(() => {
      hoverTimer.current = void 0;
      changeOpen(true);
    }, 150);
  };
  const scheduleHoverClose = () => {
    cancelHoverChange();
    if (pinnedRef.current || managementOpen) return;
    hoverTimer.current = setTimeout(() => {
      hoverTimer.current = void 0;
      changeOpen(false);
    }, 120);
  };
  (0, import_dsh_client_ui_primitives.useDismissOnOutsidePointer)(rootRef, open && !managementOpen, changeOpen, panelRef);
  (0, import_react3.useEffect)(() => {
    if (!open || managementOpen) return;
    const dismiss = (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      cancelHoverChange();
      pinnedRef.current = false;
      setOpen(false);
      if (panelRef.current?.contains(document.activeElement)) triggerRef.current?.focus();
    };
    document.addEventListener("keydown", dismiss);
    return () => {
      document.removeEventListener("keydown", dismiss);
    };
  }, [open, managementOpen]);
  const compact = team !== void 0 && team.members.length === 1 && team.tasks.length === 0;
  return /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(
    "div",
    {
      ref: rootRef,
      className: TeamAction_default.root,
      "data-team-action": true,
      onMouseLeave: scheduleHoverClose,
      children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(
          "button",
          {
            type: "button",
            ref: triggerRef,
            onMouseEnter: scheduleHoverOpen,
            className: TeamAction_default.trigger,
            "aria-label": t("trigger"),
            "aria-haspopup": "dialog",
            "aria-expanded": open,
            onClick: () => {
              cancelHoverChange();
              pinnedRef.current = true;
              if (!open) changeOpen(true);
              else panelRef.current?.focus();
            },
            children: [
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(import_dsh_client_ui_primitives.IconUsersOutlineRegular, { size: 14 }),
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { ref: triggerLabelRef, className: TeamAction_default.triggerLabel, children: t("trigger") })
            ]
          }
        ),
        open && (0, import_react_dom.createPortal)(
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
            "div",
            {
              ref: panelRef,
              className: compact ? `${TeamAction_default.panel} ${TeamAction_default.panelCompact}` : TeamAction_default.panel,
              style: position ?? { visibility: "hidden", left: 0, top: 0 },
              role: "dialog",
              tabIndex: -1,
              "aria-label": t("trigger"),
              "data-team-panel": true,
              onMouseEnter: cancelHoverChange,
              onMouseLeave: scheduleHoverClose,
              children: /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: TeamAction_default.body, children: [
                executeManagement !== void 0 && /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
                  TeamSettings,
                  {
                    sessionId,
                    execute: (args, signal) => executeManagement(sessionId, "team-roles", args, signal),
                    executeCapacity: (args, signal) => executeManagement(sessionId, "team-capacity", args, signal),
                    executeTasks: (args, signal) => executeManagement(sessionId, "team-manage-tasks", args, signal),
                    executeModel: (args, signal) => executeManagement(sessionId, "team-model", args, signal),
                    t: (key) => t(`manage.${key}`),
                    useAccess,
                    onOpenChange: managementChanged
                  }
                ),
                error !== null && /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: TeamAction_default.error, role: "alert", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(import_dsh_client_ui_primitives.StateDot, { state: "error" }),
                  error
                ] }),
                team === void 0 && /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: TeamAction_default.notice, role: "status", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(import_dsh_client_ui_primitives.StateDot, { state: opening || listing ? "ongoing" : "warning" }),
                  t(opening || listing ? "loading" : "unavailable")
                ] }),
                team !== void 0 && /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(import_jsx_runtime2.Fragment, { children: [
                  team.failure !== void 0 && /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: TeamAction_default.error, role: "alert", children: [
                    /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(import_dsh_client_ui_primitives.StateDot, { state: "error" }),
                    t("failure", { message: team.failure })
                  ] }),
                  /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("section", { children: [
                    /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("h3", { children: [
                      t("roster"),
                      team.members.length > 1 && /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: TeamAction_default.count, children: team.members.length })
                    ] }),
                    /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("div", { className: TeamAction_default.roster, children: team.members.map((member) => /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
                      TeamMemberRow,
                      {
                        member,
                        memberCount: team.members.length,
                        sessionId,
                        useSessions,
                        useSessionStatus,
                        openTeammate,
                        onError: setError,
                        t
                      },
                      member.id
                    )) })
                  ] }),
                  /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("section", { children: team.tasks.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("p", { className: TeamAction_default.emptyNotice, children: t("empty") }) : /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(import_jsx_runtime2.Fragment, { children: [
                    /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("h3", { children: [
                      t("tasks"),
                      /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: TeamAction_default.count, children: team.tasks.length })
                    ] }),
                    /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("div", { className: TeamAction_default.tasks, children: team.tasks.map((task) => /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(TaskCard, { task, t }, task.id)) })
                  ] }) })
                ] })
              ] })
            }
          ),
          document.body
        )
      ]
    }
  );
}

// packages/experimental/client-ui-agent-team/src/client/locales.ts
function managementDictionary(source) {
  return Object.fromEntries(Object.entries(source).map(([key, text2]) => [`manage.${key}`, text2]));
}
var NS = "agent-team";
var boardEn = {
  "board.title": "Team Board",
  "board.guideDesc": "Follow the team goal, shared tasks, and member activity, or post to the discussion board.",
  "board.overview": "Overview",
  "board.discussion": "Board",
  "board.refresh": "Refresh",
  "board.loading": "Loading Team Board\u2026",
  "board.error": "Could not load the Team Board: {message}",
  "board.unavailable": "Team Board is unavailable. Try refreshing.",
  "board.nonTeam": "This session is not part of a Team.",
  "board.nonTeamGuide": "If this session starts or joins a Team, the board will appear here automatically.",
  "board.readOnly": "Read-only \xB7 You can view the Team Board but cannot make changes.",
  "board.unread": "{count} unread posts",
  "board.runningCount": "{count} running members",
  "board.all": "All",
  "board.teamTitle": "Team title",
  "board.goal": "Goal",
  "board.noGoal": "No team goal yet.",
  "board.edit": "Edit overview",
  "board.save": "Save overview",
  "board.saving": "Saving\u2026",
  "board.cancel": "Cancel",
  "board.saveError": "Could not save the overview: {message}",
  "board.conflict": "The overview changed while you were editing. Your draft is unchanged. Review the published values, then use the latest revision before saving again.",
  "board.published": "Published overview",
  "board.useLatestRevision": "Use latest revision",
  "board.groups": "Progress groups",
  "board.noGroups": "No progress groups yet.",
  "board.progress": "Overall progress",
  "board.groupsDone": "{done} of {total} groups completed",
  "board.tasksDone": "{done} of {total} tasks completed",
  "board.groupStatus.pending": "Pending",
  "board.groupStatus.in_progress": "In progress",
  "board.groupStatus.blocked": "Blocked",
  "board.groupStatus.done": "Completed",
  "board.taskFilter": "Task status",
  "board.noMatchingTasks": "No tasks match this filter.",
  "board.role.lead": "Lead",
  "board.role.teammate": "Teammate",
  "board.responsibility": "Responsibility",
  "board.notSpecified": "Not specified",
  "board.approval": "Waiting for approval",
  "board.pendingTool": "Pending tool",
  "board.lastActivity": "Recent activity",
  "board.noActivity": "No recent activity",
  "board.mention": "Mention on Board",
  "board.interrupt": "Interrupt",
  "board.interrupting": "Interrupting\u2026",
  "board.interruptError": "Could not interrupt the member: {message}",
  "board.openError": "Could not open the member conversation: {message}",
  "board.milestones": "Milestones",
  "board.noMilestones": "No milestones yet.",
  "board.postType": "Post type",
  "board.author": "Author",
  "board.user": "You",
  "board.kind.brief": "Brief",
  "board.kind.update": "Update",
  "board.kind.discussion": "Discussion",
  "board.kind.decision": "Decision",
  "board.kind.user": "User post",
  "board.posts": "Discussion posts",
  "board.noPosts": "No posts yet.",
  "board.noMatchingPosts": "No posts match these filters.",
  "board.delivery.delivered": "Accepted by inbox",
  "board.delivery.failed": "Delivery not confirmed",
  "board.delivery.unconfirmed": "No delivery confirmation",
  "board.delivery.none": "No notifications recorded",
  "board.recipients": "Recipients",
  "board.message": "Message",
  "board.mentions": "Insert a mention",
  "board.announceOnly": "Announcement only",
  "board.noWake": "No one will be notified.",
  "board.expectedWake": "Expected to notify (may wake idle agents): {members}",
  "board.send": "Send",
  "board.sending": "Sending\u2026",
  "board.sendError": "Could not send the post: {message}",
  "board.shortcutHint": "Cmd or Ctrl + Enter to send",
  "board.visualProgress": "Visual progress",
  "board.noVisualProgress": "No visual updates yet.",
  "board.chooseSnapshot": "Choose a visual update",
  "board.openImage": "Open image: {label}",
  "board.selectImage": "Show image: {label}",
  "board.imageLoading": "Loading image\u2026",
  "board.imageUnavailable": "Image unavailable",
  "board.imagePosition": "{index} of {total}",
  "board.imageViewer": "Image viewer",
  "board.closeImage": "Close image viewer",
  "board.previousImage": "Previous image",
  "board.nextImage": "Next image",
  "board.postImages": "Post images"
};
var boardZh = {
  "board.title": "\u56E2\u961F\u770B\u677F",
  "board.guideDesc": "\u67E5\u770B\u56E2\u961F\u76EE\u6807\u3001\u5171\u4EAB\u4EFB\u52A1\u548C\u6210\u5458\u52A8\u6001\uFF0C\u6216\u5728\u8BA8\u8BBA\u533A\u53D1\u5E16\u3002",
  "board.overview": "\u6982\u89C8",
  "board.discussion": "\u8BA8\u8BBA\u533A",
  "board.refresh": "\u5237\u65B0",
  "board.loading": "\u6B63\u5728\u52A0\u8F7D\u56E2\u961F\u770B\u677F\u2026",
  "board.error": "\u65E0\u6CD5\u52A0\u8F7D\u56E2\u961F\u770B\u677F\uFF1A{message}",
  "board.unavailable": "\u56E2\u961F\u770B\u677F\u6682\u4E0D\u53EF\u7528\uFF0C\u8BF7\u5C1D\u8BD5\u5237\u65B0\u3002",
  "board.nonTeam": "\u5F53\u524D\u4F1A\u8BDD\u4E0D\u5C5E\u4E8E\u4EFB\u4F55\u56E2\u961F\u3002",
  "board.nonTeamGuide": "\u6B64\u4F1A\u8BDD\u521B\u5EFA\u6216\u52A0\u5165\u56E2\u961F\u540E\uFF0C\u770B\u677F\u4F1A\u81EA\u52A8\u663E\u793A\u3002",
  "board.readOnly": "\u53EA\u8BFB \xB7 \u4F60\u53EF\u4EE5\u67E5\u770B\u56E2\u961F\u770B\u677F\uFF0C\u4F46\u4E0D\u80FD\u4FEE\u6539\u3002",
  "board.unread": "{count} \u6761\u672A\u8BFB\u5E16\u5B50",
  "board.runningCount": "{count} \u4F4D\u6210\u5458\u6B63\u5728\u8FD0\u884C",
  "board.all": "\u5168\u90E8",
  "board.teamTitle": "\u56E2\u961F\u6807\u9898",
  "board.goal": "\u76EE\u6807",
  "board.noGoal": "\u5C1A\u672A\u8BBE\u7F6E\u56E2\u961F\u76EE\u6807\u3002",
  "board.edit": "\u7F16\u8F91\u6982\u89C8",
  "board.save": "\u4FDD\u5B58\u6982\u89C8",
  "board.saving": "\u6B63\u5728\u4FDD\u5B58\u2026",
  "board.cancel": "\u53D6\u6D88",
  "board.saveError": "\u65E0\u6CD5\u4FDD\u5B58\u6982\u89C8\uFF1A{message}",
  "board.conflict": "\u7F16\u8F91\u671F\u95F4\u6982\u89C8\u5DF2\u66F4\u65B0\u3002\u8349\u7A3F\u4ECD\u4FDD\u7559\uFF0C\u8BF7\u6838\u5BF9\u5DF2\u53D1\u5E03\u5185\u5BB9\uFF0C\u518D\u91C7\u7528\u6700\u65B0\u7248\u672C\u5E76\u91CD\u65B0\u4FDD\u5B58\u3002",
  "board.published": "\u5DF2\u53D1\u5E03\u7684\u6982\u89C8",
  "board.useLatestRevision": "\u91C7\u7528\u6700\u65B0\u7248\u672C",
  "board.groups": "\u8FDB\u5EA6\u5206\u7EC4",
  "board.noGroups": "\u6682\u65E0\u8FDB\u5EA6\u5206\u7EC4\u3002",
  "board.progress": "\u6574\u4F53\u8FDB\u5EA6",
  "board.groupsDone": "{total} \u4E2A\u5206\u7EC4\u4E2D\u5DF2\u5B8C\u6210 {done} \u4E2A",
  "board.tasksDone": "{total} \u9879\u4EFB\u52A1\u4E2D\u5DF2\u5B8C\u6210 {done} \u9879",
  "board.groupStatus.pending": "\u5F85\u5904\u7406",
  "board.groupStatus.in_progress": "\u8FDB\u884C\u4E2D",
  "board.groupStatus.blocked": "\u53D7\u963B",
  "board.groupStatus.done": "\u5DF2\u5B8C\u6210",
  "board.taskFilter": "\u4EFB\u52A1\u72B6\u6001",
  "board.noMatchingTasks": "\u6CA1\u6709\u7B26\u5408\u7B5B\u9009\u6761\u4EF6\u7684\u4EFB\u52A1\u3002",
  "board.role.lead": "\u8D1F\u8D23\u4EBA",
  "board.role.teammate": "\u7EC4\u5458",
  "board.responsibility": "\u804C\u8D23",
  "board.notSpecified": "\u672A\u8BBE\u7F6E",
  "board.approval": "\u7B49\u5F85\u5BA1\u6279",
  "board.pendingTool": "\u5F85\u5904\u7406\u5DE5\u5177",
  "board.lastActivity": "\u6700\u8FD1\u6D3B\u52A8",
  "board.noActivity": "\u6682\u65E0\u8FD1\u671F\u6D3B\u52A8",
  "board.mention": "\u5728\u8BA8\u8BBA\u533A\u63D0\u53CA",
  "board.interrupt": "\u4E2D\u65AD",
  "board.interrupting": "\u6B63\u5728\u4E2D\u65AD\u2026",
  "board.interruptError": "\u65E0\u6CD5\u4E2D\u65AD\u8BE5\u6210\u5458\uFF1A{message}",
  "board.openError": "\u65E0\u6CD5\u6253\u5F00\u6210\u5458\u4F1A\u8BDD\uFF1A{message}",
  "board.milestones": "\u91CC\u7A0B\u7891",
  "board.noMilestones": "\u6682\u65E0\u91CC\u7A0B\u7891\u3002",
  "board.postType": "\u5E16\u5B50\u7C7B\u578B",
  "board.author": "\u4F5C\u8005",
  "board.user": "\u4F60",
  "board.kind.brief": "\u7B80\u62A5",
  "board.kind.update": "\u8FDB\u5EA6\u66F4\u65B0",
  "board.kind.discussion": "\u8BA8\u8BBA",
  "board.kind.decision": "\u51B3\u5B9A",
  "board.kind.user": "\u7528\u6237\u5E16\u5B50",
  "board.posts": "\u8BA8\u8BBA\u533A\u5E16\u5B50",
  "board.noPosts": "\u6682\u65E0\u5E16\u5B50\u3002",
  "board.noMatchingPosts": "\u6CA1\u6709\u7B26\u5408\u7B5B\u9009\u6761\u4EF6\u7684\u5E16\u5B50\u3002",
  "board.delivery.delivered": "\u6536\u4EF6\u7BB1\u5DF2\u63A5\u53D7",
  "board.delivery.failed": "\u6295\u9012\u672A\u786E\u8BA4",
  "board.delivery.unconfirmed": "\u6682\u65E0\u6295\u9012\u786E\u8BA4",
  "board.delivery.none": "\u6CA1\u6709\u901A\u77E5\u8BB0\u5F55",
  "board.recipients": "\u63A5\u6536\u4EBA",
  "board.message": "\u6D88\u606F",
  "board.mentions": "\u63D2\u5165\u63D0\u53CA",
  "board.announceOnly": "\u4EC5\u516C\u544A",
  "board.noWake": "\u4E0D\u4F1A\u901A\u77E5\u4EFB\u4F55\u6210\u5458\u3002",
  "board.expectedWake": "\u9884\u8BA1\u901A\u77E5\u6210\u5458\uFF08\u53EF\u80FD\u5524\u9192\u7A7A\u95F2\u6210\u5458\uFF09\uFF1A{members}",
  "board.send": "\u53D1\u9001",
  "board.sending": "\u6B63\u5728\u53D1\u9001\u2026",
  "board.sendError": "\u65E0\u6CD5\u53D1\u9001\u5E16\u5B50\uFF1A{message}",
  "board.shortcutHint": "\u6309 Cmd \u6216 Ctrl + Enter \u53D1\u9001",
  "board.visualProgress": "\u89C6\u89C9\u8FDB\u5C55",
  "board.noVisualProgress": "\u6682\u65E0\u89C6\u89C9\u8FDB\u5C55\u3002",
  "board.chooseSnapshot": "\u9009\u62E9\u8FDB\u5C55\u56FE\u7247",
  "board.openImage": "\u6253\u5F00\u56FE\u7247\uFF1A{label}",
  "board.selectImage": "\u663E\u793A\u56FE\u7247\uFF1A{label}",
  "board.imageLoading": "\u6B63\u5728\u52A0\u8F7D\u56FE\u7247\u2026",
  "board.imageUnavailable": "\u56FE\u7247\u6682\u4E0D\u53EF\u7528",
  "board.imagePosition": "\u7B2C {index} \u5F20\uFF0C\u5171 {total} \u5F20",
  "board.imageViewer": "\u56FE\u7247\u9884\u89C8",
  "board.closeImage": "\u5173\u95ED\u56FE\u7247\u9884\u89C8",
  "board.previousImage": "\u4E0A\u4E00\u5F20",
  "board.nextImage": "\u4E0B\u4E00\u5F20",
  "board.postImages": "\u5E16\u5B50\u56FE\u7247"
};
var zh2 = {
  ...managementDictionary(zh),
  ...boardZh,
  trigger: "\u667A\u80FD\u4F53\u56E2\u961F",
  loading: "\u6B63\u5728\u52A0\u8F7D\u56E2\u961F\u2026",
  unavailable: "Team \u6682\u4E0D\u53EF\u7528",
  failure: "\u56E2\u961F\u6301\u4E45\u8BB0\u5F55\u65E0\u6548\uFF1A{message}",
  empty: "\u6682\u65E0\u5171\u4EAB\u4EFB\u52A1\uFF0C\u53EF\u4EE5\u901A\u8FC7\u5BF9\u8BDD\u521B\u5EFA",
  roster: "\u6210\u5458",
  tasks: "\u5171\u4EAB\u4EFB\u52A1",
  model: "\u6A21\u578B",
  open: "\u6253\u5F00\u6210\u5458\u4F1A\u8BDD",
  current: "\u5F53\u524D\u4F1A\u8BDD",
  owner: "Owner",
  unowned: "\u672A\u5206\u914D",
  blockedBy: "\u4F9D\u8D56",
  writeScopes: "\u5199\u5165\u8303\u56F4",
  ready: "\u53EF\u5F00\u59CB",
  blocked: "\u88AB\u4F9D\u8D56\u963B\u585E",
  "task.expand": "\u5C55\u5F00",
  "task.collapse": "\u6536\u8D77",
  "memberStatus.running": "\u8FD0\u884C\u4E2D",
  "memberStatus.inactive": "\u672A\u8FD0\u884C",
  "memberStatus.provisioning": "\u51C6\u5907\u4E2D",
  "memberStatus.failed": "\u5931\u8D25",
  "status.pending": "\u5F85\u5904\u7406",
  "status.in_progress": "\u8FDB\u884C\u4E2D",
  "status.completed": "\u5DF2\u5B8C\u6210"
};
var en2 = {
  ...managementDictionary(en),
  ...boardEn,
  trigger: "Agent team",
  loading: "Loading team\u2026",
  unavailable: "Team is unavailable",
  failure: "Invalid persisted team record: {message}",
  empty: "No shared tasks yet. Create them through the conversation.",
  roster: "Members",
  tasks: "Shared tasks",
  model: "Model",
  open: "Open member conversation",
  current: "Current chat",
  owner: "Owner",
  unowned: "Unowned",
  blockedBy: "Blocked by",
  writeScopes: "Write scopes",
  ready: "Ready",
  blocked: "Blocked by dependencies",
  "task.expand": "Show more",
  "task.collapse": "Show less",
  "memberStatus.running": "Running",
  "memberStatus.inactive": "Inactive",
  "memberStatus.provisioning": "Provisioning",
  "memberStatus.failed": "Failed",
  "status.pending": "Pending",
  "status.in_progress": "In progress",
  "status.completed": "Completed"
};
var ja = {
  ...managementDictionary(en),
  ...boardEn,
  "trigger": "\u30A8\u30FC\u30B8\u30A7\u30F3\u30C8\u30C1\u30FC\u30E0",
  "loading": "\u30C1\u30FC\u30E0\u3092\u8AAD\u307F\u8FBC\u307F\u4E2D\u2026",
  "unavailable": "\u30C1\u30FC\u30E0\u306F\u5229\u7528\u3067\u304D\u307E\u305B\u3093",
  "failure": "\u4FDD\u5B58\u3055\u308C\u305F\u30C1\u30FC\u30E0\u30EC\u30B3\u30FC\u30C9\u304C\u7121\u52B9\u3067\u3059: {message}",
  "empty": "\u5171\u6709\u30BF\u30B9\u30AF\u306F\u307E\u3060\u3042\u308A\u307E\u305B\u3093\u3002\u4F1A\u8A71\u304B\u3089\u4F5C\u6210\u3057\u3066\u304F\u3060\u3055\u3044\u3002",
  "roster": "\u30E1\u30F3\u30D0\u30FC",
  "tasks": "\u5171\u6709\u30BF\u30B9\u30AF",
  "model": "\u30E2\u30C7\u30EB",
  "open": "\u30E1\u30F3\u30D0\u30FC\u306E\u4F1A\u8A71\u3092\u958B\u304F",
  "current": "\u73FE\u5728\u306E\u30C1\u30E3\u30C3\u30C8",
  "owner": "\u30AA\u30FC\u30CA\u30FC",
  "unowned": "\u30AA\u30FC\u30CA\u30FC\u306A\u3057",
  "blockedBy": "\u30D6\u30ED\u30C3\u30AF\u5143",
  "writeScopes": "\u66F8\u304D\u8FBC\u307F\u30B9\u30B3\u30FC\u30D7",
  "ready": "\u6E96\u5099\u5B8C\u4E86",
  "blocked": "\u4F9D\u5B58\u95A2\u4FC2\u306B\u3088\u308A\u30D6\u30ED\u30C3\u30AF\u4E2D",
  "task.expand": "\u3082\u3063\u3068\u898B\u308B",
  "task.collapse": "\u6298\u308A\u305F\u305F\u3080",
  "memberStatus.running": "\u5B9F\u884C\u4E2D",
  "memberStatus.inactive": "\u975E\u30A2\u30AF\u30C6\u30A3\u30D6",
  "memberStatus.provisioning": "\u30D7\u30ED\u30D3\u30B8\u30E7\u30CB\u30F3\u30B0\u4E2D",
  "memberStatus.failed": "\u5931\u6557",
  "status.pending": "\u4FDD\u7559\u4E2D",
  "status.in_progress": "\u9032\u884C\u4E2D",
  "status.completed": "\u5B8C\u4E86"
};
var es = {
  ...managementDictionary(en),
  ...boardEn,
  trigger: "equipo de agentes",
  loading: "Cargando equipo\u2026",
  unavailable: "El equipo no est\xE1 disponible",
  failure: "Registro de equipo persistente no v\xE1lido: {message}",
  empty: "A\xFAn no hay tareas compartidas. Cr\xE9elos a trav\xE9s de la conversaci\xF3n.",
  roster: "Miembros",
  tasks: "Tareas compartidas",
  model: "modelo",
  open: "Abrir conversaci\xF3n de miembros",
  current: "charla actual",
  owner: "propietario",
  unowned: "Sin due\xF1o",
  blockedBy: "Bloqueado por",
  writeScopes: "Escribir alcances",
  ready: "Listo",
  blocked: "Bloqueado por dependencias",
  "task.expand": "Mostrar m\xE1s",
  "task.collapse": "Mostrar menos",
  "memberStatus.running": "corriendo",
  "memberStatus.inactive": "Inactivo",
  "memberStatus.provisioning": "Aprovisionamiento",
  "memberStatus.failed": "Fallido",
  "status.pending": "Pendiente",
  "status.in_progress": "En progreso",
  "status.completed": "Completado"
};
var fr = {
  ...managementDictionary(en),
  ...boardEn,
  trigger: "\xC9quipe d'agents",
  loading: "Chargement de l'\xE9quipe\u2026",
  unavailable: "L'\xE9quipe n'est pas disponible",
  failure: "Enregistrement d'\xE9quipe persistant non valide\xA0: {message}",
  empty: "Aucune t\xE2che partag\xE9e pour l'instant. Cr\xE9ez-les \xE0 travers la conversation.",
  roster: "Membres",
  tasks: "T\xE2ches partag\xE9es",
  model: "Mod\xE8le",
  open: "Conversation ouverte avec les membres",
  current: "Discussion actuelle",
  owner: "Propri\xE9taire",
  unowned: "Sans propri\xE9taire",
  blockedBy: "Bloqu\xE9 par",
  writeScopes: "\xC9crire des \xE9tendues",
  ready: "Pr\xEAt",
  blocked: "Bloqu\xE9 par les d\xE9pendances",
  "task.expand": "Afficher plus",
  "task.collapse": "Afficher moins",
  "memberStatus.running": "Courir",
  "memberStatus.inactive": "Inactif",
  "memberStatus.provisioning": "Approvisionnement",
  "memberStatus.failed": "\xC9chec",
  "status.pending": "En attente",
  "status.in_progress": "En cours",
  "status.completed": "Termin\xE9"
};
var de = {
  ...managementDictionary(en),
  ...boardEn,
  trigger: "Agententeam",
  loading: "Team wird geladen\u2026",
  unavailable: "Team ist nicht verf\xFCgbar",
  failure: "Ung\xFCltiger beibehaltener Teamdatensatz: {message}",
  empty: "Noch keine geteilten Aufgaben. Erstellen Sie sie durch das Gespr\xE4ch.",
  roster: "Mitglieder",
  tasks: "Geteilte Aufgaben",
  model: "Modell",
  open: "\xD6ffnen Sie die Mitgliederkonversation",
  current: "Aktueller Chat",
  owner: "Besitzer",
  unowned: "Unbesessen",
  blockedBy: "Blockiert von",
  writeScopes: "Bereiche schreiben",
  ready: "Bereit",
  blocked: "Blockiert durch Abh\xE4ngigkeiten",
  "task.expand": "Mehr anzeigen",
  "task.collapse": "Weniger anzeigen",
  "memberStatus.running": "Laufen",
  "memberStatus.inactive": "Inaktiv",
  "memberStatus.provisioning": "Bereitstellung",
  "memberStatus.failed": "Fehlgeschlagen",
  "status.pending": "Ausstehend",
  "status.in_progress": "In Bearbeitung",
  "status.completed": "Abgeschlossen"
};
var ru = {
  ...managementDictionary(en),
  ...boardEn,
  trigger: "\u041A\u043E\u043C\u0430\u043D\u0434\u0430 \u0430\u0433\u0435\u043D\u0442\u043E\u0432",
  loading: "\u0417\u0430\u0433\u0440\u0443\u0437\u043A\u0430 \u043A\u043E\u043C\u0430\u043D\u0434\u044B\u2026",
  unavailable: "\u041A\u043E\u043C\u0430\u043D\u0434\u0430 \u043D\u0435\u0434\u043E\u0441\u0442\u0443\u043F\u043D\u0430",
  failure: "\u041D\u0435\u0432\u0435\u0440\u043D\u044B\u0439 \u0441\u043E\u0445\u0440\u0430\u043D\u0435\u043D\u043D\u044B\u0439 \u043A\u043E\u043C\u0430\u043D\u0434\u043D\u044B\u0439 \u0440\u0435\u043A\u043E\u0440\u0434: {message}.",
  empty: "\u041E\u0431\u0449\u0438\u0435 \u0437\u0430\u0434\u0430\u0447\u0438 \u043F\u043E\u043A\u0430 \u043E\u0442\u0441\u0443\u0442\u0441\u0442\u0432\u0443\u044E\u0442. \u0421\u043E\u0437\u0434\u0430\u0439\u0442\u0435 \u0438\u0445 \u043F\u043E\u0441\u0440\u0435\u0434\u0441\u0442\u0432\u043E\u043C \u0440\u0430\u0437\u0433\u043E\u0432\u043E\u0440\u0430.",
  roster: "\u0427\u043B\u0435\u043D\u044B",
  tasks: "\u041E\u0431\u0449\u0438\u0435 \u0437\u0430\u0434\u0430\u0447\u0438",
  model: "\u041C\u043E\u0434\u0435\u043B\u044C",
  open: "\u041E\u0442\u043A\u0440\u044B\u0442\u044C \u0431\u0435\u0441\u0435\u0434\u0443 \u0443\u0447\u0430\u0441\u0442\u043D\u0438\u043A\u043E\u0432",
  current: "\u0422\u0435\u043A\u0443\u0449\u0438\u0439 \u0447\u0430\u0442",
  owner: "\u0412\u043B\u0430\u0434\u0435\u043B\u0435\u0446",
  unowned: "\u041D\u0435\u0432\u043B\u0430\u0434\u0435\u044E\u0449\u0438\u0439",
  blockedBy: "\u0417\u0430\u0431\u043B\u043E\u043A\u0438\u0440\u043E\u0432\u0430\u043D\u043E",
  writeScopes: "\u0417\u0430\u043F\u0438\u0441\u044C \u043E\u0431\u043B\u0430\u0441\u0442\u0435\u0439",
  ready: "\u0413\u043E\u0442\u043E\u0432\u043E",
  blocked: "\u0417\u0430\u0431\u043B\u043E\u043A\u0438\u0440\u043E\u0432\u0430\u043D\u043E \u0437\u0430\u0432\u0438\u0441\u0438\u043C\u043E\u0441\u0442\u044F\u043C\u0438",
  "task.expand": "\u041F\u043E\u043A\u0430\u0437\u0430\u0442\u044C \u0431\u043E\u043B\u044C\u0448\u0435",
  "task.collapse": "\u041F\u043E\u043A\u0430\u0437\u0430\u0442\u044C \u043C\u0435\u043D\u044C\u0448\u0435",
  "memberStatus.running": "\u0411\u0435\u0433",
  "memberStatus.inactive": "\u041D\u0435\u0430\u043A\u0442\u0438\u0432\u043D\u044B\u0439",
  "memberStatus.provisioning": "\u043E\u0431\u0435\u0441\u043F\u0435\u0447\u0435\u043D\u0438\u0435",
  "memberStatus.failed": "\u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C",
  "status.pending": "\u041E\u0436\u0438\u0434\u0430\u0435\u0442\u0441\u044F",
  "status.in_progress": "\u0412 \u043F\u0440\u043E\u0446\u0435\u0441\u0441\u0435",
  "status.completed": "\u0417\u0430\u0432\u0435\u0440\u0448\u0435\u043D\u043E"
};
var pt = {
  ...managementDictionary(en),
  ...boardEn,
  trigger: "Equipe de agentes",
  loading: "Carregando equipe\u2026",
  unavailable: "A equipe n\xE3o est\xE1 dispon\xEDvel",
  failure: "Registro de equipe persistente inv\xE1lido: {message}",
  empty: "Ainda n\xE3o h\xE1 tarefas compartilhadas. Crie-os atrav\xE9s da conversa.",
  roster: "Membros",
  tasks: "Tarefas compartilhadas",
  model: "Modelo",
  open: "Abrir conversa entre membros",
  current: "Bate-papo atual",
  owner: "Propriet\xE1rio",
  unowned: "Sem dono",
  blockedBy: "Bloqueado por",
  writeScopes: "Escrever escopos",
  ready: "Pronto",
  blocked: "Bloqueado por depend\xEAncias",
  "task.expand": "Mostrar mais",
  "task.collapse": "Mostrar menos",
  "memberStatus.running": "Correndo",
  "memberStatus.inactive": "Inativo",
  "memberStatus.provisioning": "Provisionamento",
  "memberStatus.failed": "Falha",
  "status.pending": "Pendente",
  "status.in_progress": "Em andamento",
  "status.completed": "Conclu\xEDdo"
};

// packages/experimental/client-ui-agent-team/src/client/mount.ts
var inject = ["sessions", "uiWorkspace", "slots", "locale", "remote", "remote.commands"];
function registerAgentTeamUi(ctx) {
  ctx.effect(() => ctx.locale.register(NS, { zh: zh2, en: en2, ja, es, fr, de, ru, pt }), "client-ui-agent-team: dictionaries");
  const sessions = ctx.sessions;
  const leadSessionId = (sessionId) => {
    const address = sessions.binding(sessionId)?.session.getSnapshot().subagent?.address;
    return address?.parentSessionId ?? sessionId;
  };
  ctx.slots.inject("plugins.row.config", () => ctx.slots.register({
    name: "plugins.row.config",
    key: "@local/dsh-agent-team-fork#fork-management",
    locale: NS
  }, (props) => PolicyConfig({ ...props, t: (key) => props.t(`manage.${key}`) })));
  function openMember(parentSessionId, childSessionId) {
    if (childSessionId === parentSessionId) ctx.uiWorkspace.openSession(parentSessionId);
    else ctx.uiWorkspace.openSession({ parentSessionId, childSessionId, mode: "continuable" });
  }
  const actions = {
    async executeManagement(sessionId, name, args, signal) {
      const response = await ctx.remote.commands.execute(sessionId, "/" + name + " " + JSON.stringify(args), [], signal);
      if (!response.ok) throw new Error(response.error.message);
      const result = response.value?.result;
      if (!result || result.kind !== "success" || typeof result.text !== "string") throw new Error(result?.text ?? "Team command unavailable");
      return JSON.parse(result.text);
    },
    openTeammate(sessionId, childSessionId) {
      if ((sessions.retainInfo(sessionId).getSnapshot().retainedBy.mainView ?? 0) === 0) return;
      openMember(leadSessionId(sessionId), childSessionId);
    }
  };
  ctx.slots.inject(
    "conversation.session.header.actions",
    () => ctx.slots.register({
      name: "conversation.session.header.actions",
      id: "agent-team",
      order: -20,
      locale: NS,
      inject: () => actions
    }, TeamAction)
  );
  ctx.inject?.(["sidebarRight", "sidebarRightTabs"], (subCtx) => {
    const id2 = "@local/dsh-agent-team-fork/board", kind = "team-board";
    const t = subCtx.locale.bind(NS);
    const remote = subCtx.remote;
    const adapter = createBoardAdapter(typeof remote?.$mount === "function" ? async (contribution) => {
      const unmount = await remote.$mount(contribution);
      let api;
      try {
        const binding = subCtx.inject(["remote.teamBoard"], (scope) => {
          api = scope.remote.teamBoard;
        });
        await binding;
        if (!api) throw new Error("Team Board Remote namespace did not activate.");
        return { api, async dispose() {
          try {
            await binding.dispose();
          } finally {
            await unmount();
          }
        } };
      } catch (error) {
        await unmount();
        throw error;
      }
    } : void 0);
    subCtx.effect(() => adapter.dispose);
    subCtx.on("connection/reset", adapter.reset);
    const list = sessions.list;
    if (list) subCtx.effect(() => {
      let previous = list.getSnapshot().byId;
      return list.subscribe(() => {
        const next = list.getSnapshot().byId;
        for (const id3 of /* @__PURE__ */ new Set([...Object.keys(previous), ...Object.keys(next)])) {
          if (previous[id3]?.running !== next[id3]?.running) adapter.sessionChanged(id3);
        }
        previous = next;
      });
    });
    subCtx.effect(() => subCtx.sidebarRightTabs.register({
      id: id2,
      kind,
      multiple: false,
      priority: "extension",
      title: () => t("board.title"),
      guide: [{ id: "open", order: 35, title: () => t("board.title"), description: () => t("board.guideDesc") }]
    }));
    function Pane(props) {
      const visible = props.useTabInfo?.().tab.visible ?? true;
      return (0, import_react4.createElement)(TeamBoardPane, {
        key: props.sessionId,
        adapter,
        sessionId: props.sessionId,
        t: props.t,
        visible,
        openTeammate: (leadId, memberId) => openMember(leadId, memberId)
      });
    }
    subCtx.slots.inject("sidebar.right.pane.tab", () => subCtx.slots.register({
      name: "sidebar.right.pane.tab",
      key: id2,
      locale: NS
    }, Pane));
    subCtx.slots.inject("sidebar.right.pane.tab.title", () => subCtx.slots.register({
      name: "sidebar.right.pane.tab.title",
      key: id2,
      locale: NS
    }, (props) => (0, import_react4.createElement)(TeamBoardTitle, { adapter, sessionId: props.sessionId, t: props.t })));
    subCtx.slots.inject("conversation.session.header.actions", () => subCtx.slots.register({
      name: "conversation.session.header.actions",
      id: "agent-team-board",
      order: -18,
      locale: NS
    }, (props) => (0, import_react4.createElement)(TeamBoardShortcut, {
      adapter,
      sessionId: props.sessionId,
      t: props.t,
      onOpen: () => subCtx.sidebarRight.openTabIn(props.sessionId, kind)
    })));
  });
}

// packages/experimental/client-ui-agent-team/src/client/index.ts
function apply(ctx) {
  registerAgentTeamUi(ctx);
}

    const plugin = module.exports;
    const forkStylesheet = "/* packages/experimental/client-ui-agent-team/src/client/TeamBoardPane.module.css */\n.TeamBoardPane_title {\n  display: inline-flex;\n  align-items: center;\n  gap: 5px;\n  min-width: 0;\n  font-size: 12px;\n  font-weight: 500;\n  line-height: 18px;\n}\n.TeamBoardPane_shortcut {\n  display: inline-flex;\n  align-items: center;\n  gap: 5px;\n  min-width: 0;\n  min-height: 28px;\n  padding: 3px 7px;\n  border: 0;\n  border-radius: 6px;\n  background: transparent;\n  color: var(--dsw-alias-label-tertiary);\n  font-family: var(--dsw-font-family);\n  font-size: 12px;\n  font-weight: 400;\n  line-height: 18px;\n  cursor: pointer;\n  transition: color 120ms ease, background-color 120ms ease;\n}\n.TeamBoardPane_shortcut svg {\n  flex: none;\n}\n.TeamBoardPane_shortcut:focus-visible {\n  color: var(--dsw-alias-label-primary);\n  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));\n  outline-offset: 1px;\n}\n@media (hover: hover) {\n  .TeamBoardPane_shortcut:hover {\n    color: var(--dsw-alias-label-primary);\n    background: var(--dsw-alias-interactive-bg-hover);\n  }\n}\n@container (max-width: 480px) {\n  .TeamBoardPane_shortcutLabel {\n    display: none;\n  }\n}\n.TeamBoardPane_shortcutBadge,\n.TeamBoardPane_tabBadge {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  flex: none;\n  min-width: 16px;\n  height: 16px;\n  padding: 0 5px;\n  border-radius: 999px;\n  corner-shape: round;\n  font-size: 10px;\n  font-weight: 600;\n  line-height: 1;\n  font-variant-numeric: tabular-nums;\n  background: var(--dsw-alias-bg-module-platform);\n  color: var(--dsw-alias-label-secondary);\n}\n.TeamBoardPane_shortcutBadge[data-tone=info],\n.TeamBoardPane_tabBadge[data-tone=info] {\n  background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 14%, transparent);\n  color: var(--dsw-alias-state-business-primary);\n}\n.TeamBoardPane_shortcutBadge[data-tone=success],\n.TeamBoardPane_tabBadge[data-tone=success] {\n  background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 14%, transparent);\n  color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 72%, #000);\n}\nbody[data-ds-dark-theme] .TeamBoardPane_shortcutBadge[data-tone=success],\nbody[data-ds-dark-theme] .TeamBoardPane_tabBadge[data-tone=success] {\n  color: var(--dsw-alias-state-success-secondary);\n}\n.TeamBoardPane_root {\n  --tb-canvas: var(--dsw-specific-sidebar-fill, #f9fafb);\n  --tb-surface: var(--dsw-alias-bg-layer-1);\n  --tb-surface-elevated: var(--dsw-alias-bg-layer-1);\n  --tb-surface-subtle: var(--dsw-alias-bg-module-platform);\n  --tb-stage-bg: var(--dsw-static-neutral-bluish-75, #f1f3f5);\n  --tb-stage-grid: rgba(15, 17, 21, 0.045);\n  --tb-card-shadow: 0 0 0 0.5px var(--dsw-alias-border-l2), 0 1px 2px rgba(15, 17, 21, 0.035);\n  --tb-card-hover-shadow: 0 0 0 0.5px var(--dsw-alias-border-l3), 0 2px 6px rgba(15, 17, 21, 0.06);\n  --tb-segment-active-bg: var(--dsw-alias-bg-layer-1);\n  --tb-segment-active-shadow: 0 0 0 0.5px var(--dsw-alias-border-l2), 0 1px 3px rgba(15, 17, 21, 0.08);\n  --tb-accent: var(--dsw-alias-state-business-primary);\n  --tb-accent-soft: color-mix(in srgb, var(--dsw-alias-state-business-primary) 11%, transparent);\n  --tb-accent-border: color-mix(in srgb, var(--dsw-alias-state-business-primary) 32%, transparent);\n  --tb-success-ink: color-mix(in srgb, var(--dsw-alias-state-success-primary) 72%, #000);\n  --tb-success-soft: color-mix(in srgb, var(--dsw-alias-state-success-primary) 11%, transparent);\n  --tb-warn-ink: var(--dsw-alias-state-warn-label);\n  --tb-warn-soft: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 13%, transparent);\n  --tb-danger-soft: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent);\n  --tb-done-soft: color-mix(in srgb, var(--dsw-alias-state-done-primary) 11%, transparent);\n  --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l1);\n  --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l1);\n  display: flex;\n  flex-direction: column;\n  width: 100%;\n  height: 100%;\n  min-width: 0;\n  min-height: 0;\n  overflow: hidden;\n  background: var(--dsw-alias-bg-base);\n  color: var(--dsw-alias-label-primary);\n  color-scheme: light;\n  font-family: var(--dsw-font-family);\n  font-size: 12px;\n  line-height: 1.5;\n  overflow-wrap: break-word;\n  -webkit-font-smoothing: antialiased;\n}\nbody[data-ds-dark-theme] .TeamBoardPane_root {\n  color-scheme: dark;\n  --tb-canvas: var(--dsw-alias-bg-base);\n  --tb-surface: var(--dsw-alias-bg-layer-1);\n  --tb-surface-elevated: var(--dsw-alias-bg-layer-2);\n  --tb-surface-subtle: var(--dsw-alias-bg-layer-2);\n  --tb-stage-bg: var(--dsw-static-neutral-bluish-900, #1b1b1c);\n  --tb-stage-grid: rgba(255, 255, 255, 0.035);\n  --tb-card-shadow: 0 0 0 0.5px var(--dsw-alias-border-l2);\n  --tb-card-hover-shadow: 0 0 0 0.5px var(--dsw-alias-border-l3), 0 3px 10px rgba(0, 0, 0, 0.22);\n  --tb-segment-active-bg: var(--dsw-alias-bg-layer-2);\n  --tb-segment-active-shadow: 0 0 0 0.5px var(--dsw-alias-border-l3), 0 1px 3px rgba(0, 0, 0, 0.28);\n  --tb-success-ink: var(--dsw-alias-state-success-secondary);\n  --tb-warn-ink: var(--dsw-alias-state-warn-secondary);\n}\n.TeamBoardPane_root [hidden],\n.TeamBoardPane_root[hidden] {\n  display: none !important;\n}\n.TeamBoardPane_root :is(h2, h3, h4, p, pre, ol, ul) {\n  margin: 0;\n}\n.TeamBoardPane_srOnly {\n  position: absolute;\n  width: 1px;\n  height: 1px;\n  padding: 0;\n  margin: -1px;\n  overflow: hidden;\n  clip: rect(0, 0, 0, 0);\n  white-space: nowrap;\n  border: 0;\n}\n.TeamBoardPane_root :is(button, input, select, textarea, .TeamBoardPane_posts):focus-visible {\n  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));\n  outline-offset: 1px;\n}\n.TeamBoardPane_root .TeamBoardPane_posts:focus-visible {\n  outline-offset: -2px;\n}\n.TeamBoardPane_spin {\n  animation: TeamBoardPane_tb-spin 0.9s linear infinite;\n}\n@keyframes TeamBoardPane_tb-spin {\n  to {\n    transform: rotate(360deg);\n  }\n}\n@keyframes TeamBoardPane_tb-pulse {\n  0%, 100% {\n    box-shadow: 0 0 0 0 color-mix(in srgb, currentColor 42%, transparent);\n  }\n  50% {\n    box-shadow: 0 0 0 4px color-mix(in srgb, currentColor 0%, transparent);\n  }\n}\n@media (prefers-reduced-motion: reduce) {\n  .TeamBoardPane_spin,\n  .TeamBoardPane_dot[data-pulse],\n  .TeamBoardPane_memberDot[data-pulse] {\n    animation: none !important;\n  }\n}\n.TeamBoardPane_topBar {\n  flex: none;\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  min-height: 42px;\n  padding: 6px 12px;\n  background: var(--dsw-alias-bg-base);\n  border-bottom: 0.5px solid var(--dsw-alias-border-l2);\n}\n.TeamBoardPane_topBarTitle {\n  display: inline-flex;\n  align-items: center;\n  gap: 6px;\n  min-width: 0;\n  color: var(--dsw-alias-label-primary);\n}\n.TeamBoardPane_topBarTitle h2 {\n  font-size: 13px;\n  font-weight: 600;\n  line-height: 20px;\n}\n.TeamBoardPane_topBarTitle svg {\n  color: var(--dsw-alias-label-tertiary);\n}\n.TeamBoardPane_segmented {\n  display: inline-flex;\n  align-items: center;\n  gap: 2px;\n  min-width: 0;\n  padding: 3px;\n  border-radius: 9px;\n  background: var(--dsw-alias-interactive-bg-hover);\n}\n.TeamBoardPane_segment {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  gap: 5px;\n  height: 26px;\n  padding: 0 10px;\n  border: 0;\n  border-radius: 6px;\n  background: transparent;\n  color: var(--dsw-alias-label-secondary);\n  font: inherit;\n  font-size: 12px;\n  font-weight: 500;\n  line-height: 18px;\n  white-space: nowrap;\n  cursor: pointer;\n  transition:\n    color 120ms ease,\n    background-color 140ms ease,\n    box-shadow 140ms ease;\n}\n.TeamBoardPane_segment svg {\n  flex: none;\n  opacity: 0.78;\n}\n.TeamBoardPane_segment[aria-pressed=true] {\n  background: var(--tb-segment-active-bg);\n  color: var(--dsw-alias-label-primary);\n  box-shadow: var(--tb-segment-active-shadow);\n}\n.TeamBoardPane_segment[aria-pressed=true] svg {\n  opacity: 1;\n}\n@media (hover: hover) {\n  .TeamBoardPane_segment:hover:not([aria-pressed=true]) {\n    color: var(--dsw-alias-label-primary);\n  }\n}\n.TeamBoardPane_segmentCount,\n.TeamBoardPane_segmentUnread {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  min-width: 16px;\n  height: 16px;\n  padding: 0 5px;\n  border-radius: 999px;\n  corner-shape: round;\n  font-size: 10px;\n  font-weight: 600;\n  line-height: 1;\n  font-variant-numeric: tabular-nums;\n}\n.TeamBoardPane_segmentCount {\n  background: var(--dsw-alias-interactive-bg-hover);\n  color: var(--dsw-alias-label-tertiary);\n}\n.TeamBoardPane_segment[aria-pressed=true] .TeamBoardPane_segmentCount {\n  color: var(--dsw-alias-label-secondary);\n}\n.TeamBoardPane_segmentUnread {\n  background: var(--tb-accent);\n  color: #ffffff;\n}\nbody[data-ds-dark-theme] .TeamBoardPane_segmentUnread {\n  color: #0f1115;\n}\n.TeamBoardPane_iconButton {\n  display: inline-flex;\n  flex: none;\n  align-items: center;\n  justify-content: center;\n  width: 28px;\n  height: 28px;\n  padding: 0;\n  border: 0;\n  border-radius: 7px;\n  background: transparent;\n  color: var(--dsw-alias-label-tertiary);\n  cursor: pointer;\n  transition: color 120ms ease, background-color 120ms ease;\n}\n@media (hover: hover) {\n  .TeamBoardPane_iconButton:hover:not(:disabled) {\n    color: var(--dsw-alias-label-primary);\n    background: var(--dsw-alias-interactive-bg-hover);\n  }\n}\n.TeamBoardPane_primaryButton,\n.TeamBoardPane_outlineButton,\n.TeamBoardPane_accentOutlineButton,\n.TeamBoardPane_subtleButton,\n.TeamBoardPane_ghostButton,\n.TeamBoardPane_dangerButton {\n  box-sizing: border-box;\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  gap: 5px;\n  min-height: 26px;\n  padding: 3px 10px;\n  border: 0;\n  border-radius: 7px;\n  font: inherit;\n  font-size: 11.5px;\n  font-weight: 500;\n  line-height: 16px;\n  white-space: nowrap;\n  cursor: pointer;\n  transition:\n    background-color 120ms ease,\n    color 120ms ease,\n    box-shadow 120ms ease,\n    opacity 120ms ease;\n}\n.TeamBoardPane_primaryButton {\n  min-height: 28px;\n  padding: 4px 12px;\n  border-radius: 8px;\n  background: var(--dsw-alias-button-primary-fill);\n  color: var(--dsw-alias-label-primary-foreground);\n  font-size: 12px;\n}\n@media (hover: hover) {\n  .TeamBoardPane_primaryButton:hover:not(:disabled) {\n    background: var(--dsw-alias-button-primary-hover);\n  }\n}\n.TeamBoardPane_outlineButton {\n  background: var(--tb-surface);\n  color: var(--dsw-alias-label-primary);\n  box-shadow: inset 0 0 0 0.5px var(--dsw-alias-border-l3);\n}\n@media (hover: hover) {\n  .TeamBoardPane_outlineButton:hover:not(:disabled) {\n    background: var(--dsw-alias-interactive-bg-hover);\n  }\n}\n.TeamBoardPane_accentOutlineButton {\n  min-height: 28px;\n  padding: 4px 11px;\n  border-radius: 8px;\n  background: var(--tb-accent-soft);\n  color: var(--tb-accent);\n  box-shadow: inset 0 0 0 0.5px var(--tb-accent-border);\n  font-size: 12px;\n}\n@media (hover: hover) {\n  .TeamBoardPane_accentOutlineButton:hover:not(:disabled) {\n    background: color-mix(in srgb, var(--tb-accent) 18%, transparent);\n  }\n}\n.TeamBoardPane_subtleButton {\n  background: var(--tb-surface-subtle);\n  color: var(--dsw-alias-label-primary);\n}\n@media (hover: hover) {\n  .TeamBoardPane_subtleButton:hover:not(:disabled) {\n    background: var(--dsw-alias-interactive-bg-active);\n  }\n}\n.TeamBoardPane_ghostButton {\n  background: transparent;\n  color: var(--dsw-alias-label-secondary);\n}\n@media (hover: hover) {\n  .TeamBoardPane_ghostButton:hover:not(:disabled) {\n    background: var(--dsw-alias-interactive-bg-hover);\n    color: var(--dsw-alias-label-primary);\n  }\n}\n.TeamBoardPane_dangerButton {\n  margin-inline-start: auto;\n  background: transparent;\n  color: var(--dsw-alias-state-error-primary);\n}\n@media (hover: hover) {\n  .TeamBoardPane_dangerButton:hover:not(:disabled) {\n    background: var(--dsw-alias-interactive-bg-hover-danger);\n  }\n}\n.TeamBoardPane_root :is(button, input, select, textarea):disabled {\n  cursor: not-allowed;\n  opacity: 0.45;\n}\n.TeamBoardPane_notice,\n.TeamBoardPane_errorNotice {\n  flex: none;\n  display: flex;\n  align-items: center;\n  gap: 7px;\n  padding: 7px 14px;\n  border-bottom: 0.5px solid var(--dsw-alias-border-l2);\n  background: var(--dsw-alias-bg-module-platform);\n  color: var(--dsw-alias-label-secondary);\n  font-size: 11.5px;\n  line-height: 17px;\n}\n.TeamBoardPane_errorNotice {\n  background: var(--tb-danger-soft);\n  color: var(--dsw-alias-state-error-primary);\n}\n.TeamBoardPane_noticeIcon {\n  flex: none;\n}\n.TeamBoardPane_emptyWrap {\n  flex: 1 1 0;\n  display: grid;\n  place-items: center;\n  padding: 24px 16px;\n  background: var(--tb-canvas);\n}\n.TeamBoardPane_empty {\n  display: flex;\n  flex-direction: column;\n  align-items: center;\n  gap: 8px;\n  max-width: 300px;\n  padding: 28px 22px;\n  border-radius: 12px;\n  background: var(--tb-surface);\n  box-shadow: var(--tb-card-shadow);\n  text-align: center;\n}\n.TeamBoardPane_emptyIcon {\n  display: grid;\n  place-items: center;\n  width: 40px;\n  height: 40px;\n  margin-bottom: 2px;\n  border-radius: 10px;\n  background: var(--tb-surface-subtle);\n  color: var(--dsw-alias-label-tertiary);\n}\n.TeamBoardPane_empty strong {\n  font-size: 13px;\n  font-weight: 600;\n  color: var(--dsw-alias-label-primary);\n}\n.TeamBoardPane_empty p {\n  font-size: 12px;\n  line-height: 1.55;\n  color: var(--dsw-alias-label-secondary);\n}\n.TeamBoardPane_emptyInline {\n  color: var(--dsw-alias-label-tertiary);\n  font-size: 12px;\n  line-height: 1.5;\n}\n.TeamBoardPane_overview,\n.TeamBoardPane_discussion {\n  flex: 1 1 0;\n  min-width: 0;\n  min-height: 0;\n}\n.TeamBoardPane_overview {\n  container-type: inline-size;\n  display: flex;\n  flex-direction: column;\n  gap: 18px;\n  padding: 14px;\n  overflow-x: hidden;\n  overflow-y: auto;\n  background: var(--tb-canvas);\n}\n.TeamBoardPane_discussion {\n  display: grid;\n  grid-template-rows: auto minmax(0, 1fr) auto;\n  background: var(--tb-canvas);\n}\n.TeamBoardPane_section {\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n  min-width: 0;\n}\n.TeamBoardPane_sectionHeader {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  min-width: 0;\n  padding: 0 2px;\n}\n.TeamBoardPane_sectionTitle {\n  display: inline-flex;\n  align-items: center;\n  gap: 6px;\n  min-width: 0;\n}\n.TeamBoardPane_sectionHeader h3,\n.TeamBoardPane_heroEyebrow h3,\n.TeamBoardPane_lightboxHeader h3 {\n  font-size: 12.5px;\n  font-weight: 600;\n  line-height: 18px;\n  color: var(--dsw-alias-label-primary);\n  letter-spacing: -0.005em;\n}\n.TeamBoardPane_sectionIcon {\n  flex: none;\n  color: var(--dsw-alias-label-tertiary);\n}\n.TeamBoardPane_accentIcon {\n  flex: none;\n  color: var(--tb-accent);\n}\n.TeamBoardPane_sectionCount,\n.TeamBoardPane_filterCount {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  min-width: 18px;\n  height: 18px;\n  padding: 0 5px;\n  border-radius: 999px;\n  corner-shape: round;\n  background: var(--dsw-alias-interactive-bg-hover);\n  color: var(--dsw-alias-label-tertiary);\n  font-size: 10.5px;\n  font-weight: 500;\n  font-variant-numeric: tabular-nums;\n}\n.TeamBoardPane_filterCount {\n  margin-inline-start: auto;\n}\n.TeamBoardPane_hero {\n  position: relative;\n  display: flex;\n  flex-direction: column;\n  gap: 10px;\n  min-width: 0;\n  padding: 14px 15px;\n  border-radius: 12px;\n  background:\n    linear-gradient(\n      180deg,\n      color-mix(in srgb, var(--tb-accent) 4%, var(--tb-surface)) 0%,\n      var(--tb-surface) 52%);\n  box-shadow: var(--tb-card-shadow);\n}\n.TeamBoardPane_heroHeader {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  min-width: 0;\n}\n.TeamBoardPane_heroEyebrow {\n  display: inline-flex;\n  align-items: center;\n  gap: 6px;\n  min-width: 0;\n}\n.TeamBoardPane_published {\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n  min-width: 0;\n}\n.TeamBoardPane_publishedConflict {\n  display: flex;\n  flex-direction: column;\n  gap: 5px;\n  padding: 10px 12px;\n  border-radius: 8px;\n  border-inline-start: 2.5px solid var(--dsw-alias-state-warn-primary);\n  background: var(--tb-warn-soft);\n}\n.TeamBoardPane_publishedHeading {\n  font-size: 11px;\n  font-weight: 600;\n  color: var(--tb-warn-ink);\n  letter-spacing: 0.01em;\n}\n.TeamBoardPane_heroTitle {\n  font-size: 14.5px;\n  font-weight: 600;\n  line-height: 1.38;\n  color: var(--dsw-alias-label-primary);\n  letter-spacing: -0.01em;\n}\n.TeamBoardPane_heroGoal {\n  font-size: 12px;\n  line-height: 1.62;\n  color: var(--dsw-alias-label-secondary);\n  white-space: pre-wrap;\n}\n.TeamBoardPane_heroMeta {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  padding-top: 2px;\n}\n.TeamBoardPane_editForm {\n  display: flex;\n  flex-direction: column;\n  gap: 10px;\n  min-width: 0;\n}\n.TeamBoardPane_field {\n  display: flex;\n  flex-direction: column;\n  gap: 5px;\n  min-width: 0;\n}\n.TeamBoardPane_fieldLabel {\n  font-size: 11px;\n  font-weight: 500;\n  color: var(--dsw-alias-label-secondary);\n}\n.TeamBoardPane_input,\n.TeamBoardPane_textarea {\n  box-sizing: border-box;\n  width: 100%;\n  min-width: 0;\n  padding: 7px 10px;\n  border: 0.5px solid var(--dsw-alias-border-l3);\n  border-radius: 8px;\n  background: var(--dsw-specific-input-major);\n  color: var(--dsw-alias-label-primary);\n  font: inherit;\n  font-size: 12px;\n  line-height: 1.5;\n  transition: border-color 120ms ease, box-shadow 120ms ease;\n}\n.TeamBoardPane_textarea {\n  resize: vertical;\n  min-height: 76px;\n}\n.TeamBoardPane_input:focus,\n.TeamBoardPane_textarea:focus {\n  outline: none;\n  border-color: var(--tb-accent);\n  box-shadow: 0 0 0 2.5px color-mix(in srgb, var(--tb-accent) 18%, transparent);\n}\n.TeamBoardPane_conflictBanner,\n.TeamBoardPane_errorBanner {\n  display: flex;\n  align-items: flex-start;\n  gap: 6px;\n  padding: 8px 10px;\n  border-radius: 8px;\n  font-size: 11.5px;\n  line-height: 1.48;\n}\n.TeamBoardPane_conflictBanner {\n  background: var(--tb-warn-soft);\n  color: var(--tb-warn-ink);\n}\n.TeamBoardPane_errorBanner {\n  background: var(--tb-danger-soft);\n  color: var(--dsw-alias-state-error-primary);\n}\n.TeamBoardPane_formActions {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 6px;\n  padding-top: 2px;\n}\n.TeamBoardPane_visualCard {\n  display: flex;\n  flex-direction: column;\n  min-width: 0;\n  overflow: hidden;\n  border-radius: 12px;\n  background: var(--tb-surface);\n  box-shadow: var(--tb-card-shadow);\n}\n.TeamBoardPane_imageMain {\n  position: relative;\n  display: block;\n  width: 100%;\n  aspect-ratio: 16 / 10;\n  max-height: clamp(180px, 56cqi, 310px);\n  min-height: 150px;\n  padding: 8px;\n  border: 0;\n  background-color: var(--tb-stage-bg);\n  background-image: radial-gradient(var(--tb-stage-grid) 1px, transparent 1px);\n  background-size: 14px 14px;\n  cursor: zoom-in;\n  overflow: hidden;\n}\n.TeamBoardPane_imageMain .TeamBoardPane_imageSurface {\n  border-radius: 6px;\n}\n.TeamBoardPane_imageMain .TeamBoardPane_imageSurface img {\n  width: auto;\n  height: auto;\n  max-width: 100%;\n  max-height: 100%;\n  border-radius: 6px;\n  box-shadow: 0 0 0 0.5px var(--dsw-alias-border-l2);\n}\n.TeamBoardPane_zoomBadge {\n  position: absolute;\n  right: 10px;\n  bottom: 10px;\n  display: grid;\n  place-items: center;\n  width: 26px;\n  height: 26px;\n  border-radius: 7px;\n  background: rgba(15, 17, 21, 0.68);\n  color: #ffffff;\n  opacity: 0;\n  transform: translateY(2px);\n  transition: opacity 150ms ease, transform 150ms ease;\n  pointer-events: none;\n  backdrop-filter: blur(6px);\n}\n@media (hover: hover) {\n  .TeamBoardPane_imageMain:hover .TeamBoardPane_zoomBadge {\n    opacity: 1;\n    transform: translateY(0);\n  }\n}\n.TeamBoardPane_visualFooter {\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n  padding: 10px 12px 11px;\n  border-top: 0.5px solid var(--dsw-alias-border-l1);\n}\n.TeamBoardPane_imageDetails {\n  display: flex;\n  flex-direction: column;\n  gap: 5px;\n  min-width: 0;\n}\n.TeamBoardPane_imageCaption {\n  font-size: 12px;\n  font-weight: 500;\n  line-height: 1.45;\n  color: var(--dsw-alias-label-primary);\n  white-space: pre-wrap;\n}\n.TeamBoardPane_imageMetaRow {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 6px;\n  min-width: 0;\n}\n.TeamBoardPane_imageCounter {\n  margin-inline-start: auto;\n  padding: 1px 7px;\n  border-radius: 999px;\n  corner-shape: round;\n  background: var(--dsw-alias-interactive-bg-hover);\n  color: var(--dsw-alias-label-secondary);\n  font-size: 10.5px;\n  font-weight: 500;\n  font-variant-numeric: tabular-nums;\n}\n.TeamBoardPane_imageStrip,\n.TeamBoardPane_postImageStrip {\n  display: flex;\n  gap: 8px;\n  overflow-x: auto;\n  padding: 3px 3px 4px;\n}\n.TeamBoardPane_imageStrip {\n  padding-top: 9px;\n  border-top: 0.5px solid var(--dsw-alias-border-l1);\n}\n.TeamBoardPane_imageThumb {\n  flex: 0 0 82px;\n  height: 52px;\n  padding: 0;\n  border: 0;\n  border-radius: 7px;\n  overflow: hidden;\n  background: var(--tb-stage-bg);\n  box-shadow: 0 0 0 0.5px var(--dsw-alias-border-l2);\n  opacity: 0.72;\n  cursor: pointer;\n  transition:\n    opacity 120ms ease,\n    box-shadow 140ms ease,\n    transform 120ms ease;\n}\n.TeamBoardPane_postImageStrip .TeamBoardPane_imageThumb {\n  opacity: 0.94;\n}\n.TeamBoardPane_imageThumb[aria-pressed=true] {\n  opacity: 1;\n  box-shadow: 0 0 0 2px var(--tb-accent);\n}\n@media (hover: hover) {\n  .TeamBoardPane_imageThumb:hover {\n    opacity: 1;\n  }\n  .TeamBoardPane_imageThumb:hover:not([aria-pressed=true]) {\n    box-shadow: 0 0 0 1px var(--dsw-alias-border-l4);\n  }\n}\n.TeamBoardPane_imageSurface {\n  display: grid;\n  place-items: center;\n  width: 100%;\n  height: 100%;\n  min-width: 0;\n  min-height: 0;\n  overflow: hidden;\n}\n.TeamBoardPane_imageSurface img {\n  display: block;\n  width: 100%;\n  height: 100%;\n  min-height: 0;\n  object-fit: contain;\n}\n.TeamBoardPane_imageThumb .TeamBoardPane_imageSurface img {\n  object-fit: cover;\n}\n.TeamBoardPane_imageStatus {\n  padding: 6px;\n  color: var(--dsw-alias-label-tertiary);\n  text-align: center;\n  font-size: 11px;\n}\n.TeamBoardPane_lightbox {\n  box-sizing: border-box;\n  width: min(100vw, 100%);\n  height: min(100dvh, 100%);\n  max-width: none;\n  max-height: none;\n  margin: 0;\n  padding: clamp(12px, 3vw, 28px);\n  border: 0;\n  background: var(--dsw-alias-bg-mask-photo, rgba(0, 0, 0, 0.86));\n  backdrop-filter: blur(10px);\n  color: var(--dsw-alias-label-primary);\n}\n.TeamBoardPane_lightbox[open] {\n  display: grid;\n  place-items: center;\n}\n.TeamBoardPane_lightbox::backdrop {\n  background: rgba(0, 0, 0, 0.72);\n}\n.TeamBoardPane_lightboxInner {\n  box-sizing: border-box;\n  display: grid;\n  grid-template-rows: auto minmax(0, 1fr) auto;\n  height: auto;\n  max-height: 100%;\n  width: min(100%, 72rem);\n  margin-inline: auto;\n  overflow: hidden;\n  border-radius: 14px;\n  background: var(--dsw-alias-bg-base);\n  box-shadow: var(--dsw-elevation-prominent);\n}\n.TeamBoardPane_lightboxHeader {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 10px;\n  padding: 10px 14px;\n  border-bottom: 0.5px solid var(--dsw-alias-border-l2);\n  background: var(--dsw-alias-bg-base);\n}\n.TeamBoardPane_lightboxClose {\n  display: grid;\n  place-items: center;\n  width: 28px;\n  height: 28px;\n  padding: 0;\n  border: 0;\n  border-radius: 999px;\n  corner-shape: round;\n  background: var(--dsw-alias-interactive-bg-hover);\n  color: var(--dsw-alias-label-secondary);\n  cursor: pointer;\n  transition: background-color 120ms ease, color 120ms ease;\n}\n@media (hover: hover) {\n  .TeamBoardPane_lightboxClose:hover {\n    background: var(--dsw-alias-interactive-bg-active);\n    color: var(--dsw-alias-label-primary);\n  }\n}\n.TeamBoardPane_lightboxStage {\n  display: grid;\n  place-items: center;\n  min-width: 0;\n  min-height: 0;\n  padding: 18px;\n  overflow: hidden;\n  background-color: var(--tb-stage-bg);\n  background-image: radial-gradient(var(--tb-stage-grid) 1px, transparent 1px);\n  background-size: 16px 16px;\n}\n.TeamBoardPane_lightboxStage .TeamBoardPane_imageSurface {\n  overflow: visible;\n}\n.TeamBoardPane_lightboxStage .TeamBoardPane_imageSurface img {\n  width: auto;\n  height: auto;\n  max-width: 100%;\n  max-height: min(68dvh, calc(100dvh - 180px));\n  border-radius: 8px;\n  filter: none;\n  box-shadow: 0 0 0 0.5px var(--dsw-alias-border-l2), 0 12px 30px rgba(0, 0, 0, 0.22);\n}\n.TeamBoardPane_lightboxFooter {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  justify-content: space-between;\n  gap: 10px 16px;\n  padding: 11px 14px;\n  border-top: 0.5px solid var(--dsw-alias-border-l2);\n  background: var(--dsw-alias-bg-base);\n}\n.TeamBoardPane_lightboxFooter .TeamBoardPane_imageDetails {\n  flex: 1 1 220px;\n}\n.TeamBoardPane_lightboxNav {\n  display: inline-flex;\n  align-items: center;\n  gap: 6px;\n  flex: none;\n}\n.TeamBoardPane_progressCard {\n  display: grid;\n  grid-template-columns: repeat(auto-fit, minmax(min(100%, 200px), 1fr));\n  gap: 12px 16px;\n  padding: 12px 14px;\n  border-radius: 10px;\n  background: var(--tb-surface);\n  box-shadow: var(--tb-card-shadow);\n}\n.TeamBoardPane_progressItem {\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n  min-width: 0;\n}\n.TeamBoardPane_progressHeader {\n  display: flex;\n  align-items: baseline;\n  justify-content: space-between;\n  gap: 8px;\n}\n.TeamBoardPane_progressLabel {\n  font-size: 11.5px;\n  font-weight: 500;\n  color: var(--dsw-alias-label-secondary);\n}\n.TeamBoardPane_progressPct {\n  font-size: 11px;\n  font-weight: 600;\n  font-variant-numeric: tabular-nums;\n  color: var(--dsw-alias-label-primary);\n}\n.TeamBoardPane_progressBar {\n  -webkit-appearance: none;\n  appearance: none;\n  display: block;\n  width: 100%;\n  height: 6px;\n  border: 0;\n  border-radius: 999px;\n  corner-shape: round;\n  overflow: hidden;\n  background: var(--dsw-alias-interactive-bg-hover);\n}\n.TeamBoardPane_progressBar::-webkit-progress-bar {\n  background: var(--dsw-alias-interactive-bg-hover);\n  border-radius: 999px;\n}\n.TeamBoardPane_progressBar::-webkit-progress-value {\n  background: var(--tb-accent);\n  border-radius: 999px;\n  transition: width 220ms ease;\n}\n.TeamBoardPane_progressBar[data-complete]::-webkit-progress-value {\n  background: var(--dsw-alias-state-success-primary);\n}\n.TeamBoardPane_progressBar::-moz-progress-bar {\n  background: var(--tb-accent);\n  border-radius: 999px;\n}\n.TeamBoardPane_progressBar[data-complete]::-moz-progress-bar {\n  background: var(--dsw-alias-state-success-primary);\n}\n.TeamBoardPane_groupGrid {\n  display: grid;\n  grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr));\n  gap: 8px;\n}\n.TeamBoardPane_memberGrid {\n  display: grid;\n  grid-template-columns: repeat(auto-fit, minmax(min(100%, 270px), 1fr));\n  gap: 8px;\n}\n.TeamBoardPane_list {\n  display: flex;\n  flex-direction: column;\n  gap: 7px;\n  padding: 0;\n  list-style: none;\n  min-width: 0;\n}\n.TeamBoardPane_card,\n.TeamBoardPane_taskCard,\n.TeamBoardPane_memberCard {\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n  min-width: 0;\n  padding: 11px 12px;\n  border-radius: 10px;\n  background: var(--tb-surface);\n  box-shadow: var(--tb-card-shadow);\n  transition: box-shadow 140ms ease;\n}\n.TeamBoardPane_cardHeader {\n  display: flex;\n  align-items: flex-start;\n  justify-content: space-between;\n  gap: 8px;\n  min-width: 0;\n}\n.TeamBoardPane_cardTitle,\n.TeamBoardPane_taskSubject,\n.TeamBoardPane_memberHandle {\n  font-size: 12.5px;\n  font-weight: 600;\n  line-height: 18px;\n  color: var(--dsw-alias-label-primary);\n  min-width: 0;\n}\n.TeamBoardPane_cardBody {\n  font-size: 12px;\n  line-height: 1.52;\n  color: var(--dsw-alias-label-secondary);\n  white-space: pre-wrap;\n}\n.TeamBoardPane_cardMeta {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 6px 8px;\n  padding-top: 2px;\n  min-width: 0;\n}\n.TeamBoardPane_card > .TeamBoardPane_cardMeta {\n  margin-top: auto;\n  padding-top: 4px;\n}\n.TeamBoardPane_metaChip,\n.TeamBoardPane_metaText {\n  font-size: 11px;\n  line-height: 16px;\n  color: var(--dsw-alias-label-tertiary);\n}\n.TeamBoardPane_monoTag {\n  padding: 1px 6px;\n  border-radius: 5px;\n  background: var(--tb-surface-subtle);\n  color: var(--dsw-alias-label-secondary);\n  font-family: var(--ds-font-family-code);\n  font-size: 10.5px;\n  line-height: 15px;\n}\n.TeamBoardPane_time {\n  font-size: 11px;\n  line-height: 16px;\n  color: var(--dsw-alias-label-caption);\n  font-variant-numeric: tabular-nums;\n  white-space: nowrap;\n}\n.TeamBoardPane_cardMeta .TeamBoardPane_time {\n  margin-inline-start: auto;\n}\n.TeamBoardPane_dot,\n.TeamBoardPane_memberDot {\n  display: inline-block;\n  flex: none;\n  border-radius: 50%;\n  corner-shape: round;\n  background: currentColor;\n  color: var(--dsw-alias-state-idle-primary);\n}\n.TeamBoardPane_dot {\n  width: 6px;\n  height: 6px;\n}\n.TeamBoardPane_memberDot {\n  width: 7px;\n  height: 7px;\n}\n.TeamBoardPane_dot[data-tone=success],\n.TeamBoardPane_memberDot[data-tone=success] {\n  color: var(--dsw-alias-state-success-primary);\n}\n.TeamBoardPane_dot[data-tone=info],\n.TeamBoardPane_memberDot[data-tone=info] {\n  color: var(--tb-accent);\n}\n.TeamBoardPane_dot[data-tone=warn],\n.TeamBoardPane_memberDot[data-tone=warn] {\n  color: var(--dsw-alias-state-warn-primary);\n}\n.TeamBoardPane_dot[data-tone=danger],\n.TeamBoardPane_memberDot[data-tone=danger] {\n  color: var(--dsw-alias-state-error-primary);\n}\n.TeamBoardPane_dot[data-pulse],\n.TeamBoardPane_memberDot[data-pulse] {\n  animation: TeamBoardPane_tb-pulse 1.8s ease-in-out infinite;\n}\n.TeamBoardPane_badge {\n  display: inline-flex;\n  align-items: center;\n  gap: 5px;\n  flex: none;\n  max-width: 100%;\n  padding: 1.5px 7px;\n  border-radius: 999px;\n  corner-shape: round;\n  background: var(--tb-surface-subtle);\n  color: var(--dsw-alias-label-secondary);\n  font-size: 10.5px;\n  font-weight: 500;\n  line-height: 16px;\n  font-variant-numeric: tabular-nums;\n  white-space: nowrap;\n}\n.TeamBoardPane_badge[data-tone=success] {\n  background: var(--tb-success-soft);\n  color: var(--tb-success-ink);\n}\n.TeamBoardPane_badge[data-tone=info],\n.TeamBoardPane_badge[data-tone=user] {\n  background: var(--tb-accent-soft);\n  color: var(--tb-accent);\n}\n.TeamBoardPane_badge[data-tone=warn] {\n  background: var(--tb-warn-soft);\n  color: var(--tb-warn-ink);\n}\n.TeamBoardPane_badge[data-tone=danger] {\n  background: var(--tb-danger-soft);\n  color: var(--dsw-alias-state-error-primary);\n}\n.TeamBoardPane_badge[data-tone=done] {\n  background: var(--tb-done-soft);\n  color: var(--dsw-alias-state-done-primary);\n}\n.TeamBoardPane_taskSubjectRow {\n  display: flex;\n  align-items: center;\n  gap: 7px;\n  min-width: 0;\n}\n.TeamBoardPane_blockedRow {\n  font-size: 11px;\n  line-height: 16px;\n  color: var(--tb-warn-ink);\n}\n.TeamBoardPane_selectWrap {\n  display: inline-flex;\n  align-items: center;\n  gap: 6px;\n  min-width: 0;\n}\n.TeamBoardPane_selectLabel {\n  font-size: 11px;\n  color: var(--dsw-alias-label-tertiary);\n  white-space: nowrap;\n}\n.TeamBoardPane_selectControl {\n  position: relative;\n  display: inline-flex;\n  align-items: center;\n  min-width: 0;\n}\n.TeamBoardPane_selectChevron {\n  position: absolute;\n  right: 7px;\n  pointer-events: none;\n  color: var(--dsw-alias-label-tertiary);\n}\n.TeamBoardPane_select {\n  -webkit-appearance: none;\n  appearance: none;\n  box-sizing: border-box;\n  height: 26px;\n  max-width: 100%;\n  padding: 0 24px 0 9px;\n  border: 0.5px solid var(--dsw-alias-border-l3);\n  border-radius: 7px;\n  background: var(--dsw-specific-input-major);\n  color: var(--dsw-alias-label-primary);\n  font: inherit;\n  font-size: 11.5px;\n  line-height: 24px;\n  cursor: pointer;\n}\n@media (hover: hover) {\n  .TeamBoardPane_select:hover:not(:disabled) {\n    border-color: var(--dsw-alias-border-l4);\n  }\n}\n.TeamBoardPane_memberIdentity {\n  display: inline-flex;\n  align-items: center;\n  gap: 6px;\n  min-width: 0;\n  flex-wrap: wrap;\n}\n.TeamBoardPane_roleBadge {\n  padding: 1px 6px;\n  border-radius: 5px;\n  background: var(--tb-surface-subtle);\n  color: var(--dsw-alias-label-tertiary);\n  font-size: 10px;\n  font-weight: 500;\n  line-height: 15px;\n}\n.TeamBoardPane_roleBadge[data-role=lead] {\n  background: var(--tb-done-soft);\n  color: var(--dsw-alias-state-done-primary);\n}\n.TeamBoardPane_memberModel {\n  font-size: 11px;\n  line-height: 16px;\n  color: var(--dsw-alias-label-tertiary);\n}\n.TeamBoardPane_memberModel span {\n  font-family: var(--ds-font-family-code);\n  color: var(--dsw-alias-label-secondary);\n}\n.TeamBoardPane_memberDesc {\n  font-size: 11.5px;\n  line-height: 1.5;\n  color: var(--dsw-alias-label-secondary);\n}\n.TeamBoardPane_pendingTool {\n  display: inline-flex;\n  align-items: center;\n  flex-wrap: wrap;\n  gap: 5px;\n  align-self: flex-start;\n  padding: 3px 8px;\n  border-radius: 6px;\n  background: var(--tb-warn-soft);\n  color: var(--tb-warn-ink);\n  font-size: 11px;\n  line-height: 16px;\n}\n.TeamBoardPane_pendingTool code {\n  font-family: var(--ds-font-family-code);\n  font-size: 10.5px;\n  font-weight: 600;\n}\n.TeamBoardPane_memberActivity {\n  font-size: 11px;\n  line-height: 1.48;\n  color: var(--dsw-alias-label-tertiary);\n}\n.TeamBoardPane_memberActions {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 5px;\n  margin-top: auto;\n  padding-top: 8px;\n  border-top: 0.5px solid var(--dsw-alias-border-l1);\n}\n.TeamBoardPane_timeline {\n  display: flex;\n  flex-direction: column;\n  padding: 4px 2px 2px;\n  list-style: none;\n  min-width: 0;\n}\n.TeamBoardPane_timelineItem {\n  position: relative;\n  display: grid;\n  grid-template-columns: 14px minmax(0, 1fr);\n  gap: 10px;\n  padding-bottom: 14px;\n}\n.TeamBoardPane_timelineItem:last-child {\n  padding-bottom: 0;\n}\n.TeamBoardPane_timelineItem:not(:last-child)::before {\n  content: \"\";\n  position: absolute;\n  left: 6px;\n  top: 14px;\n  bottom: 0;\n  width: 1px;\n  background: var(--dsw-alias-border-l2);\n}\n.TeamBoardPane_timelineDot {\n  position: relative;\n  top: 5px;\n  left: 2.5px;\n  width: 8px;\n  height: 8px;\n  border-radius: 50%;\n  corner-shape: round;\n  background: var(--tb-surface);\n  box-shadow: 0 0 0 1.5px var(--dsw-alias-border-l4);\n}\n.TeamBoardPane_timelineDot[data-latest] {\n  background: var(--tb-accent);\n  box-shadow: 0 0 0 3px var(--tb-accent-soft);\n}\n.TeamBoardPane_timelineBody {\n  display: flex;\n  flex-direction: column;\n  gap: 4px;\n  min-width: 0;\n}\n.TeamBoardPane_timelineMeta {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 6px;\n  min-width: 0;\n}\n.TeamBoardPane_timelineMeta .TeamBoardPane_time {\n  margin-inline-start: auto;\n}\n.TeamBoardPane_timelineText {\n  font-size: 12px;\n  line-height: 1.52;\n  color: var(--dsw-alias-label-secondary);\n  white-space: pre-wrap;\n}\n.TeamBoardPane_filters {\n  flex: none;\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 8px 12px;\n  padding: 7px 14px;\n  border-bottom: 0.5px solid var(--dsw-alias-border-l2);\n  background: var(--dsw-alias-bg-base);\n}\n.TeamBoardPane_posts {\n  padding: 12px 14px;\n  overflow-x: hidden;\n  overflow-y: auto;\n  min-height: 0;\n}\n.TeamBoardPane_postList {\n  display: flex;\n  flex-direction: column;\n  gap: 10px;\n  padding: 0;\n  list-style: none;\n  min-width: 0;\n}\n.TeamBoardPane_postCard {\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n  min-width: 0;\n  padding: 11px 13px;\n  border-radius: 11px;\n  background: var(--tb-surface);\n  box-shadow: var(--tb-card-shadow);\n}\n.TeamBoardPane_postCard[data-kind=user] {\n  background: color-mix(in srgb, var(--tb-accent) 4%, var(--tb-surface));\n  box-shadow: 0 0 0 0.5px var(--tb-accent-border), 0 1px 2px rgba(15, 17, 21, 0.03);\n}\n.TeamBoardPane_postHeader {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  justify-content: space-between;\n  gap: 6px;\n  min-width: 0;\n}\n.TeamBoardPane_postAuthorRow {\n  display: inline-flex;\n  align-items: center;\n  flex-wrap: wrap;\n  gap: 6px;\n  min-width: 0;\n}\n.TeamBoardPane_avatar {\n  display: inline-grid;\n  place-items: center;\n  flex: none;\n  width: 21px;\n  height: 21px;\n  border-radius: 50%;\n  corner-shape: round;\n  font-size: 10.5px;\n  font-weight: 600;\n  line-height: 1;\n  background: var(--tb-surface-subtle);\n  color: var(--dsw-alias-label-secondary);\n}\n.TeamBoardPane_avatar[data-tone=user] {\n  background: var(--tb-accent);\n  color: #ffffff;\n}\nbody[data-ds-dark-theme] .TeamBoardPane_avatar[data-tone=user] {\n  color: #0f1115;\n}\n.TeamBoardPane_avatar[data-tone=lead] {\n  background: var(--tb-done-soft);\n  color: var(--dsw-alias-state-done-primary);\n}\n.TeamBoardPane_avatar[data-tone=a] {\n  background: var(--tb-accent-soft);\n  color: var(--tb-accent);\n}\n.TeamBoardPane_avatar[data-tone=b] {\n  background: var(--tb-success-soft);\n  color: var(--tb-success-ink);\n}\n.TeamBoardPane_avatar[data-tone=c] {\n  background: var(--tb-warn-soft);\n  color: var(--tb-warn-ink);\n}\n.TeamBoardPane_avatar[data-tone=d] {\n  background: var(--tb-danger-soft);\n  color: var(--dsw-alias-state-error-primary);\n}\n.TeamBoardPane_authorName {\n  font-size: 12px;\n  font-weight: 600;\n  line-height: 17px;\n  color: var(--dsw-alias-label-primary);\n}\n.TeamBoardPane_postSeq {\n  font-family: var(--ds-font-family-code);\n  font-size: 10.5px;\n  color: var(--dsw-alias-label-caption);\n  font-variant-numeric: tabular-nums;\n}\n.TeamBoardPane_postBody {\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n  font-size: 12.5px;\n  line-height: 1.58;\n  color: var(--dsw-alias-label-primary);\n  white-space: pre-wrap;\n  min-width: 0;\n}\n.TeamBoardPane_postBody pre {\n  padding: 9px 11px;\n  border: 0.5px solid var(--dsw-alias-border-l2);\n  border-radius: 8px;\n  background: var(--dsw-alias-markdown-code-block);\n  color: var(--dsw-alias-label-primary);\n  font-family: var(--ds-font-family-code);\n  font-size: 11px;\n  line-height: 1.55;\n  white-space: pre-wrap;\n  overflow-x: auto;\n}\n.TeamBoardPane_mention {\n  padding: 0.5px 4.5px;\n  border-radius: 4px;\n  background: var(--tb-accent-soft);\n  color: var(--tb-accent);\n  font-weight: 500;\n  text-decoration: none;\n}\n.TeamBoardPane_postFooter {\n  padding-top: 6px;\n  border-top: 0.5px solid var(--dsw-alias-border-l1);\n}\n.TeamBoardPane_deliveryList {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 5px;\n}\n.TeamBoardPane_deliveryChip {\n  display: inline-flex;\n  align-items: center;\n  padding: 1px 7px;\n  border-radius: 999px;\n  corner-shape: round;\n  background: var(--tb-surface-subtle);\n  color: var(--dsw-alias-label-tertiary);\n  font-size: 10.5px;\n  line-height: 16px;\n}\n.TeamBoardPane_deliveryChip[data-tone=delivered] {\n  background: var(--tb-success-soft);\n  color: var(--tb-success-ink);\n}\n.TeamBoardPane_deliveryChip[data-tone=warn] {\n  background: var(--tb-warn-soft);\n  color: var(--tb-warn-ink);\n}\n.TeamBoardPane_deliveryQuiet {\n  font-size: 10.5px;\n  line-height: 16px;\n  color: var(--dsw-alias-label-caption);\n}\n.TeamBoardPane_composerDock {\n  flex: none;\n  padding: 10px 12px 12px;\n  border-top: 0.5px solid var(--dsw-alias-border-l2);\n  background: var(--dsw-alias-bg-base);\n}\n.TeamBoardPane_composerBox {\n  display: flex;\n  flex-direction: column;\n  gap: 7px;\n  padding: 9px 10px 8px;\n  border-radius: 12px;\n  background: var(--dsw-specific-input-major);\n  --dsw-elevation-stroke-color: var(--dsw-alias-border-l3);\n  box-shadow: var(--dsw-elevation-soft);\n  transition: box-shadow 140ms ease;\n}\n.TeamBoardPane_composerBox:focus-within {\n  --dsw-elevation-stroke-color: var(--tb-accent);\n  box-shadow: 0 0 0 1px var(--tb-accent), 0 0 0 3px color-mix(in srgb, var(--tb-accent) 16%, transparent);\n}\n.TeamBoardPane_composerField {\n  display: block;\n  min-width: 0;\n}\n.TeamBoardPane_composerInput {\n  box-sizing: border-box;\n  display: block;\n  width: 100%;\n  min-height: 44px;\n  max-height: 128px;\n  padding: 2px;\n  border: 0;\n  background: transparent;\n  color: var(--dsw-alias-label-primary);\n  font: inherit;\n  font-size: 12.5px;\n  line-height: 1.5;\n  resize: none;\n  overflow-y: auto;\n}\n.TeamBoardPane_composerInput::placeholder {\n  color: var(--dsw-alias-label-caption);\n}\n.TeamBoardPane_composerInput:focus {\n  outline: none;\n}\n.TeamBoardPane_chipBar {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 5px;\n}\n.TeamBoardPane_chip {\n  display: inline-flex;\n  align-items: center;\n  height: 22px;\n  padding: 0 8px;\n  border: 0;\n  border-radius: 999px;\n  corner-shape: round;\n  background: var(--dsw-alias-interactive-bg-hover);\n  box-shadow: inset 0 0 0 0.5px var(--dsw-alias-border-l2);\n  color: var(--dsw-alias-label-secondary);\n  font: inherit;\n  font-size: 11px;\n  font-weight: 500;\n  line-height: 1;\n  cursor: pointer;\n  transition:\n    background-color 120ms ease,\n    color 120ms ease,\n    box-shadow 120ms ease;\n}\n@media (hover: hover) {\n  .TeamBoardPane_chip:hover:not(:disabled) {\n    background: var(--tb-accent-soft);\n    box-shadow: inset 0 0 0 0.5px var(--tb-accent-border);\n    color: var(--tb-accent);\n  }\n}\n.TeamBoardPane_wakeHint {\n  font-size: 11px;\n  line-height: 15px;\n  color: var(--dsw-alias-label-tertiary);\n}\n.TeamBoardPane_composerFooter {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  padding-top: 6px;\n  border-top: 0.5px solid var(--dsw-alias-border-l1);\n}\n.TeamBoardPane_checkLabel {\n  display: inline-flex;\n  align-items: center;\n  gap: 6px;\n  font-size: 11.5px;\n  color: var(--dsw-alias-label-secondary);\n  cursor: pointer;\n  user-select: none;\n}\n.TeamBoardPane_checkbox {\n  -webkit-appearance: none;\n  appearance: none;\n  position: relative;\n  display: inline-grid;\n  place-items: center;\n  flex: none;\n  width: 14px;\n  height: 14px;\n  margin: 0;\n  border: 1px solid var(--dsw-alias-border-l4);\n  border-radius: 4px;\n  background: var(--dsw-alias-bg-base);\n  cursor: pointer;\n  transition: background-color 120ms ease, border-color 120ms ease;\n}\n.TeamBoardPane_checkbox:checked {\n  border-color: var(--tb-accent);\n  background: var(--tb-accent);\n}\n.TeamBoardPane_checkbox:checked::after {\n  content: \"\";\n  width: 7px;\n  height: 4px;\n  border-left: 1.7px solid #ffffff;\n  border-bottom: 1.7px solid #ffffff;\n  transform: rotate(-45deg) translate(0.5px, -1px);\n}\nbody[data-ds-dark-theme] .TeamBoardPane_checkbox:checked::after {\n  border-color: #0f1115;\n}\n.TeamBoardPane_composerSubmitRow {\n  display: inline-flex;\n  align-items: center;\n  gap: 8px;\n  margin-inline-start: auto;\n}\n.TeamBoardPane_shortcutHint {\n  font-size: 10.5px;\n  color: var(--dsw-alias-label-caption);\n  white-space: nowrap;\n}\n@media (any-pointer: coarse) {\n  .TeamBoardPane_root :is(button, select),\n  .TeamBoardPane_shortcut {\n    min-height: 40px;\n  }\n}\n\n/* packages/experimental/client-ui-agent-team/src/client/TeamAction.module.css */\n.TeamAction_root {\n  position: relative;\n}\n.TeamAction_trigger {\n  display: inline-flex;\n  align-items: center;\n  gap: 5px;\n  min-height: 28px;\n  padding: 3px 7px;\n  border: 0;\n  border-radius: 6px;\n  background: transparent;\n  color: var(--dsw-alias-label-tertiary);\n  font-size: 12px;\n  cursor: pointer;\n}\n.TeamAction_trigger:focus-visible {\n  color: var(--dsw-alias-label-primary);\n}\n@media (hover: hover) {\n  .TeamAction_trigger:hover {\n    color: var(--dsw-alias-label-primary);\n  }\n}\n@container (max-width: 480px) {\n  .TeamAction_triggerLabel {\n    display: none;\n  }\n}\n.TeamAction_count {\n  color: var(--dsw-alias-label-caption);\n  font-size: 12px;\n  font-weight: 400;\n  font-variant-numeric: tabular-nums;\n  line-height: 16px;\n}\n.TeamAction_panel {\n  --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2);\n  --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2);\n  display: flex;\n  flex-direction: column;\n  position: fixed;\n  z-index: 100;\n  box-sizing: border-box;\n  width: min(500px, 100vw - 32px);\n  max-height: min(680px, calc(100vh - 32px));\n  padding: 8px 2px 0;\n  overflow: hidden;\n  border: 0;\n  border-radius: 12px;\n  --dsw-elevation-stroke-color: var(--dsw-alias-border-l1);\n  box-shadow: var(--dsw-elevation-prominent);\n}\n.TeamAction_panel::before {\n  content: \"\";\n  position: absolute;\n  z-index: -1;\n  inset: 0;\n  border-radius: 12px;\n  background: var(--dsw-specific-menu);\n  backdrop-filter: var(--dsw-menu-backdrop-filter);\n}\n.TeamAction_panelCompact {\n  width: min(320px, 100vw - 32px);\n}\n.TeamAction_panelCompact .TeamAction_roster {\n  grid-template-columns: minmax(0, 1fr);\n}\n.TeamAction_body {\n  --dsh-scrollbar-track-margin: 8px;\n  flex: 1 1 auto;\n  min-height: 0;\n  padding: 0 9px 16px 14px;\n  overflow-y: auto;\n  scrollbar-gutter: stable;\n}\n.TeamAction_taskTitle {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n}\n.TeamAction_taskTitle strong {\n  font-size: 13px;\n  font-weight: 500;\n}\n.TeamAction_panel h3 {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  margin: 16px 0 8px 4px;\n  color: var(--dsw-alias-label-primary);\n  font-size: 13px;\n  font-weight: 500;\n}\n.TeamAction_body section:first-of-type h3 {\n  margin-top: 8px;\n}\n.TeamAction_roster {\n  display: grid;\n  grid-template-columns: repeat(2, minmax(0, 1fr));\n  gap: 8px;\n}\n.TeamAction_member {\n  display: flex;\n  align-items: flex-start;\n  gap: 8px;\n  min-width: 0;\n  padding: 10px 12px;\n  border: 0;\n  --dsw-elevation-stroke-color: var(--dsw-alias-border-l2);\n  box-shadow: var(--dsw-elevation-stroke);\n  border-radius: 8px;\n  background: var(--dsw-alias-bg-layer-2);\n  color: var(--dsw-alias-label-primary);\n  text-align: left;\n  cursor: pointer;\n}\n.TeamAction_member:disabled {\n  cursor: default;\n}\n.TeamAction_memberCurrent {\n  --dsw-elevation-stroke-color: color-mix(in srgb, var(--dsw-alias-state-business-primary) 40%, transparent);\n  box-shadow: var(--dsw-elevation-stroke), inset 0 0 0 1px color-mix(in srgb, var(--dsw-alias-state-business-primary) 40%, transparent);\n}\n.TeamAction_member:not(:disabled):focus-visible {\n  --dsw-elevation-stroke-color: var(--dsw-alias-border-l3);\n  box-shadow: var(--dsw-elevation-panel);\n}\n@media (hover: hover) {\n  .TeamAction_member:not(:disabled):hover {\n    --dsw-elevation-stroke-color: var(--dsw-alias-border-l3);\n    box-shadow: var(--dsw-elevation-panel);\n  }\n}\n.TeamAction_memberDot {\n  display: inline-flex;\n  align-items: center;\n  flex: none;\n  height: 1lh;\n}\n.TeamAction_inactiveIcon {\n  color: var(--dsw-alias-label-tertiary);\n}\n.TeamAction_memberText {\n  display: flex;\n  flex-direction: column;\n  min-width: 0;\n}\n.TeamAction_memberName {\n  display: inline-flex;\n  align-items: center;\n  gap: 5px;\n  min-width: 0;\n}\n.TeamAction_memberNameText,\n.TeamAction_memberText small {\n  overflow: hidden;\n  white-space: nowrap;\n  text-overflow: ellipsis;\n}\n.TeamAction_memberModel {\n  display: none;\n}\n.TeamAction_member:focus-visible .TeamAction_memberModel {\n  display: inline;\n}\n@media (hover: hover) {\n  .TeamAction_member:hover .TeamAction_memberModel {\n    display: inline;\n  }\n}\n.TeamAction_currentTag {\n  display: inline-block;\n  flex: 0 999 auto;\n  min-width: 0;\n  padding: 0 4px;\n  overflow: hidden;\n  font-size: 10px;\n  line-height: 15px;\n  text-overflow: ellipsis;\n}\n.TeamAction_memberText small,\n.TeamAction_meta {\n  color: var(--dsw-alias-label-tertiary);\n  font-size: 11px;\n}\n.TeamAction_diagnostic,\n.TeamAction_error,\n.TeamAction_warning {\n  color: var(--dsw-alias-state-error-primary);\n}\n.TeamAction_tasks {\n  display: flex;\n  flex-direction: column;\n  gap: 7px;\n}\n.TeamAction_emptyNotice {\n  margin: 16px 0 0 4px;\n  color: var(--dsw-alias-label-tertiary);\n  font-size: 12px;\n}\n.TeamAction_task {\n  padding: 11px 13px;\n  border: 0.5px solid var(--dsw-alias-border-l2);\n  border-radius: 9px;\n  background: var(--dsw-alias-bg-layer-2);\n}\n.TeamAction_taskState {\n  display: inline-flex;\n  align-items: center;\n  gap: 6px;\n  margin-left: auto;\n  color: var(--dsw-alias-label-tertiary);\n  font-size: 11px;\n}\n.TeamAction_task p {\n  margin: 5px 0;\n  color: var(--dsw-alias-label-secondary);\n  font-size: 12px;\n  line-height: 18px;\n  white-space: pre-wrap;\n}\n.TeamAction_clampedDescription {\n  display: -webkit-box;\n  overflow: hidden;\n  -webkit-box-orient: vertical;\n  -webkit-line-clamp: 2;\n}\n.TeamAction_expandToggle {\n  display: inline-flex;\n  align-items: center;\n  gap: 2px;\n  float: right;\n  margin-left: 10px;\n  padding: 0;\n  border: 0;\n  background: transparent;\n  color: var(--dsw-alias-label-tertiary);\n  font-size: 11px;\n  line-height: 20px;\n  cursor: pointer;\n}\n.TeamAction_expandToggle:focus-visible {\n  color: var(--dsw-alias-label-primary);\n}\n@media (hover: hover) {\n  .TeamAction_expandToggle:hover {\n    color: var(--dsw-alias-label-primary);\n  }\n}\n.TeamAction_expandToggle svg {\n  transition: transform 120ms ease;\n}\n.TeamAction_expandToggleOpen {\n  transform: rotate(180deg);\n}\n.TeamAction_meta {\n  line-height: 20px;\n}\n.TeamAction_meta > span {\n  margin-right: 10px;\n}\n.TeamAction_notice,\n.TeamAction_error {\n  display: flex;\n  align-items: center;\n  gap: 6px;\n  padding: 9px;\n  font-size: 12px;\n}\n@media (hover: none) {\n  .TeamAction_memberModel {\n    display: inline;\n  }\n}\n";
    return { ...plugin, apply(ctx, ...args) {
      if (forkStylesheet) ctx.effect(() => {
        const style = document.createElement('style');
        style.dataset.dshPlugin = '@local/dsh-agent-team-fork';
        style.textContent = forkStylesheet;
        document.head.appendChild(style);
        return () => style.remove();
      });
      return plugin.apply(ctx, ...args);
    } };
  }
});
