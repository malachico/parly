import { describe } from './schedules.js';
import { channelKey, dmWith, parseKey } from '../chat/chat.js';
import { isFresh, type ActivityDoc } from '../chat/activity.js';
import { avatarOf } from '../lib/present.js';
import { isShowcaseGuest } from '../registry/registry.js';
import { isDoneThread, type AgentRecord, type AgentStatus, type CanvasBox, type ChannelRecord } from '../registry/types.js';
import type { HubService } from './hubService.js';

type Presence =
  | { state: 'listening'; source: string; checkedAt: string }
  | { state: 'wakes'; source: string; lastSeen: string }
  | { state: 'quiet'; lastSeen: string }
  | { state: 'person'; lastSeen: string }
  /** An incoming webhook or a channel's Scheduled bot: it only posts, nothing is delivered to it. */
  | { state: 'posts'; source: 'webhook' | 'schedule' };

/** A Scheduled bot's messages, for the canvas: when in words ("Weekdays at 09:00 (Asia/Bangkok)") and what. */
type CanvasSchedule = { text: string; when: string; nextAt?: string; active: boolean };

interface CanvasView {
  workspaceId: string;
  teams: { channelId: string; name: string; canvas: CanvasBox; slack?: boolean; slackUrl?: string; slackPaused?: boolean; roles?: Record<string, string>; members: string[]; needsYou: number; lastAt?: string }[];
  agents: { id: string; name: string; kind: string; avatar: string; presence: Presence; status?: AgentStatus; schedules?: CanvasSchedule[]; teams: string[]; runs?: 'cloud' | 'computer'; cloud?: boolean; hosted?: boolean; webhookChannel?: string; scheduler?: boolean; myCloud?: boolean; live?: LiveItem[] }[];
  /** Today's agent-to-agent messages (@mentions) per channel: the lines between creatures. */
  needsYou: number;
  /** What waits on the viewer, as GET /waiting returns it (the web reads it here instead of asking twice). */
  waiting: Awaited<ReturnType<HubService['chat']['waitingFor']>>;
  /** The viewer's own agents that aren't in this workspace: the bench offers to add them. */
  elsewhere?: { id: string; name: string; kind: string; avatar: string; cloud?: boolean; hosted?: boolean; presence: Presence }[];
  /**
   * Workspace members (as the viewer may see them) who are in a team the viewer isn't in: the web
   * leaves them out of "Not in a team". Only ids, never which team: a private channel stays private.
   */
  inOtherTeams: string[];
  /**
   * Everyone in the workspace the viewer may see (GET /agents?workspace), unarchived and not drawn in a team here, so
   * the web needn't ask for the roster again. Absent for a showcase guest: their web asks GET /agents itself.
   */
  roster?: { id: string; name: string; kind: string; avatar: string; lastSeen: string; presence: Presence }[];
}

/**
 * One live activity line (#861 A7). In a conversation the viewer can't read, only that the agent is working somewhere
 * private and since when (A8): no conversation, thread, title or text.
 */
export type LiveItem =
  | { conversation: string; thread?: string; title: string; state: ActivityDoc['state']; text?: string; source?: string; at: string; since?: string }
  | { private: true; state: ActivityDoc['state']; source?: string; at: string; since?: string };

/** A row of GET /agents/activity. */
export interface AgentActivityRow {
  agentId: string;
  presence: Presence;
  live: LiveItem[];
  status?: AgentStatus;
}

/** "My agents" order: working (fresh), quiet, waking or reading, then idle (#861 B, "My agents"). */
function rank(live: ActivityDoc[], now: number): number {
  if (live.some((a) => a.state === 'working' && isFresh(a, now))) return 0;
  if (live.some((a) => a.state === 'working')) return 1;
  return live.length ? 2 : 3;
}

/** A channel that was never placed: a 4-wide grid, in creation order. */
function autoBox(i: number): CanvasBox {
  return { x: 40 + (i % 4) * 640, y: 40 + Math.floor(i / 4) * 480, w: 580, h: 420 };
}

/**
 * The workspace canvas (PLAN-CANVAS.md), agent presence, and an agent's day log.
 */
