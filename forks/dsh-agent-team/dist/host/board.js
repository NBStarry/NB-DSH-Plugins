import {
  isForkTeamService
} from "./chunks/chunk-56RCTXDR.js";

// board/index.js
import { randomUUID } from "node:crypto";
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
var progressPatchSchema = obj({
  ...bulk,
  expectedRevision: seq.optional(),
  groupUpdate: obj({ id, status: status.optional(), summary: goal.optional() }).optional(),
  milestone: milestone.optional()
});
var overviewSchema = obj({
  title,
  goal,
  groups: z.array(obj({ ...groupFields, updatedAt: time })).max(32),
  milestones: z.array(milestone.extend({ seq: seq.positive(), time, author: target })).max(100),
  revision: seq,
  updatedAt: time.nullable()
});
var postSchema = obj({
  seq: seq.positive(),
  id,
  time,
  author: target,
  kind: z.enum(["brief", "update", "discussion", "decision", "user"]),
  text,
  mentions: z.array(target),
  deliveries: z.array(obj({ target, status: z.enum(["delivered", "failed"]), error: z.string().optional() }))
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
  result: codec("Snapshot", snapshotSchema)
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
function updateOverview(state, patch, { author, time: time2, role = author === "lead" ? "lead" : "teammate" }) {
  const { title: title2, goal: goal2, groups, groupUpdate, milestone: milestone2, expectedRevision } = progressPatchSchema.parse(patch);
  const current = state.overview;
  if (expectedRevision !== void 0 && expectedRevision !== current.revision) {
    throw Object.assign(new Error(`Board revision conflict: expected ${expectedRevision}, current ${current.revision}`), { code: "TEAM_BOARD_REVISION_CONFLICT" });
  }
  if (role !== "lead" && role !== "owner" && [title2, goal2, groups].some((x) => x !== void 0)) throw new Error("Lead only: bulk overview edits");
  if ([title2, goal2, groups, groupUpdate, milestone2].every((x) => x === void 0)) throw new Error("Empty overview update");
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
  return { ...state, overview: overviewSchema.parse({
    title: title2 ?? current.title,
    goal: goal2 ?? current.goal,
    updatedAt: time2,
    revision: current.revision + 1,
    groups: nextGroups,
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
    changed(root) {
      for (const notify of topics.get(root) ?? []) notify();
    },
    async *watch(root, signal, snapshot) {
      if (signal.aborted) return;
      let dirty = false, wake;
      const notify = () => {
        dirty = true;
        wake?.();
      };
      const listeners = topics.get(root) ?? /* @__PURE__ */ new Set();
      topics.set(root, listeners);
      listeners.add(notify);
      signal.addEventListener("abort", notify, { once: true });
      try {
        yield snapshot();
        while (!signal.aborted) {
          if (!dirty) await new Promise((resolve) => {
            wake = resolve;
          });
          wake = void 0;
          if (signal.aborted) return;
          try {
            await delay(100, void 0, { signal });
          } catch (error) {
            if (signal.aborted) return;
            throw error;
          }
          dirty = false;
          yield snapshot();
        }
      } finally {
        signal.removeEventListener("abort", notify);
        listeners.delete(notify);
        if (!listeners.size) topics.delete(root);
      }
    }
  };
}

// board/host-events.js
var spawnTools = /* @__PURE__ */ new Set(["spawn_teammate", "spawn_teammate_with_model"]);
function trackBoardEvents(ctx, membership, feed, brief) {
  const trackers = /* @__PURE__ */ new WeakMap();
  const roots = /* @__PURE__ */ new Map();
  function remember(agent, root) {
    roots.set(agent.id, { agent, root });
  }
  function observe(agent, event) {
    const m = membership(agent);
    if (!m) return;
    remember(agent, m.root);
    const tracker = trackers.get(m.root) ?? createActivityTracker();
    trackers.set(m.root, tracker);
    if (tracker.observe(agent.id, event)) feed.changed(m.root);
  }
  function created(agent) {
    const m = membership(agent);
    if (m) {
      remember(agent, m.root);
      feed.changed(m.root);
    }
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
    trackers.get(entry.root)?.remove(agent.id);
    feed.changed(entry.root);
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
  return (root, members) => {
    const rows = (trackers.get(root) ?? createActivityTracker()).snapshot(members.map((m) => m.id));
    for (const m of members) {
      const agent = ctx.agents.get(m.id);
      if (agent) remember(agent, root);
      if (!rows[m.id].updatedAt) rows[m.id].running = m.status === "running";
    }
    return rows;
  };
}

// board/host-tools.js
import { z as z2 } from "zod";
var schemas = {
  board_post: requests.postUserMessage.pick({ message: true, mentions: true }).extend({ kind: z2.enum(["brief", "update", "discussion", "decision"]).optional() }),
  board_read: z2.strictObject({ sinceSeq: z2.int().nonnegative().optional(), limit: z2.int().min(1).max(50).optional() }),
  team_progress_update: progressPatchSchema,
  team_progress_read: z2.strictObject({})
};
var descriptions = {
  board_post: "Post to the public Team discussion. Mentioned teammates may wake; unaddressed posts do not notify anyone.",
  board_read: "Read recent Team discussion posts or page forward after sinceSeq. Default: 20 posts.",
  team_progress_update: "Record a milestone or update a progress group. Only the Lead may replace groups, title or goal.",
  team_progress_read: "Read the Team goal, progress groups, milestones and current revision."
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
                return board.progress(agent, args);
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
          return `Swarm discussion board: latestBoardSeq=${latestBoardSeq}; goal=${JSON.stringify(overview.goal.slice(0, 240))}. Read before replying; use board_post with @target for directed handoffs. Progress milestones do not complete Team tasks.`;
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

// board/index.js
var spec = { name: "local_team_board", version: 1, layout: "per-record", tables: {
  posts: { valueSchema: z3.array(postSchema).max(500) },
  overviews: { valueSchema: overviewSchema }
} };
var now = () => (/* @__PURE__ */ new Date()).toISOString();
var unavailable = () => new RemoteError("team-board/unavailable", "No exact live Team session is available.", {});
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
  authority(sessionId, write = false) {
    const peer = this.ctx.invocation?.peer;
    const writable = peer?.interactions === "answer";
    if (peer?.principal?.kind !== "owner" || write && !writable) {
      throw new RemoteError("team-board/forbidden", "Board operation is not permitted.", {});
    }
    const root = this.membership(this.ctx.agents.get(sessionId))?.root;
    if (write && !root) throw unavailable();
    return { root, writable };
  }
  state(teamId) {
    const posts = this.board.posts.get(teamId) ?? [];
    return { posts, latestBoardSeq: posts.at(-1)?.seq ?? 0, overview: this.board.overviews.get(teamId) ?? emptyBoard().overview };
  }
  view(root, writable) {
    if (!root) return emptySnapshot();
    const m = this.requireMember(root), members = this.ctx.agentTeams.listMembers(root);
    return snapshotSchema.parse({
      ...this.state(m.id),
      teamId: m.id,
      leadSessionId: root.id,
      isTeam: true,
      writable,
      members,
      tasks: this.ctx.agentTeams.listTasks(root),
      activity: this.board.activity(root, members)
    });
  }
  transact(agent, fn) {
    const m = this.requireMember(agent), tails = this.board.tails;
    const run = (tails.get(m.id) ?? Promise.resolve()).then(() => {
      if (this.requireMember(agent).root !== m.root) throw unavailable();
      return fn(m, this.state(m.id));
    });
    const tail = run.catch(() => {
    });
    tails.set(m.id, tail);
    void tail.then(() => {
      if (tails.get(m.id) === tail) tails.delete(m.id);
    });
    return run;
  }
  async post(agent, args, { user = false, brief, signal = this.board.life.signal } = {}) {
    return this.transact(agent, async (m, state) => {
      signal.throwIfAborted();
      const author = user ? "user" : m.name, id2 = brief ? `spawn:${brief.id}` : randomUUID();
      if (brief && state.posts.some((p) => p.id === id2)) return;
      const { recipients, skipped } = brief ? { recipients: [], skipped: [] } : parseMentions(args.message, this.ctx.agentTeams.listMembers(agent), args.mentions, user ? null : author, args.notify);
      const next = appendPost(state, {
        id: id2,
        time: now(),
        author,
        kind: args.kind ?? "discussion",
        text: args.message,
        mentions: brief ? [brief.target] : recipients,
        deliveries: []
      });
      const post = next.posts.at(-1);
      await this.board.posts.put(m.id, next.posts);
      this.board.feed.changed(m.root);
      const deliveries = [];
      for (const target2 of recipients) {
        try {
          this.requireMember(agent);
          signal.throwIfAborted();
          const content = [{ type: "text", text: `[Discussion Board #${post.seq} | @${author} -> ${recipients.map((n) => "@" + n).join(", ")}]
${post.text}` }];
          if (user && target2 === "lead") await m.root.steer({ id: randomUUID(), role: "user", content, source: { kind: "user" } });
          else await this.ctx.agentTeams.sendMessage(agent, { target: target2, content, signal });
          deliveries.push({ target: target2, status: "delivered" });
        } catch {
          deliveries.push({ target: target2, status: "failed", error: "Delivery not confirmed; no automatic retry." });
        }
      }
      const finished = { ...post, deliveries };
      if (deliveries.length) {
        await this.board.posts.put(m.id, [...next.posts.slice(0, -1), finished]);
        this.board.feed.changed(m.root);
      }
      return {
        post: finished,
        delivered: deliveries.filter((d) => d.status === "delivered").map((d) => d.target),
        skipped: [...skipped, ...deliveries.filter((d) => d.status === "failed").map((d) => d.target)]
      };
    });
  }
  progress(agent, patch, user = false) {
    return this.transact(agent, async (m, state) => {
      const { overview } = updateOverview(state, patch, { author: user ? "user" : m.name, role: user ? "owner" : m.role, time: now() });
      await this.board.overviews.put(m.id, overview);
      this.board.feed.changed(m.root);
      return overview;
    });
  }
  read(agent, args) {
    const state = this.state(this.requireMember(agent).id);
    return { posts: readPosts(state, args), latestBoardSeq: state.latestBoardSeq };
  }
  snapshot(request) {
    const { root, writable } = this.authority(requests.snapshot.parse(request).sessionId);
    return this.view(root, writable);
  }
  async *watch(request, signal) {
    const { sessionId } = requests.watch.parse(request), { root } = this.authority(sessionId);
    if (signal.aborted || this.board.life.signal.aborted) return;
    if (!root) {
      yield emptySnapshot();
      return;
    }
    for await (const frame of this.board.feed.watch(root, AbortSignal.any([signal, this.board.life.signal]), () => {
      const current = this.authority(sessionId);
      return this.view(current.root === root ? root : void 0, current.writable);
    })) {
      yield frame;
      if (!frame.isTeam) return;
    }
  }
  async postUserMessage(request) {
    const { sessionId, ...args } = requests.postUserMessage.parse(request);
    const { root, writable } = this.authority(sessionId, true);
    const signal = this.ctx.invocation.signal;
    await this.post(root, { ...args, kind: "user" }, {
      user: true,
      signal: signal ? AbortSignal.any([signal, this.board.life.signal]) : this.board.life.signal
    });
    return this.view(root, writable);
  }
  async updateOverview(request) {
    const { sessionId, ...patch } = requests.updateOverview.parse(request);
    const { root, writable } = this.authority(sessionId, true);
    try {
      await this.progress(root, patch, true);
    } catch (error) {
      if (error.code !== "TEAM_BOARD_REVISION_CONFLICT") throw error;
      throw new RemoteError("team-board/revision-conflict", error.message, {});
    }
    return this.view(root, writable);
  }
  interruptMember(request) {
    const { sessionId, target: target2 } = requests.interruptMember.parse(request);
    const { root, writable } = this.authority(sessionId, true);
    if (target2 === "lead") throw new Error("Choose a teammate, not the Lead.");
    this.ctx.agentTeams.interrupt(root, target2);
    this.board.feed.changed(root);
    return this.view(root, writable);
  }
};
export {
  TeamBoard as default
};
