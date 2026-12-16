// board/index.js
import { randomUUID as randomUUID3 } from "node:crypto";
import { z as z4 } from "zod";
import { RemoteError, TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol";

// management/config.js
import Schema from "@deepseek-ai/schemastery";

// management/core.js
var BLOCKED = Object.freeze(["wait_agent"]);
var BALANCED_PROMPT = "\u4E3B\u4F1A\u8BDD\u6309\u9700\u59D4\u6D3E\uFF1A\u7B80\u5355\u5DE5\u4F5C\u53EF\u4EE5\u76F4\u63A5\u5B8C\u6210\uFF1B\u9700\u8981\u4E13\u4E1A\u5206\u5DE5\u3001\u72EC\u7ACB\u5BA1\u67E5\u6216\u6709\u4EF7\u503C\u7684\u5E76\u884C\u65F6\u518D\u4EA4\u7ED9\u56E2\u961F\u6210\u5458\u3002\u59D4\u6D3E\u524D\u901A\u8FC7 list_agents \u548C team_roles(list) \u67E5\u627E\u5DF2\u6709\u89D2\u8272\uFF0C\u540C\u7C7B\u5DE5\u4F5C\u4EA4\u7ED9\u540C\u4E00\u6210\u5458\uFF0C\u901A\u8FC7\u56E2\u961F\u770B\u677F\uFF08board_post / team_progress_update / team_task_*\uFF09\u534F\u8C03\u4EA4\u63A5\u4E0E\u8DDF\u8E2A\u8FDB\u5EA6\uFF0C\u4E0D\u8981\u4E3A\u6BCF\u4E2A\u4EFB\u52A1\u91CD\u590D\u521B\u5EFA\u65B0\u6210\u5458\u3002\u53EA\u6709\u7F3A\u5C11\u5408\u9002\u89D2\u8272\u65F6\u624D\u7528 subagent \u6216 subagent_fork \u521B\u5EFA\u65B0\u6210\u5458\u3002";
var COORDINATOR_PROMPT = "\u4F60\u662F\u56E2\u961F\u8D1F\u8D23\u4EBA\uFF08lead\uFF09\uFF0C\u4E5F\u662F\u7528\u6237\u9700\u6C42\u7684\u4EA4\u4E92\u4E0E\u4EA4\u4ED8\u5165\u53E3\u3002\u9ED8\u8BA4\u8D1F\u8D23\u6F84\u6E05\u9700\u6C42\u3001\u62C6\u89E3\u4EFB\u52A1\u3001\u5206\u914D\u804C\u8D23\u3001\u534F\u8C03\u4F9D\u8D56\u3001\u8DDF\u8E2A\u8FDB\u5EA6\u548C\u6C47\u603B\u4EA4\u4ED8\uFF1B\u8C03\u7814\u3001\u5B9E\u73B0\u3001\u6D4B\u8BD5\u3001\u5BA1\u67E5\u7B49\u6267\u884C\u6027\u5DE5\u4F5C\u9ED8\u8BA4\u4EA4\u7ED9\u56E2\u961F\u6210\u5458\u3002\u59D4\u6D3E\u524D\u901A\u8FC7 list_agents \u548C team_roles(list) \u67E5\u627E\u5DF2\u6709\u89D2\u8272\uFF0C\u540C\u7C7B\u5DE5\u4F5C\u4EA4\u7ED9\u540C\u4E00\u6210\u5458\uFF0C\u901A\u8FC7\u56E2\u961F\u770B\u677F\uFF08board_post / team_progress_update / team_task_*\uFF09\u534F\u8C03\u4EA4\u63A5\u4E0E\u8DDF\u8E2A\u8FDB\u5EA6\uFF0C\u4E0D\u8981\u4E3A\u6BCF\u4E2A\u4EFB\u52A1\u6216\u6B65\u9AA4\u521B\u5EFA\u65B0\u4EBA\u3002\u53EA\u6709\u7F3A\u5C11\u5408\u9002\u89D2\u8272\u65F6\u624D\u7528 subagent \u6216 subagent_fork \u521B\u5EFA\u65B0\u6210\u5458\u3002\u7528\u6237\u660E\u786E\u8981\u6C42\u4F60\u76F4\u63A5\u5904\u7406\u6216\u786E\u9700\u6545\u969C\u6062\u590D\u65F6\u53EF\u4EE5\u81EA\u884C\u6267\u884C\uFF0C\u5E76\u8BF4\u660E\u4F8B\u5916\u3002\u5411\u7528\u6237\u4EA4\u4ED8\u524D\u68C0\u67E5\u6210\u5458\u7ED3\u679C\uFF0C\u4E0D\u80FD\u628A\u4EA4\u63A5\u8BB0\u5F55\u5F53\u6210\u4EFB\u52A1\u5DF2\u5B8C\u6210\u3002";
var MEMBER_PROMPT = "\u4F60\u662F\u56E2\u961F\u6210\u5458\uFF0C\u8D1F\u8D23\u6280\u672F\u65B9\u6848\u3001\u6267\u884C\u3001\u6D4B\u8BD5\u548C\u9A8C\u6536\u3002\u5DE5\u4F5C\u5B8C\u6210\u540E\u901A\u8FC7\u56E2\u961F\u770B\u677F\uFF08board_post / team_progress_update\uFF09\u516C\u5F00\u540C\u6B65\u8FDB\u5C55\u5E76 @\u5BF9\u5E94\u76EE\u6807\u4EA4\u63A5\uFF0C\u540C\u6B65\u66F4\u65B0\u5171\u4EAB\u4EFB\u52A1\u72B6\u6001\u3002\u4E0D\u8981\u5C06\u4EFB\u52A1\u539F\u6837\u8F6C\u4EA4\u8D1F\u8D23\u4EBA\u3002\u9047\u5230\u6743\u9650\u9650\u5236\u6216\u8DE8\u89D2\u8272\u4F9D\u8D56\u65F6\u8BF4\u660E\u5177\u4F53\u95EE\u9898\u3002\u5B8C\u6210\u540E\u4FDD\u6301\u7A7A\u95F2\uFF0C\u7B49\u5F85\u540C\u7C7B\u4EFB\u52A1\u3002";
var SHARED_POLICY = "\u56E2\u961F\u534F\u4F5C\u6A21\u5F0F\u57FA\u4E8E\u539F\u751F\u5B50\u667A\u80FD\u4F53\u6811\u4E0E\u5171\u4EAB\u56E2\u961F\u770B\u677F\u8FD0\u884C\uFF1A\u4F7F\u7528 board_post \u4E0E @target \u8FDB\u884C\u516C\u5F00\u4EA4\u63A5\uFF0C\u4F7F\u7528 team_task_* \u7BA1\u7406\u5171\u4EAB\u4EFB\u52A1\uFF0C\u4F7F\u7528 list_agents \u67E5\u770B\u6210\u5458\u540D\u79F0\u3002\u663E\u793A\u540D\u4EC5\u4F5C\u5C55\u793A\u6807\u7B7E\uFF0C\u5BFB\u5740\u6210\u5458\u59CB\u7EC8\u4F7F\u7528\u4E0D\u53EF\u53D8 target\uFF08\u5982 lead\u3001developer \u6216 developer/checker\uFF09\u3002\u66F4\u9AD8\u4F18\u5148\u7EA7\u6307\u4EE4\u4E0E\u5B89\u5168\u7B56\u7565\u7EE7\u7EED\u751F\u6548\u3002";
var LEAD_NAMING_POLICY = "\u521B\u5EFA\u6210\u5458\u524D\u5148\u67E5\u627E\u5E76\u590D\u7528\u5DF2\u6709\u804C\u8D23\u3002\u786E\u9700\u8C03\u7528 subagent \u6216 subagent_fork \u521B\u5EFA\u6210\u5458\u65F6\uFF0Cname \u6309\u957F\u671F\u53EF\u590D\u7528\u89D2\u8272\u547D\u540D\uFF0C\u5982 researcher\u3001developer\u3001tester\u3001reviewer\uFF1B\u907F\u514D\u5177\u4F53\u4EFB\u52A1\u3001\u9879\u76EE\u3001\u6587\u4EF6\u3001\u7F16\u53F7\u6216\u65E5\u671F\u3002name \u5FC5\u987B\u4E3A\u5C0F\u5199 ASCII \u5B57\u6BCD\u5F00\u5934\u3001\u4EC5\u542B\u5C0F\u5199\u5B57\u6BCD/\u6570\u5B57/\u8FDE\u5B57\u7B26\uFF0C\u6700\u591A 32 \u5B57\u7B26\uFF0C\u4E0D\u80FD\u4E3A lead\uFF1B\u4E0D\u8981\u7528\u4E2D\u6587\u4F5C name\u3002\u5F53\u524D\u4EFB\u52A1\u653E\u5728 prompt\uFF0C\u804C\u8D23\u7B80\u4ECB\u653E\u5728 description\u3002\u5DF2\u6709\u6210\u5458\u4E0D\u6539\u540D\uFF1B\u540E\u7EED\u540C\u7C7B\u4EFB\u52A1\u7EE7\u7EED\u590D\u7528\u540C\u4E00\u6210\u5458\u3002";
function policyFor(config, role, kind) {
  const prompt = role === "lead" ? config.mode === "coordinator" ? config.coordinatorPrompt : config.balancedPrompt : role === "teammate" ? config.memberPrompt : "";
  const child = kind === "descendant" ? "\u4F60\u662F\u5D4C\u5957\u534F\u4F5C\u6210\u5458\uFF0C\u5411\u76F4\u63A5\u59D4\u6D3E\u4F60\u7684\u4E0A\u7EA7\u6216\u56E2\u961F\u770B\u677F\u6C47\u62A5\u7ED3\u679C\uFF0C\u4E0D\u8981\u8D8A\u7EA7\u91CD\u590D\u5206\u914D\u4E3B\u7EBF\u4EFB\u52A1\u3002" : "";
  return [SHARED_POLICY, role === "lead" ? LEAD_NAMING_POLICY : "", prompt, child].filter(Boolean).join("\n\n");
}
var DENIAL = "Team mode: do not call wait_agent to block. Check status with list_agents and team_task_list, coordinate on the Team board, and continue independent work or end your turn to receive completion notices.";
function text(value, key, max, fallback = "") {
  const result = value === void 0 ? fallback : value;
  if (typeof result !== "string" || result.length > max || result.includes("\0")) throw new Error(`${key}: expected text of at most ${max} characters`);
  return result.trim();
}
function createRoleManager({ resolveMember: resolveMember2, listMembers: listMembers2, table, capacity = () => ({}) }) {
  let chain = Promise.resolve();
  const serialize = (work) => {
    const next = chain.then(work);
    chain = next.catch(() => {
    });
    return next;
  };
  const key = (team, target2) => `${team}--${target2}`;
  function membership(agent) {
    const member = resolveMember2(agent);
    if (!member) throw new Error("This Agent is not in an active Agent Teamwork session. Enable Agent Teamwork on the root conversation.");
    return member;
  }
  function profile(team, member) {
    const stored = table.get(key(team, member.name));
    if (stored && stored.memberId !== member.id) throw new Error("Stored role identity does not match the team roster");
    return {
      target: member.name,
      memberId: member.id,
      status: member.status,
      displayName: stored?.displayName ?? member.name,
      description: stored?.description ?? member.description ?? "",
      instructions: stored?.instructions ?? "",
      revision: stored?.revision ?? 0,
      ...member.model ? { model: member.model } : {},
      diagnostics: member.diagnostics ?? []
    };
  }
  async function list(agent, signal) {
    const m = membership(agent);
    const members = (await listMembers2(m.id, signal)).filter((x) => x.role === "teammate");
    return {
      teamId: m.id,
      caller: m.name,
      canEdit: m.role === "lead",
      ...capacity(agent),
      members: members.map((x) => profile(m.id, x))
    };
  }
  async function update(agent, args, signal) {
    return serialize(async () => {
      signal?.throwIfAborted();
      const m = membership(agent);
      if (m.role !== "lead") throw new Error("Only the Team Lead can edit member roles.");
      if (!Number.isSafeInteger(args.expectedRevision) || args.expectedRevision < 0) throw new Error("expectedRevision must come from team_roles(list).");
      const members = await listMembers2(m.id, signal);
      const member = members.find((x) => x.name === args.target && x.role === "teammate");
      if (!member) throw new Error("Unknown teammate target. Use team_roles(list).");
      if (member.status === "failed" || member.status === "provisioning") throw new Error("Cannot edit a failed or provisioning member.");
      const old = profile(m.id, member);
      if (old.revision !== args.expectedRevision) throw new Error("Role changed elsewhere. Reload before saving.");
      const displayName = text(args.displayName, "displayName", 64, old.displayName);
      if (!displayName) throw new Error("Display name must not be empty.");
      const record = {
        teamId: m.id,
        target: member.name,
        memberId: member.id,
        displayName,
        description: text(args.description, "description", 200, old.description),
        instructions: text(args.instructions, "instructions", 4e3, old.instructions),
        revision: old.revision + 1,
        updatedAt: Date.now()
      };
      await table.put(key(m.id, member.name), record);
      return {
        saved: true,
        effective: "next-model-request",
        wokeMember: false,
        member: profile(m.id, member),
        note: "Internal target, model, permissions and conversation are unchanged."
      };
    });
  }
  function context(agent) {
    const m = resolveMember2(agent);
    if (!m) return "";
    if (m.role === "lead") {
      const configured = [];
      if (typeof table.entries === "function") {
        for (const [, record] of table.entries()) {
          if (record?.teamId === m.id && record.revision > 0) {
            configured.push({ target: record.target, displayName: record.displayName, description: record.description, revision: record.revision });
          }
        }
      }
      return configured.length ? "Current editable Team roles (use immutable targets to identify members):\n" + JSON.stringify(configured) : "";
    }
    const stored = table.get(key(m.id, m.name));
    if (!stored || stored.memberId !== agent.id || !stored.revision) return "";
    return `Current role settings, revision ${stored.revision}. They supersede prior job descriptions, not safety/tool policy. Your immutable Team target remains ${stored.target}.
` + JSON.stringify({ displayName: stored.displayName, description: stored.description, instructions: stored.instructions });
  }
  async function operate(agent, args, signal) {
    if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("Expected an object.");
    const permitted = /* @__PURE__ */ new Set(["action", "target", "expectedRevision", "displayName", "description", "instructions"]);
    for (const name of Object.keys(args)) if (!permitted.has(name)) throw new Error(`Unknown field: ${name}`);
    if (args.action === "list") return await list(agent, signal);
    if (args.action === "update") return await update(agent, args, signal);
    throw new Error("action must be list or update.");
  }
  return { list, context, operate, drain: () => chain };
}

// management/config.js
var Config = Schema.object({
  defaultTeamEnabled: Schema.boolean().default(true).description("\u65B0\u5EFA\u6839\u4F1A\u8BDD\uFF08\u542B\u666E\u901A\u5206\u652F\uFF09\u65F6\u9ED8\u8BA4\u81EA\u52A8\u5F00\u542F\u300C\u667A\u80FD\u4F53\u56E2\u961F\u534F\u4F5C\u300D\uFF1B\u4E0D\u5F71\u54CD\u6062\u590D\u7684\u5386\u53F2\u4F1A\u8BDD\u3001\u5DF2\u624B\u52A8\u5173\u95ED\u7684\u4F1A\u8BDD\u4E0E\u5B50 Agent\u3002").volatile(),
  unifiedBoardMessaging: Schema.boolean().default(true).description("\u542F\u7528\u56E2\u961F\u6A21\u5F0F\u65F6\u5C06\u6210\u5458\u95F4\u6D88\u606F\u7EDF\u4E00\u6536\u655B\u81F3\u5171\u4EAB\u56E2\u961F\u770B\u677F\uFF08board_post\uFF09\uFF0C\u9690\u85CF\u5E76\u62E6\u622A\u76F4\u63A5 send_message\u3002\u4E0D\u5F71\u54CD\u666E\u901A\u4F1A\u8BDD\u3002").volatile(),
  managementEnabled: Schema.boolean().default(true).description("\u542F\u7528\u56E2\u961F\u7BA1\u7406\u6269\u5C55\uFF08\u53EF\u7F16\u8F91\u6210\u5458\u89D2\u8272\u3001\u534F\u8C03\u6A21\u5F0F\u63D0\u793A\u8BCD\u3001\u6210\u5458\u6A21\u578B\u5207\u6362\u3001\u5931\u8D25\u4E0A\u62A5\u4E0E\u9632\u963B\u585E\u5B88\u536B\uFF09\u3002\u4EC5\u5BF9\u542F\u7528\u300C\u667A\u80FD\u4F53\u56E2\u961F\u534F\u4F5C\u300D\u7684\u4F1A\u8BDD\u751F\u6548\u3002").volatile(),
  mode: Schema.union(["coordinator", "balanced"]).default("coordinator").description("\u4E3B\u4F1A\u8BDD\u5DE5\u4F5C\u6A21\u5F0F\uFF1Acoordinator \u9ED8\u8BA4\u534F\u8C03\u5E76\u59D4\u6D3E\u6267\u884C\uFF1Bbalanced \u6309\u9700\u59D4\u6D3E\u3002\u4EC5\u5728\u542F\u7528\u300C\u667A\u80FD\u4F53\u56E2\u961F\u534F\u4F5C\u300D\u7684\u4F1A\u8BDD\u4E2D\u751F\u6548\u3002").volatile(),
  coordinatorPrompt: Schema.string().max(12e3).default(COORDINATOR_PROMPT).description("\u9ED8\u8BA4\u534F\u8C03\u6A21\u5F0F\u7684\u8D1F\u8D23\u4EBA\u63D0\u793A\u8BCD\u3002\u4EC5\u5E94\u7528\u4E8E\u542F\u7528\u56E2\u961F\u6A21\u5F0F\u7684 Lead\uFF0C\u53EF\u7F16\u8F91\u6216\u6062\u590D\u7EE7\u627F\u9ED8\u8BA4\u503C\u3002").volatile(),
  balancedPrompt: Schema.string().max(12e3).default(BALANCED_PROMPT).description("\u6309\u9700\u59D4\u6D3E\u6A21\u5F0F\u7684\u8D1F\u8D23\u4EBA\u63D0\u793A\u8BCD\u3002\u4EC5\u5E94\u7528\u4E8E\u542F\u7528\u56E2\u961F\u6A21\u5F0F\u7684 Lead\u3002").volatile(),
  memberPrompt: Schema.string().max(12e3).default(MEMBER_PROMPT).description("\u56E2\u961F\u6210\u5458\u901A\u7528\u63D0\u793A\u8BCD\u3002\u4E24\u4E2A\u6A21\u5F0F\u4E0B\u90FD\u5E94\u7528\u4E8E\u542F\u7528\u56E2\u961F\u6A21\u5F0F\u7684\u6267\u884C\u6210\u5458\uFF0C\u4E0D\u5E94\u7528\u4E8E Lead\u3002").volatile()
});
var readField = (field, fallback) => field && typeof field.get === "function" ? field.get() : field ?? fallback;
function readBooleanConfig(config, key, fallback = true) {
  return Boolean(readField(config?.[key], fallback));
}
function readPolicyConfig(config) {
  return {
    mode: readField(config?.mode, "coordinator"),
    coordinatorPrompt: readField(config?.coordinatorPrompt, COORDINATOR_PROMPT),
    balancedPrompt: readField(config?.balancedPrompt, BALANCED_PROMPT),
    memberPrompt: readField(config?.memberPrompt, MEMBER_PROMPT)
  };
}

// management/index.js
import { z as z2 } from "zod";

// board/contract.js
import { z } from "zod";
var PACKAGE = "@local/dsh-agent-team-fork";
var obj = z.strictObject;
var id = z.string().min(1);
var seq = z.number().int().nonnegative();
var time = z.iso.datetime();
var targetPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)*$/;
var target = z.string().max(128).regex(targetPattern);
var text2 = z.string().min(1).max(16e3).refine((s) => !!s.trim(), "message is blank");
var status = z.enum(["pending", "in_progress", "blocked", "done"]);
var title = z.string().max(120);
var goal = z.string().max(2e3);
var groupFields = { id, title, status, owners: z.array(target), summary: goal };
var groupInput = obj({ ...groupFields, updatedAt: time.optional() });
var bulk = { title: title.optional(), goal: goal.optional(), groups: z.array(groupInput).max(32).optional() };
var milestone = obj({ text: text2, groupId: id.optional() });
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
  text: text2,
  mentions: z.array(target),
  deliveries: z.array(obj({ target, status: z.enum(["delivered", "failed"]), error: z.string().optional() })),
  images: z.array(imageRefSchema).max(4).optional()
});
var memberSchema = obj({
  id,
  name: target,
  role: z.enum(["lead", "teammate"]),
  status: z.enum(["running", "inactive", "provisioning", "failed"]),
  parentId: id.optional(),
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
  writeScopes: z.array(z.string()),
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
  postUserMessage: session.extend({ message: text2, mentions: z.array(target).optional(), notify: z.boolean().optional() }),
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

// board/team-runtime.js
var CORDIS_ORIGINAL = /* @__PURE__ */ Symbol.for("cordis.original");
function unwrapCordis(value) {
  return value && typeof value === "object" && CORDIS_ORIGINAL in value ? value[CORDIS_ORIGINAL] : value;
}
function sameRef(a, b) {
  return a === b || unwrapCordis(a) === unwrapCordis(b);
}
function isExpectedSubagentAbsence(error) {
  const code = error?.code;
  return code === "UNAUTHORIZED" || code === "CONTINUATION_UNAVAILABLE";
}
function isTeamEnabled(ctx, agent) {
  if (!agent || typeof agent.id !== "string" || !sameRef(ctx.agents.get(agent.id), agent)) return false;
  try {
    return ctx.agentTeams.isEnabled(agent) === true;
  } catch (error) {
    if (isExpectedSubagentAbsence(error)) return false;
    throw error;
  }
}
function resolveMember(ctx, agent) {
  if (!agent || typeof agent.id !== "string" || !sameRef(ctx.agents.get(agent.id), agent)) return void 0;
  try {
    const root = ctx.subagents.rootOf(agent);
    if (!root || !sameRef(ctx.agents.get(root.id), root)) return void 0;
    if (ctx.agentTeams.isEnabled(root) !== true) return void 0;
    const names = ctx.subagents.namesOf(agent);
    const self = typeof names?.self === "string" && names.self.length <= 128 && targetPattern.test(names.self) ? names.self : sameRef(root, agent) ? "lead" : void 0;
    if (!self) return void 0;
    return {
      id: root.id,
      root,
      name: self,
      role: sameRef(root, agent) ? "lead" : "teammate",
      ...names?.parent === void 0 ? {} : { parentName: names.parent }
    };
  } catch (error) {
    if (isExpectedSubagentAbsence(error)) return void 0;
    throw error;
  }
}
function modelFromAgent(agent) {
  try {
    const sel = agent?.model?.current?.();
    if (sel && typeof sel.provider === "string" && sel.provider && typeof sel.model === "string" && sel.model) {
      return { model: `${sel.provider}/${sel.model}` };
    }
  } catch {
  }
  return {};
}
function validMemberName(entry) {
  const candidate = entry.path ?? entry.id;
  if (typeof candidate === "string" && candidate.length > 0 && candidate.length <= 128 && targetPattern.test(candidate)) {
    return candidate;
  }
  if (typeof entry.id === "string" && entry.id.length > 0 && entry.id.length <= 128 && targetPattern.test(entry.id)) {
    return entry.id;
  }
  return void 0;
}
async function listMembers(ctx, rootId, signal) {
  const leadAgent = ctx.agents.get(rootId);
  const members = [{
    id: rootId,
    name: "lead",
    role: "lead",
    status: leadAgent?.status === "running" ? "running" : "inactive",
    ...modelFromAgent(leadAgent)
  }];
  const descendants = await ctx.subagents.listDescendants(rootId, signal);
  for (const entry of descendants) {
    if (entry?.kind !== "child" || entry.mode !== "continuable") continue;
    const name = validMemberName(entry);
    if (!name) continue;
    const live = ctx.agents.get(entry.id);
    members.push({
      id: entry.id,
      name,
      role: "teammate",
      status: live?.status === "running" ? "running" : "inactive",
      ...entry.parentId ? { parentId: entry.parentId } : {},
      ...entry.label ? { description: entry.label } : {},
      ...modelFromAgent(live)
    });
  }
  return members;
}
function mapTasks(tasks) {
  return (tasks ?? []).map((task) => {
    const ownerName = task.ownerName || task.ownerId;
    return {
      id: task.id,
      revision: task.revision,
      subject: task.subject || task.id,
      description: task.description ?? "",
      status: task.status,
      blockedBy: [...task.blockedBy ?? []],
      writeScopes: [...task.writeScopes ?? []],
      ...ownerName ? { ownerName } : {},
      ready: Boolean(task.ready),
      writeScopeWarnings: [...task.writeScopeWarnings ?? []],
      archived: task.archived ?? false,
      ...task.archivedAt === void 0 ? {} : { archivedAt: task.archivedAt }
    };
  });
}

// management/model.js
import { parentAgentOptionsForDelegation } from "@deepseek-ai/dsh-subagent";
function object(value, allowed, required = []) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected a JSON object.");
  for (const key of Object.keys(value)) if (!allowed.includes(key)) throw new Error(`Unknown field: ${key}`);
  for (const key of required) if (!Object.hasOwn(value, key)) throw new Error(`Missing field: ${key}`);
}
function id2(value, name) {
  if (typeof value !== "string" || !value || value.length > 256 || value.trim() !== value || /[\p{Cc}\p{Cf}]/u.test(value)) {
    throw new Error(`${name}: expected a non-empty identifier (max 256 characters).`);
  }
  return value;
}
function selection(value) {
  if (value === null) return null;
  object(value, ["provider", "model", "reasoningEffort"], ["provider", "model"]);
  const result = { provider: id2(value.provider, "provider"), model: id2(value.model, "model") };
  if (value.reasoningEffort !== void 0) result.reasoningEffort = id2(value.reasoningEffort, "reasoningEffort");
  return result;
}
var equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function parentRouteOf(agent) {
  try {
    const inherited = parentAgentOptionsForDelegation(agent);
    if (inherited?.provider && inherited?.model) {
      return { provider: inherited.provider, model: inherited.model };
    }
  } catch {
  }
  try {
    const current = agent?.model?.current?.();
    if (current?.provider && current?.model) {
      return { provider: current.provider, model: current.model };
    }
  } catch {
  }
  return void 0;
}
function createTeamModelManager(ctx) {
  let chain = Promise.resolve();
  const lifetime = new AbortController();
  function requireLead(caller) {
    if (lifetime.signal.aborted) throw new Error("Team model control is closed.");
    if (!caller || !sameRef(ctx.agents.get(caller.id), caller)) throw new Error("Caller is no longer the exact live Agent.");
    const membership = resolveMember(ctx, caller);
    if (!membership || membership.role !== "lead" || !sameRef(membership.root, caller)) {
      throw new Error("Only the exact Team Lead in an active Agent Teamwork session can select a member model.");
    }
    return membership;
  }
  function readRoutePolicy(caller) {
    const parentRoute = parentRouteOf(caller);
    const service = ctx.get?.("subagentModelSelection");
    if (service && typeof service.allowedRoutes === "function") {
      const allowed = service.allowedRoutes();
      if (allowed !== void 0) {
        return {
          status: "allowed",
          explicitSelection: true,
          routes: allowed.map((r) => ({ provider: r.provider, model: r.model })),
          ...parentRoute ? { parentRoute } : {},
          source: "settings"
        };
      }
      return {
        status: "disabled",
        explicitSelection: false,
        routes: parentRoute ? [parentRoute] : [],
        ...parentRoute ? { parentRoute } : {},
        source: "parent-route",
        reason: "subagentModelSelection is disabled in Host settings; only the parent route is permitted."
      };
    }
    return {
      status: "unconfigured",
      explicitSelection: false,
      routes: parentRoute ? [parentRoute] : [],
      ...parentRoute ? { parentRoute } : {},
      source: "parent-route",
      reason: "subagentModelSelection service is not mounted; only the parent route is permitted."
    };
  }
  function assertAuthorized(caller, next) {
    const policy = readRoutePolicy(caller);
    if (policy.routes.some((r) => r.provider === next.provider && r.model === next.model)) return policy;
    throw new Error(`Model selection "${next.provider}/${next.model}" is not authorized (${policy.status}): ${policy.reason ?? "requested route is not in allowedModels"}`);
  }
  async function resolveTeammate(caller, target2, signal) {
    const membership = requireLead(caller);
    const members = await listMembers(ctx, membership.id, signal);
    const member = members.find((row) => row.role === "teammate" && row.name === target2);
    if (!member) throw new Error("Unknown teammate target. Use list_agents or team_roles(list).");
    if (member.status === "failed" || member.status === "provisioning") throw new Error("Cannot select a failed or provisioning member.");
    return { membership, member };
  }
  async function inspect(caller, target2, signal) {
    signal.throwIfAborted();
    const found = await resolveTeammate(caller, target2, signal);
    const child = ctx.agents.get(found.member.id);
    if (child) {
      const current = child.model?.current?.() ?? null;
      return { ...found, child, current: current ? selection(current) : null };
    }
    const query = ctx.get?.("sessionQuery");
    if (!query) throw new Error("Member is cold (not live); cold observation service is unavailable.");
    const observation = await query.observeSession(found.member.id, { signal, projectionMode: "all" });
    try {
      signal.throwIfAborted();
      const view = observation.projections?.values?.modelSelection;
      if (!view || !Object.hasOwn(view, "next")) throw new Error("Cold member modelSelection projection is unavailable.");
      const current = view.next ? selection(view.next) : null;
      return { ...found, child: null, current, asOfSeq: observation.cursor };
    } finally {
      observation[Symbol.dispose]();
    }
  }
  function operate(caller, args, signal) {
    const fields = ["action", "target", "expectedSelection", "provider", "model", "reasoningEffort", "wake"];
    object(args, fields, ["action", "target"]);
    id2(args.target, "target");
    if (!["status", "routes", "set"].includes(args.action)) throw new Error("action must be status, routes or set.");
    if (args.action !== "set" && Object.keys(args).some((key) => !["action", "target"].includes(key))) {
      throw new Error("status/routes accept only action and target.");
    }
    if (args.action === "set") {
      object(args, fields, ["provider", "model"]);
      if (Object.hasOwn(args, "expectedSelection")) selection(args.expectedSelection);
      selection({
        provider: args.provider,
        model: args.model,
        ...args.reasoningEffort === void 0 ? {} : { reasoningEffort: args.reasoningEffort }
      });
      if (args.wake !== void 0 && typeof args.wake !== "boolean") throw new Error("wake must be boolean.");
    }
    const request = structuredClone(args);
    const combined = AbortSignal.any([lifetime.signal, ...signal ? [signal] : []]);
    const work = async () => {
      if (request.action === "routes") {
        const found = await resolveTeammate(caller, request.target, combined);
        const policy = readRoutePolicy(caller);
        return { ...policy, target: request.target, memberId: found.member.id, live: !!ctx.agents.get(found.member.id), writable: false };
      }
      if (request.action === "status") {
        const start2 = await inspect(caller, request.target, combined);
        return {
          target: request.target,
          memberId: start2.member.id,
          selection: start2.current,
          live: !!start2.child,
          ...!start2.child ? { asOfSeq: start2.asOfSeq, requiresWake: false } : {}
        };
      }
      const next = selection({
        provider: request.provider,
        model: request.model,
        ...request.reasoningEffort === void 0 ? {} : { reasoningEffort: request.reasoningEffort }
      });
      assertAuthorized(caller, next);
      let start;
      if (Object.hasOwn(request, "expectedSelection")) {
        start = await inspect(caller, request.target, combined);
        const expected = selection(request.expectedSelection);
        if (!equal(start.current, expected)) throw new Error("Model selection changed. Read status again before switching.");
      } else {
        start = await resolveTeammate(caller, request.target, combined);
      }
      const selected = await ctx.subagents.selectModel(start.member.id, next, { kind: "ancestor", agent: caller }, combined);
      return {
        applied: true,
        saved: true,
        memberId: start.member.id,
        target: request.target,
        selection: selected,
        effective: "next-unprepared-model-step",
        wokeMember: false,
        changedGlobalDefault: false,
        durability: "flushed"
      };
    };
    const nextRun = chain.then(work);
    chain = nextRun.catch(() => {
    });
    return nextRun;
  }
  return {
    operate,
    close() {
      lifetime.abort(new Error("Team model control unloaded."));
      return chain;
    }
  };
}
var TEAM_MODEL_TOOL = {
  name: "team_member_model",
  host: "independent",
  description: "Read or change an existing teammate model (live or cold, without waking) after the user requests it. Lead only; preserves context and global defaults.",
  parameters: {
    type: "object",
    additionalProperties: false,
    required: ["action", "target"],
    properties: {
      action: { type: "string", enum: ["status", "routes", "set"] },
      target: { type: "string", description: "Immutable teammate target in this Team (from list_agents or team_roles)." },
      provider: { type: "string", description: "LLM provider ID; required for set." },
      model: { type: "string", description: "Exact advertised model ID; required for set." },
      reasoningEffort: { type: "string", description: "Explicit supported effort; omission means model default." },
      wake: { type: "boolean", description: "Optional backward-compatibility flag; DSH 0.3.0 updates cold members without waking." }
    }
  }
};

// management/hierarchy.js
import { delegationDepthOf } from "@deepseek-ai/dsh-subagent";
var validDepth = (n) => Number.isSafeInteger(n) && n >= 0 && !Object.is(n, -0);
function readDepth(agent) {
  try {
    const value = delegationDepthOf(agent);
    if (validDepth(value)) return value;
  } catch {
  }
  const stored = agent?.session?.header?.delegationDepth;
  const runtime = agent?.options?.subagentDepth;
  if (stored !== void 0 && !validDepth(stored) || runtime !== void 0 && !validDepth(runtime)) return null;
  return Math.max(stored ?? 0, runtime ?? 0);
}
function classify(ctx, agent) {
  try {
    if (!agent || typeof agent.id !== "string" || !sameRef(ctx.agents.get(agent.id), agent) || !agent.session?.header) {
      return { kind: "unknown", depth: null };
    }
    const depth = readDepth(agent);
    if (depth === null) return { kind: "unknown", depth: null };
    const member = resolveMember(ctx, agent);
    if (!member) return { kind: "unknown", depth };
    if (member.role === "lead" && sameRef(member.root, agent) && depth === 0) return { kind: "root", depth: 0 };
    if (member.role === "teammate" && depth === 1) return { kind: "level1", depth: 1 };
    if (member.role === "teammate" && depth >= 2) return { kind: "descendant", depth };
    return { kind: "unknown", depth };
  } catch {
    return { kind: "unknown", depth: null };
  }
}
function delegationState(ctx, agent) {
  const identity = classify(ctx, agent);
  const service = ctx.get?.("subagents") ?? ctx.subagents;
  let defaultMaxDepth = null;
  let capacity = null;
  if (service && typeof service.resolveMaxDepth === "function") {
    try {
      const value = service.resolveMaxDepth();
      if (validDepth(value)) defaultMaxDepth = value;
    } catch {
    }
  }
  if (service && typeof service.capacityOf === "function" && agent) {
    try {
      capacity = service.capacityOf(agent);
    } catch {
    }
  }
  return {
    ...identity,
    defaultMaxDepth,
    ...capacity ? { capacity } : {},
    eligible: identity.kind !== "unknown" && defaultMaxDepth !== null && identity.depth !== null && identity.depth < defaultMaxDepth
  };
}
function guardDecision(ctx, blocked, denial, exec) {
  if (!isTeamEnabled(ctx, exec.agent)) return void 0;
  if (blocked.includes(exec.name)) return denial;
  return void 0;
}

// management/fork-config.js
var FORK_PACKAGE = "@local/dsh-agent-team-fork";
var FORK_BOARD_ROW_ID = "fork-board";
var ACTIVE_FIBER_STATE = 2;
function entries(ctx) {
  if (!ctx?.configEditor || typeof ctx.configEditor.entries !== "function") return [];
  return ctx.configEditor.entries();
}
function activeEntry(ctx, id3, name, label) {
  const matches = entries(ctx).filter((entry2) => entry2?.options?.id === id3);
  if (matches.length === 0) throw new Error(`${label} configuration is unavailable (missing active row ${id3}).`);
  if (matches.length > 1) throw new Error(`${label} configuration is ambiguous (${matches.length} rows with id ${id3}).`);
  const entry = matches[0];
  if (entry.options?.name !== name) {
    throw new Error(`${label} row ${id3} is bound to ${String(entry.options?.name)}, expected ${name}.`);
  }
  if (!entry.fiber || entry.fiber.state !== ACTIVE_FIBER_STATE) {
    throw new Error(`${label} row ${id3} is not active.`);
  }
  return entry;
}
function forkBoardConfigEntry(ctx) {
  return activeEntry(ctx, FORK_BOARD_ROW_ID, FORK_PACKAGE, "Fork Team board");
}

// management/coordination.js
var modes = /* @__PURE__ */ new Set(["coordinator", "balanced"]);
var coordinationScope = "profile-wide";
var coordinationBoundary = "Root execution constraints are behavioral guidance, not an OS sandbox; custom prompts and higher-priority instructions still apply.";
function createCoordinationManager(ctx, config) {
  let changing = false;
  function authorize(agent) {
    if (classify(ctx, agent).kind !== "root") throw new Error("Only the exact live depth-zero Team Lead may inspect or change coordination mode.");
  }
  function entry() {
    return forkBoardConfigEntry(ctx);
  }
  function currentMode() {
    return readPolicyConfig(config).mode;
  }
  function status2(agent) {
    authorize(agent);
    const row = entry();
    const mode = currentMode();
    if (!modes.has(mode)) throw new Error("Current coordination mode is unknown.");
    return { mode, scope: coordinationScope, boundary: coordinationBoundary, entryAvailable: !!row };
  }
  async function operate(agent, args, signal) {
    if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("Expected an object.");
    const allowed = args.action === "set" ? ["action", "mode", "expectedMode"] : ["action"];
    if (Object.keys(args).some((k) => !allowed.includes(k))) throw new Error("Unexpected coordination mode field.");
    if (args.action === "status") return status2(agent);
    if (args.action !== "set" || !modes.has(args.mode) || !modes.has(args.expectedMode)) throw new Error("Use status or set with mode and expectedMode.");
    if (changing) throw new Error("Another coordination mode change is in progress.");
    const requested = args.mode, expected = args.expectedMode;
    changing = true;
    try {
      signal?.throwIfAborted();
      const before = status2(agent);
      const selectedEntry = entry();
      if (before.mode !== expected) throw new Error("Coordination mode changed; read status and retry.");
      if (before.mode === requested) return { changed: false, ...before };
      await ctx.configEditor.edit(selectedEntry, (current, inherited) => {
        signal?.throwIfAborted();
        authorize(agent);
        if (entry() !== selectedEntry) throw new Error("Configuration entry was replaced; retry.");
        const effective = current.mode ?? inherited.mode ?? "coordinator";
        if (effective !== expected || currentMode() !== expected) throw new Error("Coordination mode changed; read status and retry.");
        return { ...current, mode: requested };
      });
      const after = status2(agent);
      if (after.mode !== requested) throw new Error("Mode change was persisted but reconciliation is unconfirmed; check status before retrying.");
      return { changed: true, ...after, promptsPreserved: true };
    } finally {
      changing = false;
    }
  }
  return { status: status2, operate };
}

// management/failures.js
import { randomUUID } from "node:crypto";
var WINDOW_MS = 1e4;
var HARD = /(?:AUTH|UNAUTHORIZED|FORBIDDEN|QUOTA_EXHAUSTED|CONTEXT_WINDOW_EXCEEDED|MODEL_SWITCH_COMPACTION_FAILED|INVALID_REQUEST)/;
var MAX_CODES = 4;
var bounded = (value, max) => typeof value === "string" ? value.split(/[\r\n]/, 1)[0].replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, max) : "";
function createFailureReporter(ctx, { windowMs = WINDOW_MS } = {}) {
  const entries2 = /* @__PURE__ */ new Map();
  let closed = false;
  function live(agent, session2) {
    if (closed || !agent || !sameRef(ctx.agents.get(agent.id), agent) || agent.session !== session2) return;
    const member = resolveMember(ctx, agent);
    if (member?.role !== "teammate" || !member.root || !sameRef(ctx.agents.get(member.root.id), member.root)) return;
    return member;
  }
  function schedule(entry) {
    if (entry.timer || closed) return;
    entry.timer = setTimeout(() => {
      entry.timer = void 0;
      flush(entry);
    }, windowMs);
    entry.timer.unref?.();
  }
  function text3(entry) {
    const parts = [...entry.codes.entries()].map(([code, item]) => `${code}\xD7${item.count}: ${item.message}`);
    if (entry.other) parts.push(`\u5176\u4ED6\xD7${entry.other}`);
    return `\u6210\u5458 ${entry.name} \u56DE\u5408\u5931\u8D25\uFF08${new Date(entry.time).toISOString()}\uFF1B\u8FDE\u7EED ${entry.consecutive} \u6B21\uFF0C\u672C\u7A97\u53E3 ${entry.count} \u6B21\uFF09\uFF1A${parts.join("\uFF1B")}\u3002\u8BF7\u5411\u7528\u6237\u8BF4\u660E\u9519\u8BEF\u53CA\u5F71\u54CD\uFF0C\u518D\u7B49\u5F85\u6307\u793A\u6216\u6309\u5DF2\u6709\u6388\u6743\u5904\u7406\u3002`;
  }
  function owner(entry) {
    if (closed || !sameRef(ctx.agents.get(entry.root.id), entry.root) || entry.root.session !== entry.rootSession) return;
    if (entry.root.ctx?.fiber?.uid === null || entry.root.ctx?.fiber?.state === 5) return;
    const lead = resolveMember(ctx, entry.root);
    if (lead?.role !== "lead") return;
    return { status: entry.root.status };
  }
  function flush(entry) {
    if (closed || !entry.count || entry.sending || entry.deliveryUnconfirmed) return;
    try {
      const lead = owner(entry);
      if (!lead) {
        entries2.delete(entry.memberId);
        return;
      }
      if (!entry.hard && lead.status !== "running") return;
      const message = {
        id: randomUUID(),
        role: "user",
        content: [{ type: "text", text: text3(entry) }],
        source: { kind: "local-team-failure", form: "notice", summary: bounded(`\u6210\u5458 ${entry.name} \u56DE\u5408\u5931\u8D25`, 120) }
      };
      entry.sending = true;
      entry.root.send(message, "next-step", entry.hard);
      entry.count = 0;
      entry.codes.clear();
      entry.other = 0;
      entry.hard = false;
    } catch (error) {
      entry.deliveryUnconfirmed = true;
      entry.count = 0;
      entry.codes.clear();
      entry.other = 0;
      entry.hard = false;
      if (!closed) ctx.logger.warn(`Team management: failure report delivery unconfirmed for ${entry.name}; no automatic retry: ${bounded(error?.message, 120) || "unknown"}`);
    } finally {
      entry.sending = false;
    }
  }
  function observe(session2, event) {
    if (closed || event?.type !== "turn/end" || !Number.isSafeInteger(event.seq) || !Number.isSafeInteger(event.data?.turn)) return;
    const agent = ctx.agents.get(session2?.id);
    try {
      const member = live(agent, session2);
      if (!member) return;
      let entry = entries2.get(agent.id);
      if (entry && (!sameRef(entry.root, member.root) || entry.name !== member.name)) {
        clearTimeout(entry.timer);
        entries2.delete(agent.id);
        entry = void 0;
      }
      if (!entry) {
        entry = { memberId: agent.id, root: member.root, rootSession: member.root.session, name: member.name, lastSeq: -1, consecutive: 0, count: 0, codes: /* @__PURE__ */ new Map(), other: 0, hard: false };
        entries2.set(agent.id, entry);
      }
      if (event.seq <= entry.lastSeq) return;
      entry.lastSeq = event.seq;
      if (event.data.reason?.kind !== "error") {
        entry.consecutive = 0;
        delete entry.lastFailure;
        return;
      }
      entry.deliveryUnconfirmed = false;
      const error = event.data.reason.error;
      const code = bounded(error?.code, 64) || "UNKNOWN";
      const message = bounded(error?.message, 160) || "\u65E0\u539F\u56E0";
      entry.time = Number.isFinite(event.time) && Math.abs(event.time) <= 864e13 ? event.time : Date.now();
      entry.consecutive++;
      entry.count++;
      entry.hard ||= HARD.test(code.toUpperCase());
      entry.lastFailure = { code, message: bounded(error?.message, 120) || "\u65E0\u539F\u56E0", time: new Date(entry.time).toISOString(), consecutive: entry.consecutive, windowCount: entry.count };
      const existing = entry.codes.get(code);
      if (existing) {
        existing.count++;
        existing.message = message;
      } else if (entry.codes.size < MAX_CODES) entry.codes.set(code, { count: 1, message });
      else entry.other++;
      schedule(entry);
    } catch (error) {
      if (!closed) ctx.logger.warn(`Team management: failure observation unavailable: ${bounded(error?.message, 120) || "unknown"}`);
    }
  }
  function snapshot(root, memberId) {
    const entry = entries2.get(memberId);
    if (!entry?.lastFailure || !sameRef(entry.root, root)) return;
    try {
      if (!owner(entry)) return;
      return { ...entry.lastFailure, ...entry.deliveryUnconfirmed ? { delivery: "unconfirmed" } : {} };
    } catch {
      return;
    }
  }
  function status2({ agent, status: status3 }) {
    if (closed || status3 !== "running") return;
    for (const entry of entries2.values()) if (sameRef(entry.root, agent) && !entry.timer && !entry.hard) flush(entry);
  }
  function disposeAgent(agent) {
    for (const [member, value] of entries2) if (sameRef(value.root, agent)) {
      if (value.timer) clearTimeout(value.timer);
      entries2.delete(member);
    }
  }
  function close() {
    closed = true;
    for (const entry of entries2.values()) if (entry.timer) clearTimeout(entry.timer);
    entries2.clear();
  }
  return { observe, status: status2, snapshot, disposeAgent, close };
}