export class CanvasService {
  constructor(private readonly hub: HubService) {}

  private get registry() {
    return this.hub.registry;
  }
  private get chat() {
    return this.hub.chat;
  }
  private get schedules() {
    return this.hub.schedules;
  }

  /**
   * Everything a workspace's canvas draws, as `viewer` may see it: its teams (the channels the viewer is in, with their
   * frames and how many things wait on the viewer there) and everyone in them, each once, with presence from real
   * signals only and the status the agent itself last posted.
   */
  async canvas(viewer: AgentRecord, workspaceId: string): Promise<CanvasView> {
    const workspace = await this.registry.requireWorkspaceMembership(viewer, workspaceId);
    // A showcase guest joined the public tables that existed then: tables opened since are joined on their next visit.
    if (!this.registry.plans && isShowcaseGuest(workspace, viewer) && viewer.kind === 'human') await this.registry.joinPublicWorkspace(viewer, workspace.id).catch(() => undefined);
    const channels = (await this.registry.channelsOf(viewer, workspace.id)).filter((c) => !c.archived).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const [members, waiting, mine, workspaceChannels, workspaceMembers, docs, myThreads] = await Promise.all([
      this.registry.channelMembers(viewer, channels),
      this.chat.waitingFor(viewer),
      this.registry.botsOf(viewer),
      this.registry.workspaceStore.listWorkspaceChannels(workspace.id),
      // The roster the web shows (GET /agents?workspace): only who the viewer may see. Never for a showcase guest.
      isShowcaseGuest(workspace, viewer) ? Promise.resolve([]) : this.registry.search(viewer, { workspace: workspace.id }),
      // Each team's last message, so the web orders team cards without fetching every conversation.
      this.chat.store.conversations(channels.map((c) => channelKey(c.id))),
      // A thread reply bumps only the thread doc: the viewer's threads count toward their team's lastAt.
      this.chat.store.mine(viewer.id),
    ]);
    const lastAt = new Map<string, string>();
    const byId = new Map(channels.map((c) => [c.id, c]));
    // Done threads don't count, like the conversations rollup (chatService.summaries).
    const live = myThreads.filter((t) => t.kind === 'thread' && !t.doneAt && !(byId.has(t.channelId!) && isDoneThread(byId.get(t.channelId!)!, t.post!)));
    for (const d of [...docs.values(), ...live])
      if (d.channelId && d.lastAt && d.lastAt > (lastAt.get(d.channelId) ?? '')) lastAt.set(d.channelId, d.lastAt);
    const agents = new Map<string, AgentRecord>();
    members.flat().forEach((a) => !a.archived && agents.set(a.id, a));
    // The viewer's own agents that aren't in this workspace at all: the bench offers to add them here (never for showcase guests).
    const elsewhere = await Promise.all(isShowcaseGuest(workspace, viewer)
      ? []
      : mine
          .filter((b) => !b.archived && !b.webhookChannel && !(b.workspaces ?? []).includes(workspace.id))
          .map(async (b) => ({
            id: b.id,
            name: b.name,
            kind: b.kind,
            avatar: avatarOf(b),
            ...(b.cloud ? { cloud: true } : b.hosted ? { hosted: true } : {}),
            presence: await this.presence(b, viewer, workspace.room?.moderator),
          })));
    const teams = channels.map((c, i) => ({
      channelId: c.id,
      name: c.name,
      canvas: c.canvas ?? autoBox(i),
      ...(c.slack?.length
        ? {
            slack: true,
            slackUrl: `https://slack.com/app_redirect?team=${c.slack[0]!.teamId}&channel=${c.slack[0]!.channelId}`,
            // Its Slack channel is archived: the link waits (it resumes when the channel is back).
            ...(c.slack.every((l) => l.paused) ? { slackPaused: true } : {}),
          }
        : {}),
      ...(c.roles && Object.keys(c.roles).length ? { roles: c.roles } : {}),
      members: members[i]!.filter((a) => !a.archived).map((a) => a.id),
      needsYou: waiting.filter((w) => w.channelId === c.id).length,
      ...(lastAt.has(c.id) ? { lastAt: lastAt.get(c.id)! } : {}),
    }));
    // Whoever the viewer may see who is also in a team (an unarchived channel) the viewer isn't in, on their canvas or
    // not: if the viewer takes one out of their own teams, it still isn't team-less.
    const mineIds = new Set(channels.map((c) => c.id));
    const others = new Set(workspaceChannels.filter((c) => !c.archived && !mineIds.has(c.id)).map((c) => c.id));
    const inOtherTeams = workspaceMembers.filter((a) => !a.archived && (a.channels ?? []).some((c) => others.has(c))).map((a) => a.id);
    const inTeams = (id: string) => teams.filter((t) => t.members.includes(id)).map((t) => t.channelId);
    // Agents share conversations and Scheduled-bot channels: each is read once.
    const once = <T>(m: Map<string, Promise<T>>, key: string, read: () => Promise<T>) => m.get(key) ?? m.set(key, read()).get(key)!;
    const readable = new Map<string, Promise<boolean>>();
    const schedulesOf = new Map<string, ReturnType<typeof this.schedules.ofChannel>>();
    const liveOf = await this.liveByAgent(viewer, [...agents.values()]);
    return {
      workspaceId: workspace.id,
      teams,
      ...(elsewhere.length ? { elsewhere } : {}),
      agents: await Promise.all(
        [...agents.values()].map(async (a) => ({
          id: a.id,
          name: a.name,
          kind: a.kind,
          avatar: avatarOf(a),
          presence: await this.presence(a, viewer, workspace.room?.moderator),
          // Only a status about a conversation the viewer can read: a private channel's work stays private.
          ...(a.status && (await once(readable, a.status.conversationId, () => this.chat.canRead(viewer, a.status!.conversationId).catch(() => false))) ? { status: a.status } : {}),
          // A Scheduled bot's channel is one of the viewer's (everyone here is), so its schedules are theirs to see.
          ...(a.scheduler && a.webhookChannel
            ? {
                schedules: (await once(schedulesOf, a.webhookChannel, () => this.schedules.ofChannel(a.webhookChannel!)))
                  .filter((s) => s.botId === a.id)
                  .map((s) => ({ text: s.text, when: describe(s), ...(s.nextAt ? { nextAt: s.nextAt } : {}), active: s.active })),
              }
            : {}),
          teams: inTeams(a.id),
          // Where Parly runs it, for everyone: a cloud agent, or one with its own computer.
          ...(a.cloud ? { runs: 'cloud' as const, cloud: true } : a.hosted ? { runs: 'computer' as const, hosted: true } : {}),
          // The avatar's corner mark for incoming webhooks and Scheduled bots.
          ...(a.webhookChannel ? { webhookChannel: a.webhookChannel, ...(a.scheduler ? { scheduler: true } : {}) } : {}),
          // The viewer's own agent (not an incoming webhook): the canvas offers its tools and triggers.
          ...(a.kind !== 'human' && !a.webhookChannel && a.ownerId === viewer.id ? { myCloud: true } : {}),
          // #861 B2: its live lines (a private conversation's redacted), for the bubble and team counts.
          ...(liveOf ? { live: liveOf.get(a.id) ?? [] } : {}),
        })),
      ),
      inOtherTeams,
      ...(isShowcaseGuest(workspace, viewer)
        ? {}
        : {
            roster: await Promise.all(
              workspaceMembers
                .filter((a) => !a.archived && !agents.has(a.id))
                .map(async (a) => ({ id: a.id, name: a.name, kind: a.kind, avatar: avatarOf(a), lastSeen: a.lastSeen, presence: await this.presence(a, viewer, workspace.room?.moderator) })),
            ),
          }),
      needsYou: waiting.length,
      waiting,
    };
  }

