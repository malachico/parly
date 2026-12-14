import type { Database } from '../db/types.js';
import { channelKey, dmKey, parseKey } from './chat.js';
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
  /** When a set_status last wrote `text` (ms): a tool signal leaves a status text younger than FRESH_MS alone (#861 A5). */
  textAtMs?: number;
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
/**
 * With the agentActivity flag on, working lasts this long: fresh for FRESH_MS after its last write, then quiet (no
 * update for a while, the run never closed) until it's gone. waking and reading keep their TTLs.
 */
export const QUIET_MS = 30 * 60_000;
/** How long the agentActivity flag is cached: it's read on every signal. */
const FLAG_CACHE_MS = 30_000;
export const ACTIVITY_TEXT_MAX = 120;
/**
 * Status text from outside the hub (an endpoint's pushed task status, #861 A12): no control or bidi-override
 * characters, whitespace collapsed, capped.
 */
export function cleanActivityText(text: string): string | undefined {
  return (
    text
      .replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, ACTIVITY_TEXT_MAX)
      .trim() || undefined
  );
}
/** A wake or check_inbox handover's run: the agent has this long to start on it. Pushes use their own deadline. */
/**
 * What a client's tool hook may report about local work (#861 PR 11): a class, worded by the hub, never the tool's
 * arguments. `POST /agents/me/activity` takes the key and nothing else.
 */
export const WORK_CLASSES = { edit: 'Editing files', command: 'Running a command', read: 'Reading files' } as const;
export type WorkClass = keyof typeof WORK_CLASSES;
export const isWorkClass = (v: unknown): v is WorkClass => typeof v === 'string' && Object.hasOwn(WORK_CLASSES, v);

export const HANDOVER_RUN_MS = 5 * 60_000;
/** Fresh: written within this long (dots bounce; where a tool-run log goes). Older but still live is quiet. */
export const FRESH_MS = 5 * 60_000;
/**
 * The write limit (#861 A10), flag on, for hub-made signals (tool) on a live doc: a new text needs the last write
 * this old, the same text this old. Part of the same transaction as the write, so it holds across instances; a
 * signal that misses it is dropped, never held.
 */
export const CHANGE_GAP_MS = 3_000;
export const SAME_GAP_MS = 60_000;

/** What a signal did: written, dropped by the write limit (worth one later try), or dropped for good. */
export type SetResult = 'written' | 'limited' | 'dropped';

/** activity_writes_total, by source (clear for ends), since boot; logged once a minute when it moved. */
const writes: Record<string, number> = {};
let logged = '';
let flusher: ReturnType<typeof setInterval> | undefined;
const count = (source: string): void => {
  writes[source] = (writes[source] ?? 0) + 1;
  if (flusher) return;
  flusher = setInterval(() => {
    const now = JSON.stringify(writes);
    if (now !== logged) console.log(JSON.stringify({ event: 'activity_writes_total', counts: writes }));
    logged = now;
  }, 60_000);
  flusher.unref?.();
};
export const activityWritesTotal = (): Readonly<Record<string, number>> => ({ ...writes });

const live = (a: ActivityDoc | undefined, now: number): a is ActivityDoc => !!a && a.untilMs > now;
/** Still inside a hub-given run, whatever its state's TTL says. */
const inRun = (a: ActivityDoc | undefined, now: number): boolean => !!a && (a.runUntilMs ?? 0) > now;
/** Written in the last FRESH_MS. Derived by readers, never stored, so going quiet costs no write. */
export const isFresh = (a: Pick<ActivityDoc, 'atMs'>, now = Date.now()): boolean => now - a.atMs < FRESH_MS;

/** Live agent activity: set from what the hub already sees (wakes, check_inbox, pushes, set_status), cleared when the agent posts. */
export class Activity {
  private readonly store: ChatStore;
  private readonly enabled?: () => Promise<boolean>;
  private flag?: { on: boolean; atMs: number };

