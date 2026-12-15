/** Browser-safe wire protocol shared by both ends of the teamBoard service. */
import { z } from 'zod';

const PACKAGE = '@local/dsh-agent-team-fork';
const obj = z.strictObject;
const id = z.string().min(1);
const seq = z.number().int().nonnegative();
const time = z.iso.datetime();
export const targetPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)*$/;
const target = z.string().max(128).regex(targetPattern);
const text = z.string().min(1).max(16000).refine(s => !!s.trim(), 'message is blank');
const status = z.enum(['pending', 'in_progress', 'blocked', 'done']);
const title = z.string().max(120), goal = z.string().max(2000);
const groupFields = { id, title, status, owners: z.array(target), summary: goal };
const groupInput = obj({ ...groupFields, updatedAt: time.optional() });
const bulk = { title: title.optional(), goal: goal.optional(), groups: z.array(groupInput).max(32).optional() };
const milestone = obj({ text, groupId: id.optional() });
export const MAX_IMAGE_BYTES = 4_194_304;
export const MAX_VISUAL_SNAPSHOTS = 40;
export const imageMediaTypeSchema = z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const filename = z.string().min(1).max(200);
const bytes = z.number().int().positive().max(MAX_IMAGE_BYTES);
export const imageInputSchema = obj({ path: z.string().min(1).max(4096).describe('Raster image path inside this session’s workspace (PNG/JPEG/WebP/GIF, up to 4 MiB).'),
  caption: z.string().max(300).optional(), groupId: id.optional(),
});
export const imageRefSchema = obj({ id, mediaType: imageMediaTypeSchema, filename, caption: z.string().max(300), bytes, groupId: id.optional() });
export const visualSnapshotSchema = imageRefSchema.extend({ seq: seq.positive(), time, author: target, postSeq: seq.positive().optional() });
export const imageDataSchema = obj({ id, mediaType: imageMediaTypeSchema, filename,
  dataBase64: z.string().min(1).max(Math.ceil(MAX_IMAGE_BYTES / 3) * 4), bytes,
});
export const storedImageSchema = imageDataSchema.extend({ teamId: id, createdAt: time });
export const progressPatchSchema = obj({ ...bulk, expectedRevision: seq.optional(),
  groupUpdate: obj({ id, status: status.optional(), summary: goal.optional() }).optional(), milestone: milestone.optional(), snapshot: imageInputSchema.optional(),
});
export const overviewSchema = obj({ title, goal, groups: z.array(obj({ ...groupFields, updatedAt: time })).max(32),
  milestones: z.array(milestone.extend({ seq: seq.positive(), time, author: target })).max(100), revision: seq, updatedAt: time.nullable(),
  snapshots: z.array(visualSnapshotSchema).max(MAX_VISUAL_SNAPSHOTS).optional(),
});
export const postSchema = obj({ seq: seq.positive(), id, time, author: target,
  kind: z.enum(['brief', 'update', 'discussion', 'decision', 'user']), text, mentions: z.array(target),
  deliveries: z.array(obj({ target, status: z.enum(['delivered','failed']), error: z.string().optional() })),
  images: z.array(imageRefSchema).max(4).optional(),
});
export const memberSchema = obj({ id, name: target, role: z.enum(['lead','teammate']),
  status: z.enum(['running','inactive','provisioning','failed']), parentId: id.optional(), description: z.string().optional(),
  provider: z.string().optional(), context: z.enum(['fresh','fork']).optional(), model: z.string().optional(), diagnostics: z.array(z.string()).optional(),
});
export const taskSchema = obj({ id, revision: seq, subject: id, description: z.string(),
  status: z.enum(['pending','in_progress','completed','deleted']), blockedBy: z.array(id), writeScopes: z.array(z.string()),
  ownerName: id.optional(), ready: z.boolean(), writeScopeWarnings: z.array(z.string()), archived: z.boolean(), archivedAt: z.string().optional(),
});
export const activitySchema = obj({ running: z.boolean(), waitingApproval: z.boolean(), pendingTool: z.string().nullable(), lastActivityText: z.string(), updatedAt: time.nullable() });
export const snapshotSchema = obj({ teamId: id.nullable(), leadSessionId: id.nullable(), writable: z.boolean(), isTeam: z.boolean(),
  overview: overviewSchema, posts: z.array(postSchema).max(500),
  members: z.array(memberSchema), tasks: z.array(taskSchema), activity: z.record(id, activitySchema), latestBoardSeq: seq,
});
const session = obj({ sessionId: id });
export const requests = {
  snapshot: session, watch: session, readImage: session.extend({ imageId: id }),
  postUserMessage: session.extend({ message: text, mentions: z.array(target).optional(), notify: z.boolean().optional() }),
  updateOverview: session.extend({ ...bulk, expectedRevision: seq }), interruptMember: session.extend({ target }),
};
const codec = (name, schema) => ({ mode: 'strict', typeSymbol: `${PACKAGE}#teamBoard/${name}`, create: () => schema });
export const descriptors = Object.entries(requests).map(([method,schema]) => ({
  id: `${PACKAGE}#teamBoard/${method}`, service: 'teamBoard', namespace: 'teamBoard', method,
  invocation: { kind: 'direct' }, parameters: [{ name: 'request', wire: 'request', source: 'json', codec: codec(`${method}:request`, schema) }],
  ...(method === 'watch' ? { mode: 'stream', cancellation: { parameter: 'signal' } } : {}), result: method === 'readImage' ? codec('ImageData', imageDataSchema) : codec('Snapshot', snapshotSchema),
}));
export const contribution = { package: PACKAGE, face: 'host', schemas: [], model: { services: [], events: [], objects: [] }, invocations: descriptors };
export const remoteContribution = { package: PACKAGE, descriptors };