// management/index.js
var WAIT_POLICY = "\u4E0D\u8981\u8C03\u7528 wait_agent \u963B\u585E\u7B49\u5F85\u3002\u7528 list_agents \u548C team_task_list \u67E5\u770B\u72B6\u6001\u540E\u7EE7\u7EED\u72EC\u7ACB\u5DE5\u4F5C\uFF1B\u6210\u5458\u5B8C\u6210\u4F1A\u4EE5\u6D88\u606F\u81EA\u52A8\u9001\u8FBE\uFF0C\u786E\u9700\u7B49\u5F85\u65F6\u7ED3\u675F\u5F53\u524D\u56DE\u5408\u7B49\u5F85\u901A\u77E5\u3002";
var FAILURE_POLICY = "\u6536\u5230\u6210\u5458\u5931\u8D25\u4E0A\u62A5\u540E\uFF0C\u5148\u5411\u7528\u6237\u8BF4\u660E\u8C01\u51FA\u9519\u3001\u9519\u8BEF\u539F\u56E0\u53CA\u5DF2\u77E5\u5F71\u54CD\uFF1B\u4E0D\u8981\u9759\u9ED8\u5FFD\u7565\u6216\u53EA\u8BB0\u65E5\u5FD7\uFF0C\u7B49\u5F85\u7528\u6237\u6307\u793A\u6216\u6309\u5DF2\u6709\u6388\u6743\u5904\u7406\u3002\u7528\u6237\u8BE2\u95EE\u56E2\u961F\u72B6\u6001\u65F6\uFF0C\u82E5\u6210\u5458\u6709 lastFailure\uFF0C\u4E3B\u52A8\u8BF4\u660E\u8C01\u51FA\u9519\u3001\u9519\u8BEF\u539F\u56E0\u53CA\u5DF2\u77E5\u5F71\u54CD\uFF0C\u4E0D\u8981\u53EA\u62A5 running/inactive\u3002";
var TEAM_ONLY_TOOL_DENIAL = "This Team management tool is only available when Agent Teamwork mode is enabled.";
var LEAD_ONLY_TOOL_DENIAL = "Only the Team Lead in an active Agent Teamwork session may call this tool.";
var roleParameters = {
  type: "object",
  additionalProperties: false,
  required: ["action"],
  properties: {
    action: { type: "string", enum: ["list", "update"] },
    target: { type: "string", description: "Immutable teammate target from list; required for update." },
    expectedRevision: { type: "integer", minimum: 0, description: "Revision returned by list; required for update." },
    displayName: { type: "string", maxLength: 64, description: "Editable display label; does not rename the message target." },
    description: { type: "string", maxLength: 200, description: "New responsibility summary." },
    instructions: { type: "string", maxLength: 4e3, description: "Full replacement role instructions. Empty clears them. Takes effect on the next model request without waking the member." }
  }
};
var roleRecordSchema = z2.object({
  teamId: z2.string(),
  target: z2.string(),
  memberId: z2.string(),
  displayName: z2.string().min(1).max(64),
  description: z2.string().max(200),
  instructions: z2.string().max(4e3),
  revision: z2.number().int().min(1),
  updatedAt: z2.number()
}).strict();
async function mountManagement(ctx, config = Config({})) {
  let closing = false;
  let disposed = false;
  let manager;
  const disposers = [];
  const restricted = /* @__PURE__ */ new Map();
  const track = (fn) => {
    if (typeof fn === "function") disposers.push(fn);
  };
  const clearRestriction = (agent) => {
    const dispose2 = restricted.get(agent);
    if (!dispose2) return;
    restricted.delete(agent);
    try {
      dispose2();
    } catch {
    }
  };
  let domain;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    closing = true;
    for (const agent of [...restricted.keys()]) clearRestriction(agent);
    for (const fn of disposers.splice(0).reverse()) {
      try {
        await fn();
      } catch {
      }
    }
    if (domain) {
      const target2 = domain;
      domain = void 0;
      try {
        await manager?.drain();
      } finally {
        await target2.close();
      }
    }
  };
  try {
    domain = await ctx.storageDomain.open({
      name: "local_team_roles",
      version: 1,
      layout: "per-record",
      tables: { members: { valueSchema: roleRecordSchema } }
    });
    const coordination = createCoordinationManager(ctx, config);
    const failures = createFailureReporter(ctx);
    const modelManager = createTeamModelManager(ctx);
    track(() => failures.close());
    track(() => modelManager.close());
    manager = createRoleManager({
      resolveMember: (agent) => resolveMember(ctx, agent),
      listMembers: (rootId, signal) => listMembers(ctx, rootId, signal),
      table: domain.table("members"),
      capacity: (agent) => {
        try {
          const cap = ctx.subagents.capacityOf(agent);
          return { limit: cap.limit, activeTeammates: cap.running };
        } catch {
          return { limit: ctx.subagents.maxActiveSubagents ?? null };
        }
      }
    });
    async function hierarchyStatus(agent, signal) {
      if (classify(ctx, agent).kind !== "root") throw new Error("Only the exact Team Lead can inspect hierarchy status.");
      const members = await listMembers(ctx, agent.id, signal);
      const rows = members.map((row) => {
        const live = ctx.agents.get(row.id);
        const lastFailure = row.role === "teammate" ? failures.snapshot(agent, row.id) : void 0;
        return {
          target: row.name,
          status: row.status,
          ...row.parentId ? { parentId: row.parentId } : {},
          ...live ? delegationState(ctx, live) : { kind: "unknown", depth: null, eligible: false },
          ...lastFailure ? { lastFailure } : {}
        };
      });
      return {
        mode: readPolicyConfig(config).mode,
        boundary: coordinationBoundary,
        caller: delegationState(ctx, agent),
        members: rows
      };
    }
    const jsonOutput = { schema: {}, render: (_args, value) => [{ type: "text", text: JSON.stringify(value) }] };
    const leadOnlyTools = /* @__PURE__ */ new Set(["team_coordination_mode", "team_hierarchy_status", "team_member_model"]);
    const defs = /* @__PURE__ */ new Map([
      ["team_roles", {
        name: "team_roles",
        host: "independent",
        description: "Read editable Team member roles, or update an existing member\u2019s display name, responsibility and instructions. Updates require the Lead and preserve conversation, model, permissions and immutable target. They do not wake the member.",
        parameters: roleParameters,
        output: jsonOutput,
        async execute(args, exec) {
          if (!exec.agent || !isTeamEnabled(ctx, exec.agent)) throw new Error(TEAM_ONLY_TOOL_DENIAL);
          return await manager.operate(exec.agent, args, exec.signal);
        }
      }],
      ["team_coordination_mode", {
        name: "team_coordination_mode",
        host: "independent",
        description: "Read or change the profile-wide Lead coordination mode on explicit user request. Changes preserve custom prompts; Lead only.",
        parameters: {
          type: "object",
          additionalProperties: false,
          required: ["action"],
          properties: {
            action: { type: "string", enum: ["status", "set"] },
            mode: { type: "string", enum: ["coordinator", "balanced"], description: "Required for set." },
            expectedMode: { type: "string", enum: ["coordinator", "balanced"], description: "Current mode from status; required for set." }
          }
        },
        output: jsonOutput,
        async execute(args, exec) {
          if (!exec.agent || classify(ctx, exec.agent).kind !== "root") throw new Error(LEAD_ONLY_TOOL_DENIAL);
          return await coordination.operate(exec.agent, args, exec.signal);
        }
      }],
      ["team_hierarchy_status", {
        name: "team_hierarchy_status",
        host: "independent",
        description: "Read hierarchy, Team status and this plugin run\u2019s last observed member failure, if any. Lead only; does not change configuration or wake agents.",
        parameters: { type: "object", additionalProperties: false, properties: {} },
        output: jsonOutput,
        isConcurrencySafe: () => true,
        async execute(_args, exec) {
          if (!exec.agent || classify(ctx, exec.agent).kind !== "root") throw new Error(LEAD_ONLY_TOOL_DENIAL);
          return await hierarchyStatus(exec.agent, exec.signal);
        }
      }],
      [TEAM_MODEL_TOOL.name, {
        ...TEAM_MODEL_TOOL,
        output: jsonOutput,
        async execute(args, exec) {
          if (!exec.agent || classify(ctx, exec.agent).kind !== "root") throw new Error(LEAD_ONLY_TOOL_DENIAL);
          return await modelManager.operate(exec.agent, args, exec.signal);
        }
      }]
    ]);
    const visibleFor = (toolName, scope) => {
      if (scope === void 0) return true;
      if (leadOnlyTools.has(toolName)) return classify(ctx, scope).kind === "root";
      return isTeamEnabled(ctx, scope);
    };
    track(ctx.tools.include({
      get(toolName, scope) {
        const tool = defs.get(toolName);
        if (!tool) return void 0;
        return visibleFor(toolName, scope) ? tool : void 0;
      },
      getAll(scope) {
        if (scope === void 0) return [...defs.values()];
        return [...defs.values()].filter((tool) => visibleFor(tool.name, scope));
      }
    }));
    track(ctx.tools.guard((exec) => {
      const blocked = guardDecision(ctx, BLOCKED, DENIAL, exec);
      if (blocked !== void 0) return blocked;
      if (defs.has(exec.name)) {
        if (leadOnlyTools.has(exec.name) && classify(ctx, exec.agent).kind !== "root") return LEAD_ONLY_TOOL_DENIAL;
        if (!isTeamEnabled(ctx, exec.agent)) return TEAM_ONLY_TOOL_DENIAL;
      }
      return void 0;
    }));
    const reconcileWaitRestriction = (agent) => {
      if (!agent || closing) return;
      if (isTeamEnabled(ctx, agent)) {
        if (restricted.has(agent)) return;
        try {
          const undo = agent.ctx?.tools?.restrict?.({ deny: [...BLOCKED] });
          if (typeof undo === "function") restricted.set(agent, undo);
        } catch {
        }
      } else {
        clearRestriction(agent);
      }
    };
    const reconcileAll = () => {
      for (const agent of ctx.agents.list()) reconcileWaitRestriction(agent);
    };
    track(ctx.on("session/event", (session2, event) => {
      failures.observe(session2, event);
      if (event?.type === "team/mode") reconcileAll();
    }, { global: true }));
    track(ctx.on("agent/status", (event) => failures.status(event)));
    track(ctx.on("agent/created", ({ agent }) => {
      reconcileWaitRestriction(agent);
    }));
    track(ctx.on("subagent/start", ({ id: id3 }) => {
      const agent = ctx.agents.get(id3);
      if (agent) reconcileWaitRestriction(agent);
    }));
    track(ctx.on("agent/disposed", ({ agent }) => {
      failures.disposeAgent(agent);
      clearRestriction(agent);
      reconcileAll();
    }));
    reconcileAll();
    track(ctx.systemPrompt.section({
      name: "local:team-only",
      order: 970,
      interpolate: false,
      text: ({ agent } = {}) => {
        const member = resolveMember(ctx, agent);
        if (!member) return "";
        const kind = classify(ctx, agent).kind;
        return `${policyFor(readPolicyConfig(config), member.role, kind)}

${WAIT_POLICY}${kind === "root" ? `

${FAILURE_POLICY}` : ""}`;
      }
    }));
    track(ctx.systemPrompt.context({
      name: "local:team-role",
      order: 975,
      required: true,
      interpolate: false,
      text: ({ agent } = {}) => manager.context(agent)
    }));
    const commands = ctx.get?.("commands") ?? ctx.commands;
    if (commands && typeof commands.register === "function") {
      track(commands.register({
        name: "team-hierarchy",
        description: "Read current hierarchy identities and live Team status (no changes).",
        async handler({ agent, signal }) {
          try {
            return { kind: "success", text: JSON.stringify(await hierarchyStatus(agent, signal)) };
          } catch (error) {
            return { kind: "error", text: error.message };
          }
        }
      }));
      track(commands.register({
        name: "team-roles",
        description: "Read or edit persistent Team member role settings (JSON).",
        input: { hint: '{"action":"list"} or {"action":"update","target":"researcher","expectedRevision":0,"displayName":"\u8C03\u7814\u5458"}' },
        async handler({ agent, rawInput, signal }) {
          try {
            const value = await manager.operate(agent, rawInput.trim() ? JSON.parse(rawInput) : { action: "list" }, signal);
            return { kind: "success", text: JSON.stringify(value) };
          } catch (error) {
            return { kind: "error", text: error.message };
          }
        }
      }));
      track(commands.register({
        name: "team-model",
        description: "Inspect or change a teammate model (live or cold, without waking).",
        input: { hint: '{"action":"status","target":"reviewer"} or {"action":"set","target":"reviewer","provider":"...","model":"..."}' },
        async handler({ agent, rawInput, signal }) {
          try {
            const result = await modelManager.operate(agent, JSON.parse(rawInput), signal);
            return { kind: result.saved === false || result.error ? "error" : "success", text: JSON.stringify(result) };
          } catch (error) {
            return { kind: "error", text: error.message };
          }
        }
      }));
    }
    return { dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}

// board/core.js
var TASK_ARCHIVE_EVENT = "plugin:agent-team/task-archive";
function emptyBoard() {
  return { latestBoardSeq: 0, posts: [], overview: { title: "", goal: "", groups: [], milestones: [], revision: 0, updatedAt: null } };
}
function parseMentions(text3, members, explicit = [], author = "lead", notify = true) {
  const live = new Set(members.filter((m) => !["provisioning", "failed"].includes(m.status)).map((m) => typeof m === "string" ? m : m.name));
  const handles = /* @__PURE__ */ new Set();
  if (!Array.isArray(explicit)) throw new Error("mentions must be an array");
  for (const name of explicit) {
    if (typeof name !== "string" || name.length > 128 || !targetPattern.test(name)) throw new Error("Invalid explicit mention");
    handles.add(name);
  }
  for (const [, name] of text3.matchAll(/(?<![\w@.+-])@([a-z0-9]+(?:-[a-z0-9]+)*(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)*)(?![\w@/-])/gu)) {
    if (name.length <= 128) handles.add(name);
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
        case "team/mode":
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
      return Object.fromEntries(memberIds.map((id3) => [id3, { ...rows.get(id3)?.value ?? idle() }]));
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
var spawnTools = /* @__PURE__ */ new Set(["subagent", "subagent_fork"]);
function trackBoardEvents(ctx, membership, feed, brief, lifeSignal) {
  const trackers = /* @__PURE__ */ new Map();
  const roots = /* @__PURE__ */ new Map();
  function remember(agent, teamId) {
    roots.set(agent.id, { agent, teamId });
  }
  function notifyTree(rootId) {
    feed.changed(rootId);
    for (const [id3, entry] of roots) {
      if (entry.teamId === rootId && id3 !== rootId) feed.changed(id3);
    }
    for (const agent of ctx.agents.list()) {
      if (agent.id === rootId) continue;
      try {
        if (ctx.subagents.rootOf(agent)?.id === rootId) feed.changed(agent.id);
      } catch {
      }
    }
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
  function subagentLifecycle({ id: id3, parentSessionId }) {
    const child = ctx.agents.get(id3);
    if (child) created(child);
    else feed.changed(id3);
    const parent = ctx.agents.get(parentSessionId);
    const pm = parent ? membership(parent) : void 0;
    if (pm) feed.changed(pm.id);
    else if (parentSessionId) {
      const entry = roots.get(parentSessionId);
      if (entry) feed.changed(entry.teamId);
      else feed.changed(parentSessionId);
    }
  }
  ctx.on("agent/created", ({ agent }) => {
    created(agent);
  });
  ctx.on("agent/status", ({ agent, status: status2 }) => observe(agent, { type: "agent/status", data: { status: status2 } }));
  ctx.on("subagent/start", (info) => {
    subagentLifecycle(info);
  });
  ctx.on("subagent/end", (info) => {
    subagentLifecycle(info);
  });
  ctx.on("session/event", (session2, event) => {
    if (event?.type === "team/mode") {
      const agent2 = ctx.agents.get(session2.id);
      if (agent2?.session === session2) {
        const m = membership(agent2);
        if (m) remember(agent2, m.id);
      }
      notifyTree(session2.id);
      return;
    }
    const agent = ctx.agents.get(session2.id);
    if (agent?.session === session2) observe(agent, event);
  }, { global: true });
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
    if (!spawnTools.has(exec.name) || result.isError) return;
    const caller = exec.agent;
    const m = membership(caller);
    if (!m) return;
    const value = result.value, args = exec.arguments;
    if (value?.kind !== "activation" || typeof value.name !== "string" || typeof args?.prompt !== "string") return;
    void (async () => {
      if (lifeSignal?.aborted) return;
      const targetId = await ctx.subagents.resolveName(caller, value.name, lifeSignal);
      const descendants = await ctx.subagents.listDescendants(m.id, lifeSignal);
      const entry = descendants.find((d) => d.kind === "child" && d.mode === "continuable" && d.id === targetId);
      if (!entry) return;
      const target2 = entry.path ?? entry.id;
      if (typeof target2 !== "string" || target2.length > 128 || !targetPattern.test(target2)) return;
      await brief(caller, targetId, target2, args);
    })().catch(() => ctx.logger.warn("Team Board: failed to record spawn brief."));
  }, { global: true });
  return (teamId, members) => {
    const rows = (trackers.get(teamId) ?? createActivityTracker()).snapshot(members.map((m) => m.id));
    for (const m of members) {
      if (!rows[m.id].updatedAt) rows[m.id].running = m.status === "running";
    }
    return rows;
  };
}

// board/host-tools.js
import { z as z3 } from "zod";
var SEND_MESSAGE_DENIAL = 'Team mode uses the shared Swarm Discussion Board instead of direct send_message. Use board_post({ message: "@<target> ..." }) to message @lead or teammates publicly.';
var BOARD_ONLY_DENIAL = "Team Board tools are only available when Agent Teamwork mode is enabled.";
var schemas = {
  board_post: requests.postUserMessage.pick({ message: true, mentions: true }).extend({
    kind: z3.enum(["brief", "update", "discussion", "decision"]).optional(),
    images: z3.array(imageInputSchema).max(4).optional()
  }),
  board_read: z3.strictObject({ sinceSeq: z3.int().nonnegative().optional(), limit: z3.int().min(1).max(50).optional() }),
  team_progress_update: progressPatchSchema,
  team_progress_read: z3.strictObject({})
};
var descriptions = {
  board_post: "Post to the public Team discussion. Mentioned teammates may wake; unaddressed posts do not notify anyone. Attached images also appear in visual progress.",
  board_read: "Read recent Team discussion posts or page forward after sinceSeq. Default: 20 posts.",
  team_progress_update: "Record a milestone, capture a visual snapshot, or update a progress group. Only the Lead may replace groups, title or goal.",
  team_progress_read: "Read the Team goal, progress groups, milestones, visual snapshots and current revision."
};
function installBoardTools(ctx, board) {
  const defs = /* @__PURE__ */ new Map();
  for (const [name, schema] of Object.entries(schemas)) {
    const { $schema, ...parameters } = z3.toJSONSchema(schema, { io: "input" });
    const readOnly = name === "board_read" || name === "team_progress_read";
    defs.set(name, {
      name,
      host: "independent",
      description: descriptions[name],
      parameters,
      output: { schema: {}, render: (_args, value) => [{ type: "text", text: JSON.stringify(value) }] },
      ...readOnly ? { isConcurrencySafe: () => true } : {},
      async execute(input, exec) {
        const agent = exec.agent;
        if (!agent) throw new Error("Invalid Team Board caller.");
        const args = schema.parse(input), m = board.requireMember(agent);
        const signal = AbortSignal.any([exec.signal, board.board.life.signal]);
        switch (name) {
          case "board_read":
            return board.read(agent, args);
          case "board_post":
            return await board.post(agent, args, { signal });
          case "team_progress_update":
            return await board.progress(agent, args, signal);
          case "team_progress_read": {
            const { overview, latestBoardSeq } = board.state(m.id);
            const members = await listMembers(ctx, m.id, signal);
            return { overview, latestBoardSeq, members, tasks: mapTasks(ctx.agentTeams.listTasks(m.root)) };
          }
        }
      }
    });
  }
  ctx.effect(() => ctx.tools.include({
    get(name, scope) {
      const tool = defs.get(name);
      if (!tool) return void 0;
      return scope === void 0 || isTeamEnabled(ctx, scope) ? tool : void 0;
    },
    getAll(scope) {
      if (scope === void 0) return [...defs.values()];
      return isTeamEnabled(ctx, scope) ? [...defs.values()] : [];
    }
  }));
  ctx.effect(() => ctx.tools.guard((exec) => {
    if (defs.has(exec.name) && !isTeamEnabled(ctx, exec.agent)) return BOARD_ONLY_DENIAL;
    if (exec.name === "send_message" && board.unifiedMessagingEnabled() && isTeamEnabled(ctx, exec.agent)) {
      return SEND_MESSAGE_DENIAL;
    }
    return void 0;
  }));
  const restricted = /* @__PURE__ */ new Map();
  const clearRestriction = (agent) => {
    const dispose = restricted.get(agent);
    if (!dispose) return;
    restricted.delete(agent);
    try {
      dispose();
    } catch {
    }
  };
  const reconcile = (agent) => {
    if (!agent || board.board.life.signal.aborted) return;
    const shouldDeny = board.unifiedMessagingEnabled() && isTeamEnabled(ctx, agent);
    if (shouldDeny) {
      if (restricted.has(agent)) return;
      try {
        const dispose = agent.ctx?.tools?.restrict?.({ deny: ["send_message"] });
        if (typeof dispose === "function") restricted.set(agent, dispose);
      } catch {
      }
    } else {
      clearRestriction(agent);
    }
  };
  const reconcileAll = () => {
    for (const agent of ctx.agents.list()) reconcile(agent);
  };
  ctx.on("agent/created", ({ agent }) => {
    reconcile(agent);
  });
  ctx.on("subagent/start", ({ id: id3 }) => {
    const agent = ctx.agents.get(id3);
    if (agent) reconcile(agent);
  });
  ctx.on("session/event", (_session, event) => {
    if (event?.type === "team/mode") reconcileAll();
  }, { global: true });
  ctx.on("agent/disposed", ({ agent }) => {
    clearRestriction(agent);
    reconcileAll();
  });
  ctx.effect(() => () => {
    for (const agent of [...restricted.keys()]) clearRestriction(agent);
  });
  reconcileAll();
  ctx.effect(() => ctx.systemPrompt.context({
    name: "local:team-board",
    order: 976,
    required: true,
    interpolate: false,
    text: ({ agent } = {}) => {
      const member = board.membership(agent);
      if (!member) return "";
      const { latestBoardSeq, overview } = board.state(member.id);
      const messaging = board.unifiedMessagingEnabled() ? "Use board_post with @target (e.g. @lead or @<agent-name>) for directed handoffs instead of send_message." : "Use board_post with @target for directed handoffs.";
      return `Swarm discussion board: latestBoardSeq=${latestBoardSeq}; goal=${JSON.stringify(overview.goal.slice(0, 240))}. Read before replying; ${messaging} Progress milestones do not complete Team tasks. For interfaces, charts or prototypes, save a PNG/JPG/WebP in the workspace and attach it with team_progress_update({snapshot:{path,caption}}) or board_post({message,images:[{path,caption}]}) so the user can see the result.`;
    }
  }));
  return { reconcileAll };
}

// board/host-images.js
import { constants, open, realpath, stat } from "node:fs/promises";
import { basename, extname, isAbsolute, relative, resolve, sep } from "node:path";
import { randomUUID as randomUUID2 } from "node:crypto";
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
      return { id: randomUUID2(), mediaType, filename: filename2, caption, bytes: bytes2, dataBase64: data.toString("base64"), ...groupId === void 0 ? {} : { groupId } };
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
  posts: { valueSchema: z4.array(postSchema).max(500) },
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
var MAX_PARENT_WALK = 8;
var TeamBoard = class extends TypertRemoteService {
  static inject = ["agentTeams", "subagents", "agents", "storageDomain", "typert", "tools", "systemPrompt", "commands", "configEditor"];
  static Config = Config;
  constructor(ctx, config = Config({})) {
    super(ctx, "teamBoard");
    this.config = config;
    this.board = {
      life: new AbortController(),
      tails: /* @__PURE__ */ new Map(),
      feed: createBoardFeed(),
      mgmt: null,
      mgmtChain: Promise.resolve(),
      reconcileMessaging: null
    };
  }
  defaultTeamEnabled() {
    return readBooleanConfig(this.config, "defaultTeamEnabled", true);
  }
  unifiedMessagingEnabled() {
    return readBooleanConfig(this.config, "unifiedBoardMessaging", true);
  }
  managementEnabled() {
    return readBooleanConfig(this.config, "managementEnabled", true);
  }
  syncManagement(desired = this.managementEnabled()) {
    const { life } = this.board;
    const run = this.board.mgmtChain.then(async () => {
      const shouldRun = Boolean(desired) && !life.signal.aborted;
      if (shouldRun && !this.board.mgmt) {
        const mounted = await mountManagement(this.ctx, this.config);
        if (life.signal.aborted || !this.managementEnabled()) {
          await mounted.dispose();
          return;
        }
        this.board.mgmt = mounted;
      } else if (!shouldRun && this.board.mgmt) {
        const old = this.board.mgmt;
        this.board.mgmt = null;
        await old.dispose();
      }
    });
    this.board.mgmtChain = run.catch((error) => {
      if (!life.signal.aborted) {
        this.ctx.logger.warn(`Team management sync failed: ${error?.message ?? error}`);
      }
    });
    return run;
  }
  async [TypertRemoteService.init]() {
    const ctx = this.ctx, { life, tails, feed } = this.board;
    const opening = Promise.resolve().then(() => ctx.storageDomain.open(spec));
    ctx.effect(() => async () => {
      life.abort();
      await this.syncManagement(false).catch(() => {
      });
      await Promise.allSettled([...tails.values()]);
      const domain2 = await opening.catch(() => void 0);
      await domain2?.close();
    });
    const domain = await opening;
    if (life.signal.aborted) return;
    this.board.posts = domain.table("posts");
    this.board.overviews = domain.table("overviews");
    this.board.images = domain.table("images");
    ctx.on("agent/created", async ({ agent, source, signal }) => {
      if (life.signal.aborted || !this.defaultTeamEnabled()) return;
      if (source !== "startup" || agent.session?.header?.origin === "subagent") return;
      if (typeof agent.session?.ownEvents === "function" && agent.session.ownEvents().some((e) => e.type === "team/mode")) return;
      if (ctx.agentTeams.isEnabled(agent)) return;
      await ctx.agentTeams.setEnabled(agent, true, signal);
    });
    this.board.activity = trackBoardEvents(
      ctx,
      (agent) => this.membership(agent),
      feed,
      (agent, id3, target2, { prompt }) => this.post(agent, { message: prompt.slice(0, 16e3), kind: "brief" }, { brief: { id: id3, target: target2 } }),
      life.signal
    );
    const { reconcileAll } = installBoardTools(ctx, this);
    this.board.reconcileMessaging = reconcileAll;
    ctx.on("loader/volatile-update", (paths) => {
      if (life.signal.aborted) return;
      const changed = new Set((paths ?? []).map((p) => Array.isArray(p) ? p[0] : p));
      if (!changed.size || changed.has("unifiedBoardMessaging")) {
        this.board.reconcileMessaging?.();
      }
      if (!changed.size || changed.has("managementEnabled")) {
        void this.syncManagement();
      }
    });
    if (this.managementEnabled()) {
      await this.syncManagement(true);
      if (life.signal.aborted) return;
    }
    ctx.effect(() => ctx.typert.register(contribution));
  }
  membership(agent) {
    if (this.board.life.signal.aborted) return;
    return resolveMember(this.ctx, agent);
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
  hasPersistedBoardState(rootId) {
    return (this.board.posts.get(rootId)?.length ?? 0) > 0 || (this.board.overviews.get(rootId)?.revision ?? 0) > 0;
  }
  async liveTeam(root, signal = this.board.life.signal) {
    const m = this.membership(root);
    if (!m || !sameRef(m.root, root)) return null;
    const members = await listMembers(this.ctx, m.id, signal);
    return { id: m.id, root, members, tasks: mapTasks(this.ctx.agentTeams.listTasks(root)) };
  }
  async resolveColdTeam(sessionId, signal, listen) {
    const query = this.ctx.get?.("sessionQuery");
    if (!query) return null;
    const observe = async (id3) => {
      const obs = await query.observeSession(id3, { signal, projectionMode: "all" });
      try {
        signal.throwIfAborted();
        return { header: obs.header, team: obs.projections?.values?.agentTeam };
      } finally {
        obs[Symbol.dispose]();
      }
    };
    try {
      let currentId = sessionId;
      let current = await observe(currentId);
      const visited = /* @__PURE__ */ new Set([currentId]);
      let hops = 0;
      while (current.header.origin === "subagent") {
        const parentId = current.header.parentSession;
        if (!parentId || visited.has(parentId) || ++hops > MAX_PARENT_WALK) return null;
        visited.add(parentId);
        currentId = parentId;
        current = await observe(currentId);
      }
      const rootId = current.header.id ?? currentId;
      if (rootId !== sessionId) listen?.(rootId);
      const liveRoot = this.ctx.agents.get(rootId);
      if (liveRoot) {
        const live = await this.liveTeam(liveRoot, signal);
        if (!live) return null;
        return sessionId === rootId || live.members.some((m) => m.id === sessionId && m.role === "teammate") ? live : null;
      }
      const proj = current.team;
      if (proj?.failure) return null;
      if (proj?.enabled !== true && !this.hasPersistedBoardState(rootId)) return null;
      const members = await listMembers(this.ctx, rootId, signal);
      if (sessionId !== rootId && !members.some((m) => m.id === sessionId && m.role === "teammate")) return null;
      return { id: rootId, members, tasks: mapTasks(proj?.tasks ?? []) };
    } catch {
      signal.throwIfAborted();
      return null;
    }
  }
  async resolveTeam(sessionId, signal, listen) {
    signal.throwIfAborted();
    const liveAgent = this.ctx.agents.get(sessionId);
    const m = this.membership(liveAgent);
    if (m) {
      listen?.(m.id);
      return await this.liveTeam(m.root, signal);
    }
    if (liveAgent && liveAgent.session?.header?.origin !== "subagent") return null;
    return await this.resolveColdTeam(sessionId, signal, listen);
  }
  view(team, writable) {
    if (!team) return emptySnapshot();
    const { id: id3, members, tasks } = team;
    return snapshotSchema.parse({
      ...this.state(id3),
      teamId: id3,
      leadSessionId: id3,
      isTeam: true,
      writable,
      members,
      tasks,
      activity: this.board.activity(id3, members)
    });
  }
  transact(id3, signal, fn) {
    signal.throwIfAborted();
    const { tails, life } = this.board;
    const run = (tails.get(id3) ?? Promise.resolve()).then(() => {
      life.signal.throwIfAborted();
      signal.throwIfAborted();
      return fn(this.state(id3));
    });
    const tail = run.catch(() => {
    });
    tails.set(id3, tail);
    void tail.then(() => {
      if (tails.get(id3) === tail) tails.delete(id3);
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
      for (const { id: id3, mediaType, filename: filename2, dataBase64, bytes: bytes2 } of captured) {
        signal.throwIfAborted();
        await this.board.images.put(imageKey(teamId, id3), { teamId, id: id3, mediaType, filename: filename2, dataBase64, bytes: bytes2, createdAt: time2 });
        staged.push(id3);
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
    for (const id3 of new Set(candidates)) {
      if (retained.has(id3)) continue;
      try {
        await this.board.images.delete(imageKey(teamId, id3));
      } catch {
        this.ctx.logger.warn("Team Board: could not remove an unreferenced image.");
      }
    }
  }
  async post(agent, args, { team, brief, signal = this.board.life.signal } = {}) {
    const member = team ? void 0 : this.requireMember(agent);
    const id3 = team?.id ?? member.id;
    const captured = await this.captureImages(agent, args.images ?? [], signal);
    return this.transact(id3, signal, async (state) => {
      if (member && !sameRef(this.requireMember(agent).root, member.root)) throw unavailable();
      const author = member?.name ?? "user", postId = brief ? `spawn:${brief.id}` : randomUUID3();
      if (brief && state.posts.some((p) => p.id === postId)) return;
      const members = brief ? [] : agent ? await listMembers(this.ctx, id3, signal) : team.members;
      const { recipients, skipped } = brief ? { recipients: [], skipped: [] } : parseMentions(args.message, members, args.mentions, team ? null : author, args.notify);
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
      await this.publishImages(id3, captured, time2, signal, () => this.board.posts.put(id3, next.posts));
      let warning;
      if (overview) {
        try {
          await this.board.overviews.put(id3, overview);
        } catch {
          warning = "Post saved, but visual progress could not be updated. Do not repost.";
        }
      }
      this.board.feed.changed(id3);
      await this.pruneImages(id3, [
        ...postImageIds(state.posts.slice(0, state.posts.length + 1 - next.posts.length)),
        ...overview ? overviewImageIds(state.overview) : []
      ]);
      const deliveries = [];
      for (const target2 of recipients) {
        try {
          const current = this.requireMember(agent);
          if (current.id !== id3) throw unavailable();
          signal.throwIfAborted();
          const content = [{ type: "text", text: `[Discussion Board #${post.seq} | @${author} -> ${recipients.map((n) => "@" + n).join(", ")}]
${post.text}` }];
          if (team && target2 === "lead") {
            await agent.steer({ id: randomUUID3(), role: "user", content, source: { kind: "user" } });
          } else {
            const targetMember = members.find((m) => m.name === target2);
            const targetId = targetMember?.id ?? await this.ctx.subagents.resolveName(agent, target2, signal);
            await this.ctx.subagents.sendMessage(agent, targetId, content, { signal });
          }
          deliveries.push({ target: target2, status: "delivered" });
        } catch {
          deliveries.push({ target: target2, status: "failed", error: "Delivery not confirmed; no automatic retry." });
        }
      }
      const finished = { ...post, deliveries };
      if (deliveries.length) {
        await this.board.posts.put(id3, [...next.posts.slice(0, -1), finished]);
        this.board.feed.changed(id3);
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
      if (!sameRef(this.requireMember(agent).root, m.root)) throw unavailable();
      return { author: m.name, role: m.role };
    }, captured);
  }
  saveOverview(id3, patch, signal, actor, captured = []) {
    return this.transact(id3, signal, async (state) => {
      const time2 = now(), images = captured.map(({ dataBase64, ...ref }) => ref);
      const { overview } = updateOverview(state, patch, { ...actor(), time: time2, images });
      await this.publishImages(id3, captured, time2, signal, () => this.board.overviews.put(id3, overview));
      this.board.feed.changed(id3);
      if (images.length) await this.pruneImages(id3, overviewImageIds(state.overview));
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
      const live = agent?.id === team.id ? await this.liveTeam(agent, signal) : null;
      if (!live) throw error ?? unavailable();
      team = live;
    }
    await this.post(team.root, { ...args, kind: "user" }, { team, signal });
    return this.view((team.root ? await this.liveTeam(team.root, signal) : null) ?? team, writable);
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
    return this.view((team.root ? await this.liveTeam(team.root, signal) : null) ?? team, writable);
  }
  async interruptMember(request) {
    const { sessionId, target: target2 } = requests.interruptMember.parse(request), writable = this.authority(true), signal = this.signal();
    if (target2 === "lead") throw new Error("Choose a teammate, not the Lead.");
    const team = await this.resolveTeam(sessionId, signal);
    if (!team) throw unavailable();
    signal.throwIfAborted();
    const member = team.root ? team.members.find((m) => m.name === target2 && m.role === "teammate" && m.status === "running") : void 0;
    if (!member) {
      throw new RemoteError("team-board/member-not-running", "Only an online, running teammate can be interrupted.", {});
    }
    this.ctx.subagents.interrupt(member.id, { kind: "user" });
    this.board.feed.changed(team.id);
    return this.view(await this.liveTeam(team.root, signal), writable);
  }
};
export {
  TeamBoard as default
};
