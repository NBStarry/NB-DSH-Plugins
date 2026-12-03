import {
  isForkTeamService
} from "./chunks/chunk-56RCTXDR.js";

// board/index.js
import { randomUUID as randomUUID2 } from "node:crypto";
import { z as z3 } from "zod";
import { RemoteError, TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol";

// board/contract.js
import { z } from "zod";
var PACKAGE = "@local/dsh-agent-team-fork";
var obj = z.strictObject;
var id = z.string().min(1);
var seq = z.number().int().nonnegative();
var time = z.iso.datetime();
var targetPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
var target = z.string().max(64).regex(targetPattern);
var text = z.string().min(1).max(16e3).refine((s) => !!s.trim(), "message is blank");
var status = z.enum(["pending", "in_progress", "blocked", "done"]);
var title = z.string().max(120);
var goal = z.string().max(2e3);
var groupFields = { id, title, status, owners: z.array(target), summary: goal };
var groupInput = obj({ ...groupFields, updatedAt: time.optional() });
var bulk = { title: title.optional(), goal: goal.optional(), groups: z.array(groupInput).max(32).optional() };
var milestone = obj({ text, groupId: id.optional() });
var MAX_IMAGE_BYTES = 4194304;
var MAX_VISUAL_SNAPSHOTS = 40;
var imageMediaTypeSchema = z.enum(["image/png", "image/jpeg", "image/webp", "image/gif"]);
var filename = z.string().min(1).max(200);
var bytes = z.number().int().positive().max(MAX_IMAGE_BYTES);
var imageInputSchema = obj({
  path: z.string().min(1).max(4096).describe("Raster image path inside this session\u2019s workspace (PNG/JPEG/WebP/GIF, up to 4 MiB)."),
  caption: z.string().max(300).optional(),
  groupId: id.optional()
});
var imageRefSchema = obj({ id, mediaType: imageMediaTypeSchema, filename, caption: z.string().max(300), bytes, groupId: id.optional() });
var visualSnapshotSchema = imageRefSchema.extend({ seq: seq.positive(), time, author: target, postSeq: seq.positive().optional() });
var imageDataSchema = obj({
  id,
  mediaType: imageMediaTypeSchema,
  filename,
  dataBase64: z.string().min(1).max(Math.ceil(MAX_IMAGE_BYTES / 3) * 4),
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
  groups: z.array(obj({ ...groupFields, updatedAt: time })).max(32),
  milestones: z.array(milestone.extend({ seq: seq.positive(), time, author: target })).max(100),
  revision: seq,
  updatedAt: time.nullable(),
  snapshots: z.array(visualSnapshotSchema).max(MAX_VISUAL_SNAPSHOTS).optional()
});
var postSchema = obj({
  seq: seq.positive(),
  id,
  time,
  author: target,
  kind: z.enum(["brief", "update", "discussion", "decision", "user"]),
  text,
  mentions: z.array(target),
  deliveries: z.array(obj({ target, status: z.enum(["delivered", "failed"]), error: z.string().optional() })),
  images: z.array(imageRefSchema).max(4).optional()
});
var memberSchema = obj({
  id,
  name: target,
  role: z.enum(["lead", "teammate"]),
  status: z.enum(["running", "inactive", "provisioning", "failed"]),
  description: z.string().optional(),
  provider: z.string().optional(),
  context: z.enum(["fresh", "fork"]).optional(),
  model: z.string().optional(),
  diagnostics: z.array(z.string()).optional()
});
var taskSchema = obj({
  id,
  revision: seq,
  subject: id,
  description: z.string(),
  status: z.enum(["pending", "in_progress", "completed", "deleted"]),
  blockedBy: z.array(id),
  writeScopes: z.array(id),
  ownerName: id.optional(),
  ready: z.boolean(),
  writeScopeWarnings: z.array(z.string()),
  archived: z.boolean(),
  archivedAt: z.string().optional()
});
var activitySchema = obj({ running: z.boolean(), waitingApproval: z.boolean(), pendingTool: z.string().nullable(), lastActivityText: z.string(), updatedAt: time.nullable() });
var snapshotSchema = obj({
  teamId: id.nullable(),
  leadSessionId: id.nullable(),
  writable: z.boolean(),
  isTeam: z.boolean(),
  overview: overviewSchema,
  posts: z.array(postSchema).max(500),
  members: z.array(memberSchema),
  tasks: z.array(taskSchema),
  activity: z.record(id, activitySchema),
  latestBoardSeq: seq
});
var session = obj({ sessionId: id });
var requests = {
  snapshot: session,
  watch: session,
  readImage: session.extend({ imageId: id }),
  postUserMessage: session.extend({ message: text, mentions: z.array(target).optional(), notify: z.boolean().optional() }),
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
var contribution = { package: PACKAGE, face: "host", schemas: [], model: { services: [], events: [], objects: [] }, invocations: descriptors };

// board/core.js
var TASK_ARCHIVE_EVENT = "plugin:agent-team/task-archive";
function emptyBoard() {
  return { latestBoardSeq: 0, posts: [], overview: { title: "", goal: "", groups: [], milestones: [], revision: 0, updatedAt: null } };
}
function parseMentions(text2, members, explicit = [], author = "lead", notify = true) {
  const live = new Set(members.filter((m) => !["provisioning", "failed"].includes(m.status)).map((m) => typeof m === "string" ? m : m.name));
  const handles = /* @__PURE__ */ new Set();
  if (!Array.isArray(explicit)) throw new Error("mentions must be an array");
  for (const name of explicit) {
    if (typeof name !== "string" || name.length > 64 || !targetPattern.test(name)) throw new Error("Invalid explicit mention");
    handles.add(name);
  }
  for (const [, name] of text2.matchAll(/(?<![\w@.+-])@([a-z0-9]+(?:-[a-z0-9]+)*)(?![\w@-])/gu)) {
    if (name.length <= 64) handles.add(name);
  }
  if (!handles.size && author === null && notify) handles.add("lead");
  const recipients = /* @__PURE__ */ new Set(), skipped = /* @__PURE__ */ new Set();
  for (const name of handles) {
    if (name === "all") {
      for (const member of live) if (member !== author) (notify ? recipients : skipped).add(member);
    } else {
      (notify && name !== author && live.has(name) ? recipients : skipped).add(name);
    }
  }
  return { recipients: [...recipients], skipped: [...skipped] };
}
function appendPost(state, input) {
  const post = postSchema.parse({ ...input, seq: state.latestBoardSeq + 1 });
  if (state.posts.some((p) => p.id === post.id)) throw new Error("Duplicate board post ID");
  return { ...state, latestBoardSeq: post.seq, posts: [...state.posts.slice(-499), post] };
}
function readPosts(state, { sinceSeq, limit = 20 } = {}) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) throw new RangeError("limit must be 1..50");
  if (sinceSeq === void 0) return state.posts.slice(-limit);
  if (!Number.isSafeInteger(sinceSeq) || sinceSeq < 0) throw new RangeError("sinceSeq must be a nonnegative integer");
  return state.posts.filter((p) => p.seq > sinceSeq).slice(0, limit);
}
function updateOverview(state, patch, { author, time: time2, role = author === "lead" ? "lead" : "teammate", images = [], postSeq }) {
  const { title: title2, goal: goal2, groups, groupUpdate, milestone: milestone2, snapshot, expectedRevision } = progressPatchSchema.parse(patch);
  if (snapshot && !images.length) throw new Error("Board snapshot image has not been captured.");
  const current = state.overview;
  if (expectedRevision !== void 0 && expectedRevision !== current.revision) {
    throw Object.assign(new Error(`Board revision conflict: expected ${expectedRevision}, current ${current.revision}`), { code: "TEAM_BOARD_REVISION_CONFLICT" });
  }
  if (role !== "lead" && role !== "owner" && [title2, goal2, groups].some((x) => x !== void 0)) throw new Error("Lead only: bulk overview edits");
  if (!images.length && [title2, goal2, groups, groupUpdate, milestone2].every((x) => x === void 0)) throw new Error("Empty overview update");
  let nextGroups = groups === void 0 ? current.groups : groups.map((g) => ({ ...g, updatedAt: time2 }));
  const ids = new Set(nextGroups.map((g) => g.id));
  if (ids.size !== nextGroups.length) throw new Error("Duplicate group ID");
  if (groupUpdate) {
    if (!ids.has(groupUpdate.id)) throw new Error("Unknown group ID");
    if (groupUpdate.status === void 0 && groupUpdate.summary === void 0) throw new Error("Empty group update");
    nextGroups = nextGroups.map((g) => g.id === groupUpdate.id ? { ...g, ...groupUpdate, updatedAt: time2 } : g);
  }
  if (milestone2?.groupId !== void 0 && !ids.has(milestone2.groupId)) throw new Error("Unknown milestone group ID");
  const milestones = current.milestones;
  let snapshots = current.snapshots;
  if (images.length) {
    let seq2 = snapshots?.at(-1)?.seq ?? 0;
    const added = images.map((image) => {
      if (image.groupId !== void 0 && !ids.has(image.groupId)) throw new Error("Unknown image group ID");
      return visualSnapshotSchema.parse({ ...image, seq: ++seq2, time: time2, author, ...postSeq === void 0 ? {} : { postSeq } });
    });
    snapshots = [...snapshots ?? [], ...added].slice(-MAX_VISUAL_SNAPSHOTS);
  }
  return { ...state, overview: overviewSchema.parse({
    title: title2 ?? current.title,
    goal: goal2 ?? current.goal,
    updatedAt: time2,
    revision: current.revision + 1,
    groups: nextGroups,
    ...snapshots === void 0 ? {} : { snapshots },
    milestones: !milestone2 ? milestones : [...milestones.slice(-99), { ...milestone2, seq: (milestones.at(-1)?.seq ?? 0) + 1, author, time: time2 }]
  }) };
}
var idle = () => ({ running: false, waitingApproval: false, pendingTool: null, lastActivityText: "", updatedAt: null });
function createActivityTracker() {
  const rows = /* @__PURE__ */ new Map();
  return {
    observe(memberId, event, time2 = event.time ?? Date.now()) {
      const { type, data = {} } = event;
      const row = rows.get(memberId) ?? { value: idle(), calls: /* @__PURE__ */ new Map(), approvals: /* @__PURE__ */ new Set() };
      const value = { ...row.value };
      switch (type) {
        case "turn/start":
          value.running = true;
          break;
        case "turn/end":
          value.running = false;
          break;
        case "agent/status":
          value.running = (data.status ?? data) === "running";
          break;
        case "tool/call":
          row.calls.set(data.callId, String(data.name).slice(0, 120));
          break;
        case "tool/result":
          row.calls.delete(data.message?.toolCallId ?? data.message?.source?.callId ?? data.callId);
          break;
        case "approval/asked":
          row.approvals.add(data.id);
          break;
        case "approval/decided":
          row.approvals.delete(data.id);
          break;
        case "team/member":
        case "team/task":
        case TASK_ARCHIVE_EVENT:
          break;
        default:
          return false;
      }
      if (type === "turn/end" || type === "agent/status" && !value.running) {
        row.calls.clear();
        row.approvals.clear();
      }
      value.pendingTool = [...row.calls.values()].at(-1) ?? null;
      value.waitingApproval = row.approvals.size > 0;
      value.lastActivityText = type === "tool/call" ? `tool/call: ${value.pendingTool}` : type;
      value.updatedAt = new Date(time2).toISOString();
      row.value = value;
      rows.set(memberId, row);
      return true;
    },
    snapshot(memberIds) {
      return Object.fromEntries(memberIds.map((id2) => [id2, { ...rows.get(id2)?.value ?? idle() }]));
    },
    remove(memberId) {
      rows.delete(memberId);
    }
  };
}

