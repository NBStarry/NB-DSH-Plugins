import { MAX_VISUAL_SNAPSHOTS, overviewSchema, postSchema, progressPatchSchema, targetPattern, visualSnapshotSchema } from './contract.js';

export const TASK_ARCHIVE_EVENT = 'plugin:agent-team/task-archive';

export function emptyBoard() {
  return { latestBoardSeq: 0, posts: [], overview: { title: '', goal: '', groups: [], milestones: [], revision: 0, updatedAt: null } };
}

/** Expand only whole mention tokens, never a substring of an email or a malformed handle. */
export function parseMentions(text, members, explicit = [], author = 'lead', notify = true) {
  const live = new Set(members.filter(m => !['provisioning', 'failed'].includes(m.status)).map(m =>
    typeof m === 'string' ? m : m.name));
  const handles = new Set();
  if (!Array.isArray(explicit)) throw new Error('mentions must be an array');
  for (const name of explicit) {
    if (typeof name !== 'string' || name.length > 128 || !targetPattern.test(name)) throw new Error('Invalid explicit mention');
    handles.add(name);
  }
  for (const [, name] of text.matchAll(/(?<![\w@.+-])@([a-z0-9]+(?:-[a-z0-9]+)*(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)*)(?![\w@/-])/gu)) {
    if (name.length <= 128) handles.add(name);
  }
  if (!handles.size && author === null && notify) handles.add('lead');
  const recipients = new Set(), skipped = new Set();
  for (const name of handles) {
    if (name === 'all') {
      for (const member of live) if (member !== author) (notify ? recipients : skipped).add(member);
    } else {
      (notify && name !== author && live.has(name) ? recipients : skipped).add(name);
    }
  }
  return { recipients: [...recipients], skipped: [...skipped] };
}

export function appendPost(state, input) {
  const post = postSchema.parse({ ...input, seq: state.latestBoardSeq + 1 });
  if (state.posts.some(p => p.id === post.id)) throw new Error('Duplicate board post ID');
  return { ...state, latestBoardSeq: post.seq, posts: [...state.posts.slice(-499), post] };
}

/** A recent window by default; with an exclusive cursor, return the first page after it. */
export function readPosts(state, { sinceSeq, limit = 20 } = {}) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) throw new RangeError('limit must be 1..50');
  if (sinceSeq === undefined) return state.posts.slice(-limit);
  if (!Number.isSafeInteger(sinceSeq) || sinceSeq < 0) throw new RangeError('sinceSeq must be a nonnegative integer');
  return state.posts.filter(p => p.seq > sinceSeq).slice(0, limit);
}

export function updateOverview(state, patch, { author, time, role = author === 'lead' ? 'lead' : 'teammate', images = [], postSeq }) {
  const { title, goal, groups, groupUpdate, milestone, snapshot, expectedRevision } = progressPatchSchema.parse(patch);
  if (snapshot && !images.length) throw new Error('Board snapshot image has not been captured.');
  const current = state.overview;
  if (expectedRevision !== undefined && expectedRevision !== current.revision) {
    throw Object.assign(new Error(`Board revision conflict: expected ${expectedRevision}, current ${current.revision}`), { code: 'TEAM_BOARD_REVISION_CONFLICT' });
  }
  if (role !== 'lead' && role !== 'owner' && [title, goal, groups].some(x => x !== undefined)) throw new Error('Lead only: bulk overview edits');
  if (!images.length && [title, goal, groups, groupUpdate, milestone].every(x => x === undefined)) throw new Error('Empty overview update');
  let nextGroups = groups === undefined ? current.groups : groups.map(g => ({ ...g, updatedAt: time }));
  const ids = new Set(nextGroups.map(g => g.id));
  if (ids.size !== nextGroups.length) throw new Error('Duplicate group ID');
  if (groupUpdate) {
    if (!ids.has(groupUpdate.id)) throw new Error('Unknown group ID');
    if (groupUpdate.status === undefined && groupUpdate.summary === undefined) throw new Error('Empty group update');
    nextGroups = nextGroups.map(g => g.id === groupUpdate.id ? { ...g, ...groupUpdate, updatedAt: time } : g);
  }
  if (milestone?.groupId !== undefined && !ids.has(milestone.groupId)) throw new Error('Unknown milestone group ID');
  const milestones = current.milestones;
  let snapshots = current.snapshots;
  if (images.length) {
    let seq = snapshots?.at(-1)?.seq ?? 0;
    const added = images.map(image => {
      if (image.groupId !== undefined && !ids.has(image.groupId)) throw new Error('Unknown image group ID');
      return visualSnapshotSchema.parse({ ...image, seq: ++seq, time, author, ...(postSeq === undefined ? {} : { postSeq }) });
    });
    snapshots = [...(snapshots ?? []), ...added].slice(-MAX_VISUAL_SNAPSHOTS);
  }
  return { ...state, overview: overviewSchema.parse({ title: title ?? current.title, goal: goal ?? current.goal,
    updatedAt: time, revision: current.revision + 1, groups: nextGroups,
    ...(snapshots === undefined ? {} : { snapshots }),
    milestones: !milestone ? milestones : [...milestones.slice(-99), { ...milestone, seq: (milestones.at(-1)?.seq ?? 0) + 1, author, time }],
  }) };
}

const idle = () => ({ running: false, waitingApproval: false, pendingTool: null, lastActivityText: '', updatedAt: null });

/** Project safe summaries only: never retain arguments, results or approval reasons. */
export function createActivityTracker() {
  const rows = new Map();
  return {
    observe(memberId, event, time = event.time ?? Date.now()) {
      const { type, data = {} } = event;
      const row = rows.get(memberId) ?? { value: idle(), calls: new Map(), approvals: new Set() };
      const value = { ...row.value };
      switch (type) {
        case 'turn/start': value.running = true; break;
        case 'turn/end': value.running = false; break;
        case 'agent/status': value.running = (data.status ?? data) === 'running'; break;
        case 'tool/call': row.calls.set(data.callId, String(data.name).slice(0,120)); break;
        case 'tool/result': row.calls.delete(data.message?.toolCallId ?? data.message?.source?.callId ?? data.callId); break;
        case 'approval/asked': row.approvals.add(data.id); break;
        case 'approval/decided': row.approvals.delete(data.id); break;
        case 'team/mode': case 'team/member': case 'team/task': case TASK_ARCHIVE_EVENT: break;
        default: return false;
      }
      if (type === 'turn/end' || (type === 'agent/status' && !value.running)) { row.calls.clear(); row.approvals.clear(); }
      value.pendingTool = [...row.calls.values()].at(-1) ?? null;
      value.waitingApproval = row.approvals.size > 0;
      value.lastActivityText = type === 'tool/call' ? `tool/call: ${value.pendingTool}` : type;
      value.updatedAt = new Date(time).toISOString();
      row.value = value;
      rows.set(memberId, row);
      return true;
    },
    snapshot(memberIds) { return Object.fromEntries(memberIds.map(id => [id, { ...(rows.get(id)?.value ?? idle()) }])); },
    remove(memberId) { rows.delete(memberId); },
  };
}
