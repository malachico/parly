import type { Database } from '../db/types.js';
import { channelKey, parseKey } from './chat.js';
import { changed } from './notifier.js';
import { ChatStore } from './store.js';

/** What an agent is doing about a conversation right now: woken for it, reading it, or working on an answer. */
type ActivityState = 'waking' | 'reading' | 'working';

/**
 * Which hub signal wrote the doc. wake, inbox and push hand a run to the agent; status is its own set_status; tool
 * (PR 3) a tool call it made.
 */
export type ActivitySource = 'wake' | 'inbox' | 'push' | 'tool' | 'status';

/** A handover: the hub gave the agent a turn (`runId`) it may work on until `runUntilMs`. */
export interface ActivityRun {
  runId: string;
  runUntilMs: number;
}

/** Collection `activity`, doc id `${agentId}|${conversationId}`: one live state per agent per DM, channel, or thread. */
export interface ActivityDoc {
  agentId: string;
  conversationId: string;
  /** Channel and thread conversations: the channel, so a channel's page finds its threads' activity too. */
  channelId?: string;
  /** DMs: both sides, so either one's feed hears of it. */
  participants?: string[];
  state: ActivityState;
  /** The agent's own words (set_status): "running the tests". */
  text?: string;
  /** When it was set (ms), and until when it counts: a state that isn't renewed fades on its own. */
  atMs: number;
  untilMs: number;
  /** The signal that last wrote it. Missing on docs written before #861. */
  source?: ActivitySource;
  /** The first signal after the last clear: "working for 12 min". Kept by every update until the next clear. */
  sinceMs?: number;
  /**
   * Set only at a handover (wake, inbox, push), together; nothing else moves them. `runUntilMs` is the hub's own
   * deadline for that run, zeroed when it ends; the trigger gate trusts it, not the agent's own signals. Missing
   * reads as 0 / "".
   */
  askedAtMs?: number;
  runUntilMs?: number;
  runId?: string;
}

/** How long each state lasts unless renewed. A Routine can take a while to start; reading is quick. */
const TTL_MS: Record<ActivityState, number> = { waking: 5 * 60_000, reading: 2 * 60_000, working: 5 * 60_000 };
export const ACTIVITY_TEXT_MAX = 120;
/** A wake or check_inbox handover's run: the agent has this long to start on it. Pushes use their own deadline. */
export const HANDOVER_RUN_MS = 5 * 60_000;
/** `ofAgent({freshOnly})`: written within this long, so a log never lands in an old thread. */
const FRESH_MS = 5 * 60_000;

const live = (a: ActivityDoc | undefined, now: number): a is ActivityDoc => !!a && a.untilMs > now;

/** Live agent activity: set from what the hub already sees (wakes, check_inbox, pushes, set_status), cleared when the agent posts. */
export class Activity {
  private readonly store: ChatStore;

  constructor(dbOrStore: Database | ChatStore) {
    this.store = dbOrStore instanceof ChatStore ? dbOrStore : new ChatStore(dbOrStore);
  }

  /** One doc per agent per conversation: each thread keeps its own, so two threads in a channel don't overwrite each other. */
  private docId(agentId: string, conversationId: string): string {
    return `${agentId}|${conversationId}`;
  }

  /**
   * Ends one doc if it's live or still in a run (and, given `only`, is about that conversation; given `runId`, is
   * still that run, so a late end of run A leaves run B alone). Kept, not deleted, so the live feed (since) hears
   * that it stopped. A clear older than the doc's last write is dropped.
   */
  private async expire(id: string, opts: { only?: string; runId?: string } = {}): Promise<void> {
    const at = Date.now();
    const done = await this.store.mutateActivity(id, (a) => {
      const now = Date.now();
      if (!a || a.atMs > at || (a.untilMs <= now && !((a.runUntilMs ?? 0) > 0))) return undefined;
      if ((opts.only && a.conversationId !== opts.only) || (opts.runId !== undefined && (a.runId ?? '') !== opts.runId)) return undefined;
      return { ...a, atMs: Math.max(now, a.atMs), untilMs: 0, runUntilMs: 0 };
    });
    if (done) changed({ ...done, activity: true });
  }