// board/host-watch.js
import { setTimeout as delay } from "node:timers/promises";
function createBoardFeed() {
  const topics = /* @__PURE__ */ new Map();
  return {
    changed(key) {
      for (const notify of topics.get(key) ?? []) notify();
    },
    async *watch(key, signal, snapshot) {
      if (signal.aborted) return;
      let dirty = false, wake;
      const notify = () => {
        dirty = true;
        wake?.();
      };
      const keys = /* @__PURE__ */ new Set();
      const listen = (key2) => {
        if (keys.has(key2)) return;
        keys.add(key2);
        const listeners = topics.get(key2) ?? /* @__PURE__ */ new Set();
        topics.set(key2, listeners);
        listeners.add(notify);
      };
      const unlisten = (key2) => {
        const listeners = topics.get(key2);
        listeners.delete(notify);
        if (!listeners.size) topics.delete(key2);
        keys.delete(key2);
      };
      listen(key);
      signal.addEventListener("abort", notify, { once: true });
      try {
        while (!signal.aborted) {
          dirty = false;
          const frame = await snapshot(listen);
          if (signal.aborted) return;
          for (const topic of keys) if (topic !== key && topic !== frame.teamId) unlisten(topic);
          yield frame;
          if (!dirty && !signal.aborted) await new Promise((resolve2) => {
            wake = resolve2;
          });
          wake = void 0;
          if (signal.aborted) return;
          try {
            await delay(100, void 0, { signal });
          } catch (error) {
            if (signal.aborted) return;
            throw error;
          }
        }
      } finally {
        signal.removeEventListener("abort", notify);
        for (const topic of keys) unlisten(topic);
      }
    }
  };
}