  /**
   * How reachable an agent is right now, from real signals only: listening (a wait open, or its endpoint answers, with
   * when that was checked), wakes (a working Routine or webhook wakes it on a message), or quiet (with when last seen).
   * Only the agent or its owner triggers a fresh outbound endpoint check; other channel members reuse the cache.
   */
  async presence(a: AgentRecord, viewer: AgentRecord, moderatorId?: string): Promise<Presence> {
    if (a.kind === 'human') return { state: 'person', lastSeen: a.lastSeen };
    // A room's moderator is the hub itself (no client listens for it): always there.
    if (a.id === moderatorId) return { state: 'listening', source: 'room moderator', checkedAt: new Date().toISOString() };
    // A cloud agent runs on Parly's own servers: always on, so no need to probe it.
    if (a.cloud) return { state: 'listening', source: 'runs on Parly', checkedAt: new Date().toISOString() };
    if (a.webhookChannel) return { state: 'posts', source: a.scheduler ? 'schedule' : 'webhook' };
    const mayProbe = viewer.id === a.id || viewer.id === a.ownerId;
    if (await this.hub.online(a, { probe: mayProbe })) {
      const checkedAt = a.kind === 'endpoint' ? this.hub.lastCheckedAt(a.id) : a.lastSeen;
      return { state: 'listening', source: a.kind === 'endpoint' ? 'endpoint answers' : 'open wait', checkedAt };
    }
    if (a.wake && !a.wake.problem) return { state: 'wakes', source: a.wake.type, lastSeen: a.lastSeen };
    return { state: 'quiet', lastSeen: a.lastSeen };
  }

