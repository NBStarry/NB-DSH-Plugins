import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { Config, readBooleanConfig } from '../management/config.js';
import { mountManagement } from '../management/index.js';
import { contribution, requests, snapshotSchema, postSchema, overviewSchema, imageDataSchema, storedImageSchema } from './contract.js';
import { appendPost, emptyBoard, parseMentions, readPosts, updateOverview } from './core.js';
import { listMembers, mapTasks, resolveMember, sameRef } from './team-runtime.js';
import { createBoardFeed } from './host-watch.js';
import { trackBoardEvents } from './host-events.js';
import { installBoardTools } from './host-tools.js';
import { ingestWorkspaceImage } from './host-images.js';

export { Config } from '../management/config.js';

const spec = { name: 'local_team_board', version: 1, layout: 'per-record', tables: {
  posts: { valueSchema: z.array(postSchema).max(500) }, overviews: { valueSchema: overviewSchema },
  images: { valueSchema: storedImageSchema },
} };
const now = () => new Date().toISOString();
const imageKey = (teamId, imageId) => `${teamId}--${imageId}`;
const postImageIds = posts => posts.flatMap(post => post.images?.map(image => image.id) ?? []);
const overviewImageIds = overview => overview.snapshots?.map(image => image.id) ?? [];
const imageIds = (posts, overview) => new Set([...postImageIds(posts), ...overviewImageIds(overview)]);
const unavailable = () => new RemoteError('team-board/unavailable', 'No Team could be resolved for this session.', {});
const emptySnapshot = () => ({ ...emptyBoard(), teamId: null, leadSessionId: null, writable: false,
  isTeam: false, members: [], tasks: [], activity: {} });
const MAX_PARENT_WALK = 8;

export default class TeamBoard extends TypertRemoteService {
  static inject = ['agentTeams', 'subagents', 'agents', 'storageDomain', 'typert', 'tools', 'systemPrompt', 'commands', 'configEditor'];
  static Config = Config;

  constructor(ctx, config = Config({})) {
    super(ctx, 'teamBoard');
    this.config = config;
    this.board = {
      life: new AbortController(),
      tails: new Map(),
      feed: createBoardFeed(),
      mgmt: null,
      mgmtChain: Promise.resolve(),
      reconcileMessaging: null,
    };
  }

  defaultTeamEnabled() {
    return readBooleanConfig(this.config, 'defaultTeamEnabled', true);
  }

  unifiedMessagingEnabled() {
    return readBooleanConfig(this.config, 'unifiedBoardMessaging', true);
  }