// board/host-events.js
var spawnTools = /* @__PURE__ */ new Set(["spawn_teammate", "spawn_teammate_with_model"]);
function trackBoardEvents(ctx, membership, feed, brief) {
  const trackers = /* @__PURE__ */ new Map();
  const roots = /* @__PURE__ */ new Map();
  function remember(agent, teamId) {
    roots.set(agent.id, { agent, teamId });
  }
  function observe(agent, event) {
    const m = membership(agent);
    if (!m) return;
    remember(agent, m.id);
    const tracker = trackers.get(m.id) ?? createActivityTracker();
    trackers.set(m.id, tracker);
    if (tracker.observe(agent.id, event)) feed.changed(m.id);
  }
  function created(agent) {
    const m = membership(agent);
    if (m) {
      remember(agent, m.id);
      feed.changed(m.id);
    }
    if (agent.id !== m?.id) feed.changed(agent.id);
  }
  ctx.on("agent/created", ({ agent }) => {
    created(agent);
  });
  ctx.on("agent/status", ({ agent, status: status2 }) => observe(agent, { type: "agent/status", data: { status: status2 } }));
  ctx.on("session/event", (session2, event) => {
    const agent = ctx.agents.get(session2.id);
    if (agent?.session === session2) observe(agent, event);
  });
  ctx.on("agent/disposed", ({ agent }) => {
    const entry = roots.get(agent.id);
    if (entry?.agent !== agent) return;
    roots.delete(agent.id);
    if (entry.teamId === agent.id) trackers.delete(entry.teamId);
    else trackers.get(entry.teamId)?.remove(agent.id);
    feed.changed(entry.teamId);
    if (agent.id !== entry.teamId) feed.changed(agent.id);
  });
  for (const agent of ctx.agents.list()) created(agent);
  ctx.on("tools/result", (exec, result) => {
    if (!spawnTools.has(exec.name) || result.isError || membership(exec.agent)?.role !== "lead") return;
    if (exec.name === "spawn_teammate_with_model" && result.value?.created !== true) return;
    const row = result.value?.member, target2 = row?.target ?? row?.name, args = exec.arguments;
    if (row?.role !== "teammate" || target2 !== args?.name || typeof args?.prompt !== "string") return;
    const member = ctx.agentTeams.listMembers(exec.agent).find((m) => m.role === "teammate" && m.name === target2);
    const id2 = row.id ?? result.value?.memberId;
    if (!member || id2 !== void 0 && id2 !== member.id) return;
    void brief(exec.agent, member.id, target2, args).catch(() => ctx.logger.warn("Team Board: failed to record spawn brief."));
  });
  return (teamId, members) => {
    const rows = (trackers.get(teamId) ?? createActivityTracker()).snapshot(members.map((m) => m.id));
    for (const m of members) {
      if (!rows[m.id].updatedAt) rows[m.id].running = m.status === "running";
    }
    return rows;
  };
}