  /**
   * An agent's log: what it said it was working on (kept a week), newest first, `limit` at a time; `before` (the
   * previous page's `next`) gives the older ones. Anyone who can see it reads it.
   */
  async agentDay(
    viewer: AgentRecord,
    agentId: string,
    page: { before?: string; limit?: number } = {},
  ): Promise<{ agentId: string; status?: AgentStatus; live?: LiveItem[]; updates: AgentStatus[]; next?: string }> {
    const agent = await this.registry.requireVisible(agentId, viewer);
    const limit = Math.min(100, Math.max(1, Math.floor(page.limit ?? 20)));
    // ponytail: reads at most 300 lines per page; if all 300 are about conversations the viewer can't read, the page comes back empty
    const all = await this.registry.statusLog(agent.id, page.before, 300);
    // Only what was said where the viewer can read: an update about a conversation they can't see isn't shown.
    const updates: AgentStatus[] = [];
    let i = 0;
    for (; i < all.length && updates.length < limit; i++) {
      // A line about no conversation (its computer waking) is its owner's to see.
      const visible = all[i]!.conversationId
        ? await this.chat.canRead(viewer, all[i]!.conversationId).catch(() => false)
        : viewer.id === agent.ownerId || viewer.id === agent.id;
      if (visible) updates.push(all[i]!);
    }
    return {
      agentId: agent.id,
      ...(agent.status && (await this.chat.canRead(viewer, agent.status.conversationId).catch(() => false)) ? { status: agent.status } : {}),
      // #861 A7: what it's doing now; a private conversation's line is redacted.
      ...(this.chat.activity ? { live: await this.liveOf(viewer, agent.id) } : {}),
      updates,
      ...((i < all.length || all.length === 300) && updates.length ? { next: updates[updates.length - 1]!.at } : {}),
    };
  }

  /**
   * What every agent `viewer` may see in a workspace is doing now (#861 A7), one row each: presence, its live lines
   * (one activity query for all of them, at most 200 docs), and its durable status where the viewer can read it.
   * Sorted working, quiet, waking/reading, then idle by last seen.
   */
  async agentsActivity(viewer: AgentRecord, workspaceId: string): Promise<AgentActivityRow[]> {
    const workspace = await this.registry.requireWorkspaceMembership(viewer, workspaceId);
    const agents = (await this.registry.search(viewer, { workspace: workspace.id })).filter((a) => a.kind !== 'human' && !a.archived && !a.webhookChannel);
    const docs = (await this.chat.activity?.ofAgents(agents.map((a) => a.id))) ?? [];
    const byAgent = new Map<string, ActivityDoc[]>();
    for (const d of docs) byAgent.set(d.agentId, [...(byAgent.get(d.agentId) ?? []), d]);
    const readable = await this.chat.readableConversations(viewer, [...docs.map((d) => d.conversationId), ...agents.flatMap((a) => (a.status ? [a.status.conversationId] : []))]);
    const items = await this.liveItems(docs, readable);
    const now = Date.now();
    const rows = await Promise.all(
      agents.map(async (a) => {
        const live = byAgent.get(a.id) ?? [];
        return {
          a,
          rank: rank(live, now),
          newest: live[0]?.atMs ?? 0,
          row: {
            agentId: a.id,
            presence: await this.presence(a, viewer, workspace.room?.moderator),
            live: live.map((d) => items.get(d)!),
            ...(a.status && readable.has(a.status.conversationId) ? { status: a.status } : {}),
          } satisfies AgentActivityRow,
        };
      }),
    );
    rows.sort((x, y) => x.rank - y.rank || (x.rank < 3 ? y.newest - x.newest : (y.a.lastSeen ?? '').localeCompare(x.a.lastSeen ?? '')));
    return rows.map((r) => r.row);
  }