  managementEnabled() {
    return readBooleanConfig(this.config, 'managementEnabled', true);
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
    this.board.mgmtChain = run.catch(error => {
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
      await this.syncManagement(false).catch(() => {});
      await Promise.allSettled([...tails.values()]);
      const domain = await opening.catch(() => undefined);
      await domain?.close();
    });
    const domain = await opening;
    if (life.signal.aborted) return;
    this.board.posts = domain.table('posts');
    this.board.overviews = domain.table('overviews');
    this.board.images = domain.table('images');
    ctx.on('agent/created', async ({ agent, source, signal }) => {
      if (life.signal.aborted || !this.defaultTeamEnabled()) return;
      if (source !== 'startup' || agent.session?.header?.origin === 'subagent') return;
      // Preserve explicit setup choices, not the parent log inherited by an ordinary fork.
      if (typeof agent.session?.ownEvents === 'function' && agent.session.ownEvents().some(e => e.type === 'team/mode')) return;
      if (ctx.agentTeams.isEnabled(agent)) return;
      await ctx.agentTeams.setEnabled(agent, true, signal);
    });
    this.board.activity = trackBoardEvents(ctx, agent => this.membership(agent), feed,
      (agent, id, target, { prompt }) => this.post(agent, { message: prompt.slice(0, 16000), kind: 'brief' }, { brief: { id, target } }),
      life.signal);
    const { reconcileAll } = installBoardTools(ctx, this);
    this.board.reconcileMessaging = reconcileAll;
    ctx.on('loader/volatile-update', paths => {
      if (life.signal.aborted) return;
      const changed = new Set((paths ?? []).map(p => (Array.isArray(p) ? p[0] : p)));
      if (!changed.size || changed.has('unifiedBoardMessaging')) {
        this.board.reconcileMessaging?.();
      }
      if (!changed.size || changed.has('managementEnabled')) {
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
    const writable = peer?.interactions === 'answer';
    if (peer?.principal?.kind !== 'owner' || (write && !writable)) {
      throw new RemoteError('team-board/forbidden', 'Board operation is not permitted.', {});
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
    const query = this.ctx.get?.('sessionQuery');
    if (!query) return null;
    const observe = async id => {
      const obs = await query.observeSession(id, { signal, projectionMode: 'all' });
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
      const visited = new Set([currentId]);
      let hops = 0;
      while (current.header.origin === 'subagent') {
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
        return sessionId === rootId || live.members.some(m => m.id === sessionId && m.role === 'teammate') ? live : null;
      }
      const proj = current.team;
      if (proj?.failure) return null;
      if (proj?.enabled !== true && !this.hasPersistedBoardState(rootId)) return null;
      const members = await listMembers(this.ctx, rootId, signal);
      if (sessionId !== rootId && !members.some(m => m.id === sessionId && m.role === 'teammate')) return null;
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
    if (liveAgent && liveAgent.session?.header?.origin !== 'subagent') return null;
    return await this.resolveColdTeam(sessionId, signal, listen);
  }
  view(team, writable) {
    if (!team) return emptySnapshot();
    const { id, members, tasks } = team;
    return snapshotSchema.parse({ ...this.state(id), teamId: id, leadSessionId: id, isTeam: true, writable,
      members, tasks, activity: this.board.activity(id, members) });
  }
  transact(id, signal, fn) {
    signal.throwIfAborted();
    const { tails, life } = this.board;
    const run = (tails.get(id) ?? Promise.resolve()).then(() => {
      life.signal.throwIfAborted();
      signal.throwIfAborted();
      return fn(this.state(id));
    });
    const tail = run.catch(() => {});
    tails.set(id, tail);
    void tail.then(() => { if (tails.get(id) === tail) tails.delete(id); });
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
  async publishImages(teamId, captured, time, signal, commit) {
    const staged = [];
    try {
      for (const { id, mediaType, filename, dataBase64, bytes } of captured) {
        signal.throwIfAborted();
        await this.board.images.put(imageKey(teamId, id), { teamId, id, mediaType, filename, dataBase64, bytes, createdAt: time });
        staged.push(id);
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
    for (const id of new Set(candidates)) {
      if (retained.has(id)) continue;
      try { await this.board.images.delete(imageKey(teamId, id)); }
      catch { this.ctx.logger.warn('Team Board: could not remove an unreferenced image.'); }
    }
  }
  async post(agent, args, { team, brief, signal = this.board.life.signal } = {}) {
    const member = team ? undefined : this.requireMember(agent);
    const id = team?.id ?? member.id;
    const captured = await this.captureImages(agent, args.images ?? [], signal);
    return this.transact(id, signal, async state => {
      if (member && !sameRef(this.requireMember(agent).root, member.root)) throw unavailable();
      const author = member?.name ?? 'user', postId = brief ? `spawn:${brief.id}` : randomUUID();
      if (brief && state.posts.some(p => p.id === postId)) return;
      const members = brief ? [] : (agent ? await listMembers(this.ctx, id, signal) : team.members);
      const { recipients, skipped } = brief ? { recipients: [], skipped: [] }
        : parseMentions(args.message, members, args.mentions, team ? null : author, args.notify);
      const time = now(), images = captured.map(({ dataBase64, ...ref }) => ref);
      const next = appendPost(state, { id: postId, time, author, kind: args.kind ?? 'discussion', text: args.message,
        mentions: brief ? [brief.target] : recipients, deliveries: [], ...(images.length ? { images } : {}) });
      const post = next.posts.at(-1);
      const overview = images.length ? updateOverview(state, {}, { author, time, images, postSeq: post.seq }).overview : undefined;
      await this.publishImages(id, captured, time, signal, () => this.board.posts.put(id, next.posts));
      let warning;
      if (overview) {
        // The post is already durable; a timeline failure must not encourage duplicate delivery.
        try { await this.board.overviews.put(id, overview); }
        catch { warning = 'Post saved, but visual progress could not be updated. Do not repost.'; }
      }
      this.board.feed.changed(id);
      await this.pruneImages(id, [
        ...postImageIds(state.posts.slice(0, state.posts.length + 1 - next.posts.length)),
        ...(overview ? overviewImageIds(state.overview) : []),
      ]);
      const deliveries = [];
      for (const target of recipients) {
        try {
          const current = this.requireMember(agent);
          if (current.id !== id) throw unavailable();
          signal.throwIfAborted();
          const content = [{ type: 'text', text: `[Discussion Board #${post.seq} | @${author} -> ${recipients.map(n => '@' + n).join(', ')}]\n${post.text}` }];
          if (team && target === 'lead') {
            await agent.steer({ id: randomUUID(), role: 'user', content, source: { kind: 'user' } });
          } else {
            const targetMember = members.find(m => m.name === target);
            const targetId = targetMember?.id ?? await this.ctx.subagents.resolveName(agent, target, signal);
            await this.ctx.subagents.sendMessage(agent, targetId, content, { signal });
          }
          deliveries.push({ target, status: 'delivered' });
        } catch {
          deliveries.push({ target, status: 'failed', error: 'Delivery not confirmed; no automatic retry.' });
        }
      }
      const finished = { ...post, deliveries };
      if (deliveries.length) {
        await this.board.posts.put(id, [...next.posts.slice(0, -1), finished]);
        this.board.feed.changed(id);
      }
      return { post: finished, delivered: deliveries.filter(d => d.status === 'delivered').map(d => d.target),
        skipped: [...skipped, ...deliveries.filter(d => d.status === 'failed').map(d => d.target)], ...(warning ? { warning } : {}) };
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
  saveOverview(id, patch, signal, actor, captured = []) {
    return this.transact(id, signal, async state => {
      const time = now(), images = captured.map(({ dataBase64, ...ref }) => ref);
      const { overview } = updateOverview(state, patch, { ...actor(), time, images });
      await this.publishImages(id, captured, time, signal, () => this.board.overviews.put(id, overview));
      this.board.feed.changed(id);
      if (images.length) await this.pruneImages(id, overviewImageIds(state.overview));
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
      throw new RemoteError('team-board/image-not-found', 'Board image not found.', {});
    }
    const { teamId, createdAt, ...data } = stored;
    return imageDataSchema.parse(data);
  }
  async *watch(request, signal) {
    const { sessionId } = requests.watch.parse(request);
    this.authority();
    const lifetime = this.signal(signal);
    yield* this.board.feed.watch(sessionId, lifetime, async listen => {
      const writable = this.authority();
      return this.view(await this.resolveTeam(sessionId, lifetime, listen), writable);
    });
  }
  async postUserMessage(request) {
    const { sessionId, ...args } = requests.postUserMessage.parse(request), writable = this.authority(true), signal = this.signal();
    let team = await this.resolveTeam(sessionId, signal);
    if (!team) throw unavailable();
    if (args.notify !== false && !team.root) {
      const controller = this.ctx.get?.('sessionController');
      if (!controller?.resolveAgent) {
        throw new RemoteError('team-board/lead-cold', 'Open the Lead conversation to activate it before sending notifications.', {});
      }
      signal.throwIfAborted();
      const { agent, error } = await controller.resolveAgent(team.id);
      signal.throwIfAborted();
      const live = agent?.id === team.id ? await this.liveTeam(agent, signal) : null;
      if (!live) throw error ?? unavailable();
      team = live;
    }
    await this.post(team.root, { ...args, kind: 'user' }, { team, signal });
    return this.view((team.root ? await this.liveTeam(team.root, signal) : null) ?? team, writable);
  }
  async updateOverview(request) {
    const { sessionId, ...patch } = requests.updateOverview.parse(request), writable = this.authority(true), signal = this.signal();
    const team = await this.resolveTeam(sessionId, signal);
    if (!team) throw unavailable();
    try { await this.saveOverview(team.id, patch, signal, () => ({ author: 'user', role: 'owner' })); }
    catch (error) {
      if (error.code !== 'TEAM_BOARD_REVISION_CONFLICT') throw error;
      throw new RemoteError('team-board/revision-conflict', error.message, {});
    }
    return this.view((team.root ? await this.liveTeam(team.root, signal) : null) ?? team, writable);
  }
  async interruptMember(request) {
    const { sessionId, target } = requests.interruptMember.parse(request), writable = this.authority(true), signal = this.signal();
    if (target === 'lead') throw new Error('Choose a teammate, not the Lead.');
    const team = await this.resolveTeam(sessionId, signal);
    if (!team) throw unavailable();
    signal.throwIfAborted();
    const member = team.root ? team.members.find(m => m.name === target && m.role === 'teammate' && m.status === 'running') : undefined;
    if (!member) {
      throw new RemoteError('team-board/member-not-running', 'Only an online, running teammate can be interrupted.', {});
    }
    this.ctx.subagents.interrupt(member.id, { kind: 'user' });
    this.board.feed.changed(team.id);
    return this.view(await this.liveTeam(team.root, signal), writable);
  }
}