// board/host-tools.js
import { z as z2 } from "zod";
var schemas = {
  board_post: requests.postUserMessage.pick({ message: true, mentions: true }).extend({ kind: z2.enum(["brief", "update", "discussion", "decision"]).optional(), images: z2.array(imageInputSchema).max(4).optional() }),
  board_read: z2.strictObject({ sinceSeq: z2.int().nonnegative().optional(), limit: z2.int().min(1).max(50).optional() }),
  team_progress_update: progressPatchSchema,
  team_progress_read: z2.strictObject({})
};
var descriptions = {
  board_post: "Post to the public Team discussion. Mentioned teammates may wake; unaddressed posts do not notify anyone. Attached images also appear in visual progress.",
  board_read: "Read recent Team discussion posts or page forward after sinceSeq. Default: 20 posts.",
  team_progress_update: "Record a milestone, capture a visual snapshot, or update a progress group. Only the Lead may replace groups, title or goal.",
  team_progress_read: "Read the Team goal, progress groups, milestones, visual snapshots and current revision."
};
function installBoardTools(ctx, board) {
  const installed = /* @__PURE__ */ new Map();
  const install = (agent) => {
    if (installed.has(agent) || !board.membership(agent)) return;
    const dispose = agent.ctx.effect(function* () {
      for (const [name, schema] of Object.entries(schemas)) {
        const { $schema, ...parameters } = z2.toJSONSchema(schema, { io: "input" });
        yield agent.ctx.tools.register({
          name,
          description: descriptions[name],
          parameters,
          output: { schema: {}, render: (_args, value) => [{ type: "text", text: JSON.stringify(value) }] },
          execute(input, exec) {
            if (exec.agent !== agent) throw new Error("Invalid Team Board caller.");
            const args = schema.parse(input), m = board.requireMember(agent);
            switch (name) {
              case "board_read":
                return board.read(agent, args);
              case "board_post":
                return board.post(agent, args, { signal: AbortSignal.any([exec.signal, board.board.life.signal]) });
              case "team_progress_update":
                return board.progress(agent, args, AbortSignal.any([exec.signal, board.board.life.signal]));
              case "team_progress_read": {
                const { overview, latestBoardSeq } = board.state(m.id);
                return { overview, latestBoardSeq, members: ctx.agentTeams.listMembers(m.root), tasks: ctx.agentTeams.listTasks(m.root) };
              }
            }
          }
        }, { when: ({ agent: caller }) => caller === agent && !!board.membership(agent) });
      }
      yield agent.ctx.systemPrompt.context({
        name: "local:team-board",
        order: 976,
        required: true,
        interpolate: false,
        text: () => {
          const member = board.membership(agent);
          if (!member) return "";
          const { latestBoardSeq, overview } = board.state(member.id);
          return `Swarm discussion board: latestBoardSeq=${latestBoardSeq}; goal=${JSON.stringify(overview.goal.slice(0, 240))}. Read before replying; use board_post with @target for directed handoffs. Progress milestones do not complete Team tasks. For interfaces, charts or prototypes, save a PNG/JPG/WebP in the workspace and attach it with team_progress_update({snapshot:{path,caption}}) or board_post({message,images:[{path,caption}]}) so the user can see the result.`;
        }
      });
    });
    installed.set(agent, ctx.effect(() => dispose));
  };
  ctx.on("agent/created", async ({ agent }) => {
    await install(agent);
  });
  ctx.on("agent/disposed", ({ agent }) => {
    const dispose = installed.get(agent);
    installed.delete(agent);
    dispose?.();
  });
  for (const agent of ctx.agents.list()) install(agent);
}