  /** `enabled`: the agentActivity flag. Off (or missing), activity behaves as before #861 PR 2. */
  constructor(dbOrStore: Database | ChatStore, opts: { enabled?: () => Promise<boolean> } = {}) {
    this.store = dbOrStore instanceof ChatStore ? dbOrStore : new ChatStore(dbOrStore);
    this.enabled = opts.enabled;
  }

  /** The agentActivity flag, cached. */
  async on(): Promise<boolean> {
    if (!this.enabled) return false;
    const now = Date.now();
    if (!this.flag || now - this.flag.atMs >= FLAG_CACHE_MS) {
      const on = await this.enabled().catch(() => this.flag?.on ?? false);
      this.flag = { on, atMs: now };
    }
    return this.flag.on;
  }

  private async ttls(): Promise<Record<ActivityState, number>> {
    return (await this.on()) ? { ...TTL_MS, working: QUIET_MS } : TTL_MS;
  }

  /** One doc per agent per conversation: each thread keeps its own, so two threads in a channel don't overwrite each other. */
  private docId(agentId: string, conversationId: string): string {
    return `${agentId}|${conversationId}`;
  }

  /**
   * Ends one doc if it's live or still in a run (and, given `runId`, is still that run, so a late end of run A leaves run B alone). Kept, not deleted, so the live feed (since) hears
   * that it stopped. A clear older than the doc's last write (or than `before`) is dropped.
   */
  private async expire(id: string, opts: { runId?: string; before?: number } = {}): Promise<void> {
    const at = opts.before ?? Date.now();
    const done = await this.store.mutateActivity(id, (a) => {
      const now = Date.now();
      if (!a || a.atMs > at || (!live(a, now) && !inRun(a, now))) return undefined;
      if (opts.runId !== undefined && (a.runId ?? '') !== opts.runId) return undefined;
      return { ...a, atMs: Math.max(now, a.atMs), untilMs: 0, runUntilMs: 0 };
    });
    if (!done) return;
    count('clear');
    changed({ ...done, activity: true });
  }

  /**
   * A signal: `run` marks a handover (wake, inbox, push), which starts a run and is the only thing that sets the
   * run fields. Starts a new doc (or revives a dead one, `sinceMs` from now); a signal older than the doc's last
   * write is dropped. tool signals only update a live, fresh doc: they never revive a quiet one; flag on, they
   * also pass the write limit, and leave a set_status text younger than FRESH_MS in place (only atMs moves).
   * Given `runId`, only while the doc is still that run (a late step of run A leaves run B alone).
   */
  async set(
    agentId: string,
    conversationId: string,
    state: ActivityState,
    opts: { source: ActivitySource; text?: string; run?: ActivityRun; runId?: string },
  ): Promise<SetResult> {
    const at = Date.now();
    const p = parseKey(conversationId);
    const ttl = await this.ttls();
    const flagOn = await this.on();
    let limited = false;
    const written = await this.store.mutateActivity(this.docId(agentId, conversationId), (cur) => {
      limited = false; // the transaction may run this more than once
      const now = Date.now();
      if (cur && cur.atMs > at) return undefined;
      if (opts.runId !== undefined && (cur?.runId ?? '') !== opts.runId) return undefined;
      // Inside its run counts as going too: a set_status at minute 3 of a 5 min inbox run keeps sinceMs.
      const going = live(cur, now) || inRun(cur, now);
      const tool = opts.source === 'tool';
      if (tool && !(live(cur, now) && (!flagOn || isFresh(cur, now)))) return undefined;
      // A tool signal keeps a fresh set_status text (and so its source): the agent's own words win for FRESH_MS.
      const keepStatus = flagOn && tool && cur?.source === 'status' && !!cur.text && now - (cur.textAtMs ?? cur.atMs) < FRESH_MS;
      const text = keepStatus ? cur!.text : opts.text?.slice(0, ACTIVITY_TEXT_MAX) || undefined;
      // cur is live here (the gate above).
      if (flagOn && tool && !opts.run && cur) {
        if (now - cur.atMs < ((text ?? '') === (cur.text ?? '') ? SAME_GAP_MS : CHANGE_GAP_MS)) {
          limited = true;
          return undefined;
        }
      }
      const textAtMs = keepStatus ? cur!.textAtMs : opts.source === 'status' && text ? now : undefined;
      const run = opts.run
        ? { askedAtMs: now, runUntilMs: opts.run.runUntilMs, runId: opts.run.runId }
        : { askedAtMs: cur?.askedAtMs ?? 0, runUntilMs: cur?.runUntilMs ?? 0, runId: cur?.runId ?? '' };
      return {
        agentId,
        conversationId,
        ...(p.kind === 'dm' ? { participants: p.ids } : { channelId: p.channelId }),
        state,
        ...(text ? { text } : {}),
        ...(textAtMs ? { textAtMs } : {}),
        atMs: now,
        untilMs: now + ttl[state],
        source: keepStatus ? 'status' : opts.source,
        sinceMs: going ? (cur!.sinceMs ?? cur!.atMs) : now,
        ...run,
      };
    });
    if (!written) return limited ? 'limited' : 'dropped';
    count(opts.source);
    changed({ ...written, activity: true });
    // Moved into a thread: what it was doing on the channel itself (woken for the post, reading it) is superseded.
    if (p.kind === 'thread') await this.expire(this.docId(agentId, channelKey(p.channelId)));
    return 'written';
  }

