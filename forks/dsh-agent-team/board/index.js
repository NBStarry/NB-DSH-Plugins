import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { isForkTeamService } from '../management/fork-capability.js';
import { contribution, requests, snapshotSchema, postSchema, overviewSchema } from './contract.js';
import { appendPost, emptyBoard, parseMentions, readPosts, updateOverview } from './core.js';
import { createBoardFeed } from './host-watch.js';
import { trackBoardEvents } from './host-events.js';
import { installBoardTools } from './host-tools.js';

const spec = { name: 'local_team_board', version: 1, layout: 'per-record', tables: {
  posts: { valueSchema: z.array(postSchema).max(500) }, overviews: { valueSchema: overviewSchema },
} };
const now = () => new Date().toISOString();
const unavailable = () => new RemoteError('team-board/unavailable', 'No exact live Team session is available.', {});
const emptySnapshot = () => ({ ...emptyBoard(), teamId: null, leadSessionId: null, writable: false,
  isTeam: false, members: [], tasks: [], activity: {} });

export default class TeamBoard extends TypertRemoteService {
  static inject = ['agentTeams', 'agents', 'storageDomain', 'typert', 'tools', 'systemPrompt'];
  constructor(ctx) {
    if (!isForkTeamService(ctx)) throw new Error('Team Board requires the fork agentTeams runtime.');
    super(ctx, 'teamBoard');
    this.board = { life: new AbortController(), tails: new Map(), feed: createBoardFeed() };
  }

  async [TypertRemoteService.init]() {
    const ctx = this.ctx, { life, tails, feed } = this.board;
    const opening = Promise.resolve().then(() => ctx.storageDomain.open(spec));
    ctx.effect(() => async () => {
      life.abort();
      await Promise.allSettled([...tails.values()]);
      const domain = await opening.catch(() => undefined);
      await domain?.close();
    });
    const domain = await opening;
    if (life.signal.aborted) return;
    this.board.posts = domain.table('posts');
    this.board.overviews = domain.table('overviews');
    this.board.activity = trackBoardEvents(ctx, agent => this.membership(agent), feed,
      (agent, id, target, { prompt }) => this.post(agent, { message: prompt.slice(0, 16000), kind: 'brief' }, { brief: { id, target } }));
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
    const writable = peer?.interactions === 'answer';
    if (peer?.principal?.kind !== 'owner' || (write && !writable)) {
      throw new RemoteError('team-board/forbidden', 'Board operation is not permitted.', {});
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
    return snapshotSchema.parse({ ...this.state(m.id), teamId: m.id, leadSessionId: root.id, isTeam: true, writable,
      members, tasks: this.ctx.agentTeams.listTasks(root), activity: this.board.activity(root, members) });
  }
  transact(agent, fn) {
    const m = this.requireMember(agent), tails = this.board.tails;
    const run = (tails.get(m.id) ?? Promise.resolve()).then(() => {
      if (this.requireMember(agent).root !== m.root) throw unavailable();
      return fn(m, this.state(m.id));
    });
    const tail = run.catch(() => {});
    tails.set(m.id, tail);
    void tail.then(() => { if (tails.get(m.id) === tail) tails.delete(m.id); });
    return run;
  }
  async post(agent, args, { user = false, brief, signal = this.board.life.signal } = {}) {
    return this.transact(agent, async (m, state) => {
      signal.throwIfAborted();
      const author = user ? 'user' : m.name, id = brief ? `spawn:${brief.id}` : randomUUID();
      if (brief && state.posts.some(p => p.id === id)) return;
      const { recipients, skipped } = brief ? { recipients: [], skipped: [] }
        : parseMentions(args.message, this.ctx.agentTeams.listMembers(agent), args.mentions, user ? null : author, args.notify);
      const next = appendPost(state, { id, time: now(), author, kind: args.kind ?? 'discussion', text: args.message,
        mentions: brief ? [brief.target] : recipients, deliveries: [] });
      const post = next.posts.at(-1);
      await this.board.posts.put(m.id, next.posts);
      this.board.feed.changed(m.root);
      const deliveries = [];
      for (const target of recipients) {
        try {
          this.requireMember(agent);
          signal.throwIfAborted();
          const content = [{ type: 'text', text: `[Discussion Board #${post.seq} | @${author} -> ${recipients.map(n => '@' + n).join(', ')}]\n${post.text}` }];
          if (user && target === 'lead') await m.root.steer({ id: randomUUID(), role: 'user', content, source: { kind: 'user' } });
          else await this.ctx.agentTeams.sendMessage(agent, { target, content, signal });
          deliveries.push({ target, status: 'delivered' });
        } catch {
          deliveries.push({ target, status: 'failed', error: 'Delivery not confirmed; no automatic retry.' });
        }
      }
      const finished = { ...post, deliveries };
      if (deliveries.length) {
        await this.board.posts.put(m.id, [...next.posts.slice(0, -1), finished]);
        this.board.feed.changed(m.root);
      }
      return { post: finished, delivered: deliveries.filter(d => d.status === 'delivered').map(d => d.target),
        skipped: [...skipped, ...deliveries.filter(d => d.status === 'failed').map(d => d.target)] };
    });
  }
  progress(agent, patch, user = false) {
    return this.transact(agent, async (m, state) => {
      const { overview } = updateOverview(state, patch, { author: user ? 'user' : m.name, role: user ? 'owner' : m.role, time: now() });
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
    if (!root) { yield emptySnapshot(); return; }
    for await (const frame of this.board.feed.watch(root, AbortSignal.any([signal, this.board.life.signal]), () => {
      const current = this.authority(sessionId);
      return this.view(current.root === root ? root : undefined, current.writable);
    })) {
      yield frame;
      if (!frame.isTeam) return;
    }
  }
  async postUserMessage(request) {
    const { sessionId, ...args } = requests.postUserMessage.parse(request);
    const { root, writable } = this.authority(sessionId, true);
    const signal = this.ctx.invocation.signal;
    await this.post(root, { ...args, kind: 'user' }, { user: true,
      signal: signal ? AbortSignal.any([signal, this.board.life.signal]) : this.board.life.signal });
    return this.view(root, writable);
  }
  async updateOverview(request) {
    const { sessionId, ...patch } = requests.updateOverview.parse(request);
    const { root, writable } = this.authority(sessionId, true);
    try { await this.progress(root, patch, true); }
    catch (error) {
      if (error.code !== 'TEAM_BOARD_REVISION_CONFLICT') throw error;
      throw new RemoteError('team-board/revision-conflict', error.message, {});
    }
    return this.view(root, writable);
  }
  interruptMember(request) {
    const { sessionId, target } = requests.interruptMember.parse(request);
    const { root, writable } = this.authority(sessionId, true);
    if (target === 'lead') throw new Error('Choose a teammate, not the Lead.');
    this.ctx.agentTeams.interrupt(root, target);
    this.board.feed.changed(root);
    return this.view(root, writable);
  }
}