// board/host-images.js
import { constants, open, realpath, stat } from "node:fs/promises";
import { basename, extname, isAbsolute, relative, resolve, sep } from "node:path";
import { randomUUID } from "node:crypto";
var formats = /* @__PURE__ */ new Map([
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
  [".gif", "image/gif"]
]);
var png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
var jpeg = Buffer.from([255, 216, 255]);
var inside = (root, path) => {
  const name = relative(root, path);
  return name && name !== ".." && !name.startsWith(`..${sep}`) && !isAbsolute(name);
};
var magic = (data, type) => {
  switch (type) {
    case "image/png":
      return data.subarray(0, 8).equals(png);
    case "image/jpeg":
      return data.subarray(0, 3).equals(jpeg);
    case "image/gif":
      return ["GIF87a", "GIF89a"].includes(data.toString("latin1", 0, 6));
    case "image/webp":
      return data.length >= 12 && data.toString("latin1", 0, 4) === "RIFF" && data.toString("latin1", 8, 12) === "WEBP";
    default:
      return false;
  }
};
async function ingestWorkspaceImage(workspaceDir, { path, caption = "", groupId }) {
  if (!workspaceDir || !isAbsolute(workspaceDir)) throw new Error("This session has no workspace for Board images.");
  try {
    const root = await realpath(workspaceDir);
    const requested = resolve(workspaceDir, path);
    const outside = () => new Error("Board image must be inside this session\u2019s workspace.");
    if (!inside(workspaceDir, requested) && !inside(root, requested)) throw outside();
    const file = await realpath(requested);
    if (!inside(root, file)) throw outside();
    const filename2 = basename(requested);
    const mediaType = formats.get(extname(filename2).toLowerCase());
    if (!mediaType || filename2.length > 200) throw new Error("Board image must be a PNG, JPEG, WebP or GIF file.");
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await handle.stat();
      if (!info.isFile()) throw new Error("Board image must be a regular file.");
      if (info.size < 1 || info.size > MAX_IMAGE_BYTES) throw new Error("Board image must be 1 byte to 4 MiB.");
      const current = await realpath(file);
      if (current !== file || await realpath(workspaceDir) !== root) throw outside();
      const named = await stat(current);
      if (named.ino !== info.ino || named.dev !== info.dev || info.nlink !== 1) throw outside();
      const buffer = Buffer.alloc(info.size + 1);
      let bytes2 = 0;
      while (bytes2 < buffer.length) {
        const read = await handle.read(buffer, bytes2, buffer.length - bytes2, bytes2);
        if (!read.bytesRead) break;
        bytes2 += read.bytesRead;
      }
      const final = await handle.stat();
      if (bytes2 !== info.size || final.mtimeMs !== info.mtimeMs || final.ctimeMs !== info.ctimeMs) {
        throw new Error("Board image changed while reading; try again.");
      }
      const data = buffer.subarray(0, bytes2);
      if (!magic(data, mediaType)) throw new Error("Board image signature does not match its extension.");
      return { id: randomUUID(), mediaType, filename: filename2, caption, bytes: bytes2, dataBase64: data.toString("base64"), ...groupId === void 0 ? {} : { groupId } };
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (error?.code || error instanceof TypeError) throw new Error("Board image could not be opened as a workspace file.");
    throw error;
  }
}