  /**
   * A cloud run's step (#861 A6): "Thinking" or a tool's label, as a tool signal, so it only updates a live, fresh
   * doc and passes the write limit. Given `runId`, only while the doc is still that run. Flag off: nothing.
   */
  async step(agentId: string, conversationId: string, text: string, runId?: string): Promise<SetResult> {
    if (!(await this.on())) return 'dropped';
    return this.set(agentId, conversationId, 'working', { source: 'tool', text, runId });
  }

  /**
   * A mailbox agent's tool call (#861 A6), reported by the MCP layer: refreshes the fresh doc it is about with the
   * tool's label. `about`: the call's conversation, thread or channel id when it names one; that conversation's
   * fresh doc or nothing (a name, or a conversation with no fresh doc, matches nothing). A call that names none
   * counts only when exactly one doc is fresh. Never starts or revives a doc, never moves the run fields. Flag off:
   * nothing.
   */
  async toolCall(agentId: string, about: { conversation?: string; channel?: string; thread?: string }, label: string): Promise<SetResult> {
    if (!(await this.on())) return 'dropped';
    const fresh = await this.ofAgent(agentId, { freshOnly: true });
    const named = about.conversation ?? about.thread ?? about.channel;
    // A DM as the tools take it ("agent:<id>") is stored as dm:<a>_<b>.
    const conversation = about.conversation?.startsWith('agent:') ? dmKey(agentId, about.conversation.slice('agent:'.length)) : about.conversation;
    const match = (a: ActivityDoc): boolean => {
      if (conversation) return a.conversationId === conversation;
      if (about.thread) return a.conversationId.startsWith('thread:') && a.conversationId.endsWith(`:${about.thread}`);
      return a.conversationId === about.channel || a.conversationId === channelKey(about.channel ?? '');
    };
    const hits = named ? fresh.filter(match) : fresh;
    if (hits.length !== 1) return 'dropped';
    return this.set(agentId, hits[0]!.conversationId, 'working', { source: 'tool', text: label });
  }