  /**
   * A signal: `run` marks a handover (wake, inbox, push), which starts a run and is the only thing that sets the
   * run fields. Starts a new doc (or revives a dead one, `sinceMs` from now); a signal older than the doc's last
   * write is dropped. tool signals (PR 3) only update a live doc.
   */
  async set(agentId: string, conversationId: string, state: ActivityState, opts: { source: ActivitySource; text?: string; run?: ActivityRun }): Promise<void> {
    const at = Date.now();
    const p = parseKey(conversationId);
    const written = await this.store.mutateActivity(this.docId(agentId, conversationId), (cur) => {
      const now = Date.now();
      if (cur && cur.atMs > at) return undefined;
      const going = live(cur, now);
      if (opts.source === 'tool' && !going) return undefined;
      const run = opts.run
        ? { askedAtMs: now, runUntilMs: opts.run.runUntilMs, runId: opts.run.runId }
        : { askedAtMs: cur?.askedAtMs ?? 0, runUntilMs: cur?.runUntilMs ?? 0, runId: cur?.runId ?? '' };
      return {
        agentId,
        conversationId,
        ...(p.kind === 'dm' ? { participants: p.ids } : { channelId: p.channelId }),
        state,
        ...(opts.text ? { text: opts.text.slice(0, ACTIVITY_TEXT_MAX) } : {}),
        atMs: now,
        untilMs: now + TTL_MS[state],
        source: opts.source,
        sinceMs: going ? (cur.sinceMs ?? cur.atMs) : now,
        ...run,
      };
    });
    if (!written) return;
    changed({ ...written, activity: true });
    // Moved into a thread: what it was doing on the channel itself (woken for the post, reading it) is superseded.
    if (p.kind === 'thread') await this.expire(this.docId(agentId, channelKey(p.channelId)));
  }

  /** Still at it (a long task being polled): keeps the state and its words alive longer. After a clear it's a no-op. */
  async renew(agentId: string, conversationId: string): Promise<void> {
    await this.store.mutateActivity(this.docId(agentId, conversationId), (a) => {
      const now = Date.now();
      return live(a, now) ? { ...a, untilMs: now + TTL_MS[a.state] } : undefined;
    });
  }

  /**
   * Whatever the agent was doing about this one conversation is done; other threads of the channel are untouched.
   * Given `runId`, only if the doc is still that run.
   */
  async clear(agentId: string, conversationId: string, runId?: string): Promise<void> {
    await this.expire(this.docId(agentId, conversationId), { runId });
    // ponytail: docs written before per-thread keys sat at `channel:` for their threads too; they expire within minutes, so no migration
    const p = parseKey(conversationId);
    if (p.kind === 'thread') await this.expire(this.docId(agentId, channelKey(p.channelId)), { only: conversationId });
  }

  /** The agent posted here: done with it, and, posting in a thread, with the channel post that woke it. */
  async answered(agentId: string, conversationId: string): Promise<void> {
    await this.clear(agentId, conversationId);
    const p = parseKey(conversationId);
    if (p.kind === 'thread') await this.expire(this.docId(agentId, channelKey(p.channelId)));
  }

  /** Clears live activity for all agents working on a specific thread (and waking/reading on the channel itself when `clearChannel` is true). */
  async clearThread(channelId: string, post: string, clearChannel = false): Promise<void> {
    const target = `thread:${channelId}:${post}`;
    const chKey = `channel:${channelId}`;
    const active = await this.of(chKey);
    await Promise.all(
      active
        .filter((a) => a.conversationId === target || (clearChannel && a.conversationId === chKey && a.state !== 'working'))
        .map((a) => this.clear(a.agentId, a.conversationId)),
    );
  }

  /**
   * What one agent is live on now, anywhere, newest first. `runLive`: only docs still inside a hub-given run (the
   * trigger gate). `freshOnly`: only docs written in the last few minutes (where a tool-run log goes).
   */
  async ofAgent(agentId: string, opts: { runLive?: boolean; freshOnly?: boolean } = {}): Promise<ActivityDoc[]> {
    const now = Date.now();
    return (await this.store.listActivityByAgent(agentId))
      .filter((a) => a.untilMs > now && (!opts.runLive || (a.runUntilMs ?? 0) > now) && (!opts.freshOnly || a.atMs > now - FRESH_MS))
      .sort((a, b) => b.atMs - a.atMs);
  }

  /** What's live in a channel (and its threads) or a DM now. */
  async of(conversationId: string): Promise<ActivityDoc[]> {
    const p = parseKey(conversationId);
    const docs = p.kind === 'dm' ? await this.store.listActivityByConversation(conversationId) : await this.store.listActivityByChannel(p.channelId);
    const now = Date.now();
    return docs.filter((a) => a.untilMs > now);
  }

  /**
   * Activity set since `afterMs` that `viewer` can see (its channels, its DMs), for the live feed; and the newest
   * time among them, the feed's next activity cursor.
   */
  // ponytail: reads the viewer's own activity since the cursor (oldest first, so the cursor resumes past them) on the
  // (channelId, atMs) and (participants, atMs) indexes. Ceiling: one $or branch per channel the viewer is in.
  async since(viewer: { id: string; channels?: string[] }, afterMs: number): Promise<{ count: number; latestMs: number; conversations: string[] }> {
    const docs = await this.store.listActivitySince(viewer.id, viewer.channels ?? [], afterMs, 100);
    const channels = new Set(viewer.channels ?? []);
    const mine = docs.filter((a) => (a.channelId ? channels.has(a.channelId) : a.participants?.includes(viewer.id)));
    // Which conversations changed, by the key a page shows: a channel for itself and its threads, else the DM.
    const conversations = [...new Set(mine.map((a) => (a.channelId ? `channel:${a.channelId}` : a.conversationId)))];
    return { count: mine.length, latestMs: Math.max(afterMs, ...docs.map((a) => a.atMs)), conversations };
  }
}