// board/index.js
var spec = { name: "local_team_board", version: 1, layout: "per-record", tables: {
  posts: { valueSchema: z3.array(postSchema).max(500) },
  overviews: { valueSchema: overviewSchema },
  images: { valueSchema: storedImageSchema }
} };
var now = () => (/* @__PURE__ */ new Date()).toISOString();
var imageKey = (teamId, imageId) => `${teamId}--${imageId}`;
var postImageIds = (posts) => posts.flatMap((post) => post.images?.map((image) => image.id) ?? []);
var overviewImageIds = (overview) => overview.snapshots?.map((image) => image.id) ?? [];
var imageIds = (posts, overview) => /* @__PURE__ */ new Set([...postImageIds(posts), ...overviewImageIds(overview)]);
var unavailable = () => new RemoteError("team-board/unavailable", "No Team could be resolved for this session.", {});
var emptySnapshot = () => ({
  ...emptyBoard(),
  teamId: null,
  leadSessionId: null,
  writable: false,
  isTeam: false,
  members: [],
  tasks: [],
  activity: {}
});
var TeamBoard = class extends TypertRemoteService {
  static inject = ["agentTeams", "agents", "storageDomain", "typert", "tools", "systemPrompt"];
  constructor(ctx) {
    if (!isForkTeamService(ctx)) throw new Error("Team Board requires the fork agentTeams runtime.");
    super(ctx, "teamBoard");
    this.board = { life: new AbortController(), tails: /* @__PURE__ */ new Map(), feed: createBoardFeed() };
  }
  async [TypertRemoteService.init]() {
    const ctx = this.ctx, { life, tails, feed } = this.board;
    const opening = Promise.resolve().then(() => ctx.storageDomain.open(spec));
    ctx.effect(() => async () => {
      life.abort();
      await Promise.allSettled([...tails.values()]);
      const domain2 = await opening.catch(() => void 0);
      await domain2?.close();
    });
    const domain = await opening;
    if (life.signal.aborted) return;
    this.board.posts = domain.table("posts");
    this.board.overviews = domain.table("overviews");
    this.board.images = domain.table("images");
    this.board.activity = trackBoardEvents(
      ctx,
      (agent) => this.membership(agent),
      feed,
      (agent, id2, target2, { prompt }) => this.post(agent, { message: prompt.slice(0, 16e3), kind: "brief" }, { brief: { id: id2, target: target2 } })
    );
    installBoardTools(ctx, this);
    ctx.effect(() => ctx.typert.register(contribution));
  }
  membership(agent) {
    if (!agent || this.board.life.signal.aborted || this.ctx.agents.get(agent.id) !== agent) return;
    const m = this.ctx.agentTeams.tryMembership(agent);
    if (m && this.ctx.agents.get(m.root.id) === m.root) return m;
  }
  requireMember(agent) {
    const m = this.membership(agent);
    if (!m) throw unavailable();
    return m;
  }
  authority(write = false) {
    const peer = this.ctx.invocation?.peer;
    const writable = peer?.interactions === "answer";
    if (peer?.principal?.kind !== "owner" || write && !writable) {
      throw new RemoteError("team-board/forbidden", "Board operation is not permitted.", {});
    }
    return writable;
  }
  signal(caller = this.ctx.invocation?.signal) {
    const life = this.board.life.signal;
    return caller ? AbortSignal.any([caller, life]) : life;
  }
  state(teamId) {
    const posts = this.board.posts.get(teamId) ?? [];
    return { posts, latestBoardSeq: posts.at(-1)?.seq ?? 0, overview: this.board.overviews.get(teamId) ?? emptyBoard().overview };
  }
  liveTeam(root) {
    const m = this.membership(root);
    if (!m || m.root !== root) return null;
    return { id: m.id, root, members: this.ctx.agentTeams.listMembers(root), tasks: this.ctx.agentTeams.listTasks(root) };
  }
  async resolveColdTeam(sessionId, signal, listen) {
    const query = this.ctx.get?.("sessionQuery");
    if (!query) return null;
    const observe = async (id2) => {
      const obs = await query.observeSession(id2, { signal, projectionMode: "all" });
      try {
        signal.throwIfAborted();
        return { header: obs.header, team: obs.projections?.values?.agentTeam };
      } finally {
        obs[Symbol.dispose]();
      }
    };
    try {
      const source = await observe(sessionId);
      if (source.header.origin !== "subagent") return this.liveTeam(this.ctx.agents.get(sessionId)) ?? this.coldTeam(sessionId, source.team);
      const leadId = source.header.parentSession;
      if (!leadId || leadId === sessionId) return null;
      listen?.(leadId);
      const memberOf = (team2) => team2?.members.some((m) => m.id === sessionId && m.role === "teammate" && (m.status === "running" || m.status === "inactive" || m.status === "provisioning"));
      const live = this.liveTeam(this.ctx.agents.get(leadId));
      if (live) return memberOf(live) ? live : null;
      const parent = await observe(leadId);
      if (parent.header.origin === "subagent") return null;
      const team = this.liveTeam(this.ctx.agents.get(leadId)) ?? this.coldTeam(leadId, parent.team);
      return memberOf(team) ? team : null;
    } catch {
      signal.throwIfAborted();
      return null;
    }
  }
  coldTeam(id2, projection) {
    if (projection?.failure) return null;
    const members = projection?.members.map(({ id: id3, name, role, phase, error }) => ({
      id: id3,
      name,
      role,
      status: phase === "active" ? this.ctx.agents.get(id3)?.status === "running" ? "running" : "inactive" : phase,
      ...error === void 0 ? {} : { diagnostics: [error] }
    })) ?? [];
    if (!members.some((m) => m.id === id2 && m.role === "lead")) members.unshift({ id: id2, name: "lead", role: "lead", status: "inactive" });
    return { id: id2, members, tasks: projection?.tasks.map((task) => ({ ...task, archived: task.archived ?? false })) ?? [] };
  }
  async resolveTeam(sessionId, signal, listen) {
    signal.throwIfAborted();
    const m = this.membership(this.ctx.agents.get(sessionId));
    if (m) {
      listen?.(m.id);
      return this.liveTeam(m.root);
    }
    return this.resolveColdTeam(sessionId, signal, listen);
  }
  view(team, writable) {
    if (!team) return emptySnapshot();
    const { id: id2, members, tasks } = team;
    return snapshotSchema.parse({
      ...this.state(id2),
      teamId: id2,
      leadSessionId: id2,
      isTeam: true,
      writable,
      members,
      tasks,
      activity: this.board.activity(id2, members)
    });
  }
  transact(id2, signal, fn) {
    signal.throwIfAborted();
    const { tails, life } = this.board;
    const run = (tails.get(id2) ?? Promise.resolve()).then(() => {
      life.signal.throwIfAborted();
      signal.throwIfAborted();
      return fn(this.state(id2));
    });
    const tail = run.catch(() => {
    });
    tails.set(id2, tail);
    void tail.then(() => {
      if (tails.get(id2) === tail) tails.delete(id2);
    });
    return run;
  }
  async captureImages(agent, inputs, signal) {
    const images = [];
    for (const input of inputs) {
      signal.throwIfAborted();
      images.push(await ingestWorkspaceImage(agent.session.header.cwd, input));
    }
    return images;
  }
  async publishImages(teamId, captured, time2, signal, commit) {
    const staged = [];
    try {
      for (const { id: id2, mediaType, filename: filename2, dataBase64, bytes: bytes2 } of captured) {
        signal.throwIfAborted();
        await this.board.images.put(imageKey(teamId, id2), { teamId, id: id2, mediaType, filename: filename2, dataBase64, bytes: bytes2, createdAt: time2 });
        staged.push(id2);
      }
      signal.throwIfAborted();
      await commit();
    } catch (error) {
      await this.pruneImages(teamId, staged);
      throw error;
    }
  }
  async pruneImages(teamId, candidates) {
    if (!candidates.length) return;
    const { posts, overview } = this.state(teamId);
    const retained = imageIds(posts, overview);
    for (const id2 of new Set(candidates)) {
      if (retained.has(id2)) continue;
      try {
        await this.board.images.delete(imageKey(teamId, id2));
      } catch {
        this.ctx.logger.warn("Team Board: could not remove an unreferenced image.");
      }
    }
  }
  async post(agent, args, { team, brief, signal = this.board.life.signal } = {}) {
    const member = team ? void 0 : this.requireMember(agent);
    const id2 = team?.id ?? member.id;
    const captured = await this.captureImages(agent, args.images ?? [], signal);
    return this.transact(id2, signal, async (state) => {
      if (member && this.requireMember(agent).root !== member.root) throw unavailable();
      const author = member?.name ?? "user", postId = brief ? `spawn:${brief.id}` : randomUUID2();
      if (brief && state.posts.some((p) => p.id === postId)) return;
      const { recipients, skipped } = brief ? { recipients: [], skipped: [] } : parseMentions(args.message, agent ? this.ctx.agentTeams.listMembers(agent) : team.members, args.mentions, team ? null : author, args.notify);
      const time2 = now(), images = captured.map(({ dataBase64, ...ref }) => ref);
      const next = appendPost(state, {
        id: postId,
        time: time2,
        author,
        kind: args.kind ?? "discussion",
        text: args.message,
        mentions: brief ? [brief.target] : recipients,
        deliveries: [],
        ...images.length ? { images } : {}
      });
      const post = next.posts.at(-1);
      const overview = images.length ? updateOverview(state, {}, { author, time: time2, images, postSeq: post.seq }).overview : void 0;
      await this.publishImages(id2, captured, time2, signal, () => this.board.posts.put(id2, next.posts));
      let warning;
      if (overview) {
        try {
          await this.board.overviews.put(id2, overview);
        } catch {
          warning = "Post saved, but visual progress could not be updated. Do not repost.";
        }
      }
      this.board.feed.changed(id2);
      await this.pruneImages(id2, [
        ...postImageIds(state.posts.slice(0, state.posts.length + 1 - next.posts.length)),
        ...overview ? overviewImageIds(state.overview) : []
      ]);
      const deliveries = [];
      for (const target2 of recipients) {
        try {
          const current = this.requireMember(agent);
          if (current.id !== id2) throw unavailable();
          signal.throwIfAborted();
          const content = [{ type: "text", text: `[Discussion Board #${post.seq} | @${author} -> ${recipients.map((n) => "@" + n).join(", ")}]
${post.text}` }];
          if (team && target2 === "lead") await agent.steer({ id: randomUUID2(), role: "user", content, source: { kind: "user" } });
          else await this.ctx.agentTeams.sendMessage(agent, { target: target2, content, signal });
          deliveries.push({ target: target2, status: "delivered" });
        } catch {
          deliveries.push({ target: target2, status: "failed", error: "Delivery not confirmed; no automatic retry." });
        }
      }
      const finished = { ...post, deliveries };
      if (deliveries.length) {
        await this.board.posts.put(id2, [...next.posts.slice(0, -1), finished]);
        this.board.feed.changed(id2);
      }
      return {
        post: finished,
        delivered: deliveries.filter((d) => d.status === "delivered").map((d) => d.target),
        skipped: [...skipped, ...deliveries.filter((d) => d.status === "failed").map((d) => d.target)],
        ...warning ? { warning } : {}
      };
    });
  }
  async progress(agent, patch, signal = this.board.life.signal) {
    const m = this.requireMember(agent);
    const captured = await this.captureImages(agent, patch.snapshot ? [patch.snapshot] : [], signal);
    return this.saveOverview(m.id, patch, signal, () => {
      if (this.requireMember(agent).root !== m.root) throw unavailable();
      return { author: m.name, role: m.role };
    }, captured);
  }
  saveOverview(id2, patch, signal, actor, captured = []) {
    return this.transact(id2, signal, async (state) => {
      const time2 = now(), images = captured.map(({ dataBase64, ...ref }) => ref);
      const { overview } = updateOverview(state, patch, { ...actor(), time: time2, images });
      await this.publishImages(id2, captured, time2, signal, () => this.board.overviews.put(id2, overview));
      this.board.feed.changed(id2);
      if (images.length) await this.pruneImages(id2, overviewImageIds(state.overview));
      return overview;
    });
  }
  read(agent, args) {
    const state = this.state(this.requireMember(agent).id);
    return { posts: readPosts(state, args), latestBoardSeq: state.latestBoardSeq };
  }
  async snapshot(request) {
    const { sessionId } = requests.snapshot.parse(request), writable = this.authority();
    return this.view(await this.resolveTeam(sessionId, this.signal()), writable);
  }
  async readImage(request) {
    const { sessionId, imageId } = requests.readImage.parse(request);
    this.authority();
    const team = await this.resolveTeam(sessionId, this.signal());
    if (!team) throw unavailable();
    const stored = this.board.images.get(imageKey(team.id, imageId));
    const { posts, overview } = this.state(team.id);
    if (!stored || stored.teamId !== team.id || stored.id !== imageId || !imageIds(posts, overview).has(imageId)) {
      throw new RemoteError("team-board/image-not-found", "Board image not found.", {});
    }
    const { teamId, createdAt, ...data } = stored;
    return imageDataSchema.parse(data);
  }
  async *watch(request, signal) {
    const { sessionId } = requests.watch.parse(request);
    this.authority();
    const lifetime = this.signal(signal);
    yield* this.board.feed.watch(sessionId, lifetime, async (listen) => {
      const writable = this.authority();
      return this.view(await this.resolveTeam(sessionId, lifetime, listen), writable);
    });
  }
  async postUserMessage(request) {
    const { sessionId, ...args } = requests.postUserMessage.parse(request), writable = this.authority(true), signal = this.signal();
    let team = await this.resolveTeam(sessionId, signal);
    if (!team) throw unavailable();
    if (args.notify !== false && !team.root) {
      const controller = this.ctx.get?.("sessionController");
      if (!controller?.resolveAgent) {
        throw new RemoteError("team-board/lead-cold", "Open the Lead conversation to activate it before sending notifications.", {});
      }
      signal.throwIfAborted();
      const { agent, error } = await controller.resolveAgent(team.id);
      signal.throwIfAborted();
      const live = agent?.id === team.id ? this.liveTeam(agent) : null;
      if (!live) throw error ?? unavailable();
      team = live;
    }
    await this.post(team.root, { ...args, kind: "user" }, { team, signal });
    return this.view(this.liveTeam(team.root) ?? team, writable);
  }
  async updateOverview(request) {
    const { sessionId, ...patch } = requests.updateOverview.parse(request), writable = this.authority(true), signal = this.signal();
    const team = await this.resolveTeam(sessionId, signal);
    if (!team) throw unavailable();
    try {
      await this.saveOverview(team.id, patch, signal, () => ({ author: "user", role: "owner" }));
    } catch (error) {
      if (error.code !== "TEAM_BOARD_REVISION_CONFLICT") throw error;
      throw new RemoteError("team-board/revision-conflict", error.message, {});
    }
    return this.view(this.liveTeam(team.root) ?? team, writable);
  }
  async interruptMember(request) {
    const { sessionId, target: target2 } = requests.interruptMember.parse(request), writable = this.authority(true), signal = this.signal();
    if (target2 === "lead") throw new Error("Choose a teammate, not the Lead.");
    const team = await this.resolveTeam(sessionId, signal);
    if (!team) throw unavailable();
    signal.throwIfAborted();
    if (!team.root || !team.members.some((m) => m.name === target2 && m.role === "teammate" && m.status === "running")) {
      throw new RemoteError("team-board/member-not-running", "Only an online, running teammate can be interrupted.", {});
    }
    this.ctx.agentTeams.interrupt(team.root, target2);
    this.board.feed.changed(team.id);
    return this.view(this.liveTeam(team.root), writable);
  }
};
export {
  TeamBoard as default
};