  /**
   * Still at it (an endpoint's A2A task being polled). After a clear it's a no-op. Flag off: keeps the state and its
   * words alive longer, nothing else. Flag on (#861 A6, A10): a true "still alive" signal, so it moves `atMs` and
   * notifies, at most once per SAME_GAP_MS (CHANGE_GAP_MS when `text` is new); never moves the run fields. `text`,
   * the task's status message, becomes the doc's text with source `status`, trimmed and capped as set_status's.
   * Given `runId`, only while the doc is still that run.
   */
  async renew(agentId: string, conversationId: string, opts: { text?: string; runId?: string } = {}): Promise<SetResult> {
    const ttl = await this.ttls();
    const flagOn = await this.on();
    const text = opts.text?.trim().slice(0, ACTIVITY_TEXT_MAX) || undefined;
    let limited = false;
    let said = false;
    const done = await this.store.mutateActivity(this.docId(agentId, conversationId), (a) => {
      limited = false; said = false; // the transaction may run this more than once
      const now = Date.now();
      if (!live(a, now)) return undefined;
      if (!flagOn) return { ...a, untilMs: now + ttl[a.state] };
      if (opts.runId !== undefined && (a.runId ?? '') !== opts.runId) return undefined;
      said = !!text && text !== a.text;
      if (now - a.atMs < (said ? CHANGE_GAP_MS : SAME_GAP_MS)) {
        limited = true;
        return undefined;
      }
      return {
        ...a,
        ...(said ? { text, textAtMs: now, source: 'status' as const } : {}),
        atMs: now,
        untilMs: now + ttl[a.state],
        sinceMs: a.sinceMs ?? a.atMs,
      };
    });
    if (!done) return limited ? 'limited' : 'dropped';
    if (!flagOn) return 'written';
    count(said ? 'status' : 'renew');
    changed({ ...done, activity: true });
    return 'written';
  }

  /**
   * Whatever the agent was doing about this one conversation is done; other threads of the channel are untouched.
   * Given `runId`, only if the doc is still that run.
   */
  async clear(agentId: string, conversationId: string, runId?: string): Promise<void> {
    await this.expire(this.docId(agentId, conversationId), { runId });
  }

  /**
   * A wait (wait_for_message, wait_for_events) came back with nothing for the agent: it's blocked waiting, not
   * working, so its live docs end (given `conversation`, a scoped session's wait, only that one's). `beforeMs` is
   * when the wait last looked: a signal written after it (a handover racing the return) is kept. Flag-gated.
   */
  async idle(agentId: string, conversation: string | undefined, beforeMs: number): Promise<void> {
    if (!(await this.on())) return;
    const now = Date.now();
    const docs = await this.store.listActivityByAgent(agentId, { orInRun: true });
    await Promise.all(
      docs
        .filter((a) => (live(a, now) || inRun(a, now)) && (!conversation || a.conversationId === conversation))
        .map((a) => this.expire(this.docId(agentId, a.conversationId), { before: beforeMs })),
    );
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
   * What one agent is live on now, anywhere, newest first. `runLive`: docs still inside a hub-given run, whatever
   * their state's TTL (the trigger gate: an inbox run outlives its 2 min reading). `freshOnly`: only docs written in
   * the last few minutes (where a tool-run log goes).
   */
  async ofAgent(agentId: string, opts: { runLive?: boolean; freshOnly?: boolean } = {}): Promise<ActivityDoc[]> {
    const now = Date.now();
    if (opts.runLive) {
      return (await this.store.listActivityByAgent(agentId, { inRun: true }))
        .filter((a) => inRun(a, now) && (!opts.freshOnly || isFresh(a, now)))
        .sort((a, b) => b.atMs - a.atMs);
    }
    return (await this.store.listActivityByAgent(agentId))
      .filter((a) => live(a, now) && (!opts.freshOnly || isFresh(a, now)))
      .sort((a, b) => b.atMs - a.atMs);
  }

  /** What several agents have live now, newest signal first: at most 200 docs (#861 A7). */
  // The 200 cap is shared by all the agents, not per agent: past 200 live docs in a workspace,
  // the quietest agents drop off and show as idle. If that starts to matter, query per agent or cap per agent.
  async ofAgents(agentIds: string[]): Promise<ActivityDoc[]> {
    const now = Date.now();
    return (await this.store.listActivityByAgents(agentIds, 200)).filter((a) => live(a, now)).sort((a, b) => b.atMs - a.atMs);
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