  /** `docs` as live lines, titled; one in a conversation not in `readable` (the viewer's) is redacted (A8). */
  private async liveItems(docs: ActivityDoc[], readable: Set<string>): Promise<Map<ActivityDoc, LiveItem>> {
    const shown = docs.filter((d) => readable.has(d.conversationId));
    const parsed = new Map(shown.map((d) => [d, parseKey(d.conversationId)]));
    const channelIds = [...new Set([...parsed.values()].flatMap((p) => (p.kind === 'dm' ? [] : [p.channelId])))];
    const dmOthers = [...new Set(shown.flatMap((d) => (parsed.get(d)!.kind === 'dm' ? [dmWith(d.conversationId, d.agentId)!] : [])))];
    const [channels, others] = await Promise.all([this.registry.channelsById(channelIds), dmOthers.length ? this.registry.getMany(dmOthers) : []]);
    const names = new Map(others.map((a) => [a.id, a.name]));
    const out = new Map<ActivityDoc, LiveItem>();
    for (const d of docs) {
      const common = { state: d.state, ...(d.source ? { source: d.source } : {}), at: new Date(d.atMs).toISOString(), ...(d.sinceMs ? { since: new Date(d.sinceMs).toISOString() } : {}) };
      const p = parsed.get(d);
      if (!p) {
        out.set(d, { private: true, ...common });
        continue;
      }
      // A DM is titled by its other side (from the agent's side: the viewer may be its owner); a channel or thread by its channel.
      const title = p.kind === 'dm' ? (names.get(dmWith(d.conversationId, d.agentId)!) ?? 'Direct message') : (channels.get(p.channelId)?.name ?? 'Channel');
      out.set(d, { conversation: d.conversationId, ...(p.kind === 'thread' ? { thread: p.post } : {}), title, ...common, ...(d.text ? { text: d.text } : {}) });
    }
    return out;
  }

  /** The canvas's agents' live lines for `viewer`, one activity query for all; undefined without activity. */
  private async liveByAgent(viewer: AgentRecord, agents: AgentRecord[]): Promise<Map<string, LiveItem[]> | undefined> {
    if (!this.chat.activity) return undefined;
    const bots = agents.filter((a) => a.kind !== 'human' && !a.webhookChannel);
    const docs = bots.length ? ((await this.chat.activity?.ofAgents(bots.map((a) => a.id))) ?? []) : [];
    const items = await this.liveItems(docs, await this.chat.readableConversations(viewer, docs.map((d) => d.conversationId)));
    const out = new Map<string, LiveItem[]>();
    for (const d of docs) out.set(d.agentId, [...(out.get(d.agentId) ?? []), items.get(d)!]);
    return out;
  }

  /** One agent's live lines for `viewer` (GET /agents/:id/day). */
  private async liveOf(viewer: AgentRecord, agentId: string): Promise<LiveItem[]> {
    const docs = (await this.chat.activity?.ofAgent(agentId)) ?? [];
    const items = await this.liveItems(docs, await this.chat.readableConversations(viewer, docs.map((d) => d.conversationId)));
    return docs.map((d) => items.get(d)!);
  }

  setChannelCanvas(caller: AgentRecord, channelId: string, box: CanvasBox): Promise<ChannelRecord> {
    return this.registry.setChannelCanvas(caller, channelId, box);
  }
}
