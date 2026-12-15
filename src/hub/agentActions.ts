import { createHash } from 'node:crypto';
import { channelKey, dmKey } from '../chat/chat.js';
import { COLLECTIONS, type Database, FieldValue, type Op } from '../db/types.js';

/** Where an action came from: a Parly tool, an app (run_tool), a cloud step or run, the owner's local machine, or an admin looking. */
export type ActionKind = 'parly' | 'app' | 'cloud' | 'run' | 'local' | 'admin_view';

/** `agent_actions/{id}`: one thing an agent did, or several of the same within MERGE_MS (`count`). Kept 90 days. */
export interface AgentAction {
  id: string;
  agentId: string;
  ownerId: string;
  /** The latest call merged into this row (ISO). */
  at: string;
  runId?: string;
  kind: ActionKind;
  tool: string;
  conversationId?: string;
  ok: boolean;
  /** Whether it only read or waited ("Show reads" hides these by default). */
  read: boolean;
  ms?: number;
  /** A short, scrubbed description: never arguments or results. */
  detail?: string;
  count: number;
}

/** Tools that only wait or check the inbox: hidden with the reads. */
export const QUIET = new Set(['check_inbox', 'wait_for_message', 'wait_for_events', 'wait_for_reply']);
/** The MCP tools that only read (their readOnlyHint): one list, shared with the MCP server. */
export const READ_ONLY = new Set([
  'whoami', 'list_agents', 'wait_for_reply', 'read_thread', 'list_conversations', 'get_file', 'wait_for_events', 'room_document',
  'list_schedules', 'find_decisions', 'related',
]);
/** Tools that only read or wait. */
export const READS = new Set([...READ_ONLY, ...QUIET]);

/** Calls of the same tool, in the same place, with the same outcome, within this window share one row. */
export const MERGE_MS = 10_000;
/** Rows an agent may start per minute; past it, calls are counted on one overflow row for that minute. */
export const ROWS_PER_MINUTE = 120;
const TTL_MS = 90 * 86_400_000;
/** Extra rows read with an (at, id) cursor, for the ones sharing its `at` that get dropped. */
const TIE_SLACK = 50;
const DETAIL_MAX = 140;

/** Strips anything that looks like a secret, and caps the length. */
export function scrub(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const out = text
    .replace(/\b(bearer|basic)\s+[\w.~+/=-]+/gi, '$1 [redacted]')
    .replace(/(\w+:\/\/)[^\s/@:]+:[^\s/]*@/g, '$1[redacted]@')
    .replace(/(?<![\w-])(-u|--user)(\s*=?\s*)([^\s:]+):\S+/g, '$1$2$3:[redacted]')
    .replace(/\b(sshpass\s+-p)\s*\S+/g, '$1 [redacted]')
    .replace(/\b((?:api[_-]?)?key|token|secret|password|passwd|pwd|auth|authorization|access[_-]?token|client[_-]?secret)["']?\s*[=:]\s*(?:"[^"]*"|'[^']*'|\S+)/gi, '$1=[redacted]')
    .replace(/\b(sk|pk|rk|ghp|gho|ghs|ghu|xox[abprs]|pat)[-_][\w-]{8,}/gi, '[redacted]')
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[redacted]')
    .replace(/\b[a-f0-9]{32,}\b/gi, '[redacted]')
    .replace(/[A-Za-z0-9+_-]{40,}={0,2}/g, '[redacted]') // no '/': long paths survive (same ceiling as clientScrub)
    .trim();
  return out.length > DETAIL_MAX ? `${out.slice(0, DETAIL_MAX - 1)}…` : out || undefined;
}

/** The conversation a tool call names, as stored elsewhere: "agent:<id>" is a DM, a bare channel becomes its key. */
export function conversationOf(agentId: string, about: { conversation?: string; channel?: string; thread?: string }): string | undefined {
  if (about.conversation) return about.conversation.startsWith('agent:') ? dmKey(agentId, about.conversation.slice('agent:'.length)) : about.conversation;
  if (about.thread) return about.thread;
  return about.channel ? channelKey(about.channel) : undefined;
}

export type ActionInput = {
  agentId: string;
  ownerId: string;
  kind: ActionKind;
  tool: string;
  ok: boolean;
  runId?: string;
  conversationId?: string;
  ms?: number;
  detail?: string;
};

export type ActionFilter = {
  /** UI kinds: parly, app, cloud (cloud steps and runs), local. Unset: all. */
  kind?: 'parly' | 'app' | 'cloud' | 'local';
  reads?: boolean;
  failed?: boolean;
  /** Older than this `at` (paging back). */
  before?: string;
  /** With `before`: the last row's id, so rows sharing its `at` that the last page didn't reach still come. */
  beforeId?: string;
  /** Newer than this `at` (live updates). */
  after?: string;
  limit?: number;
};

const KINDS: Record<NonNullable<ActionFilter['kind']>, ActionKind[]> = { parly: ['parly'], app: ['app'], cloud: ['cloud', 'run'], local: ['local'] };
const ALL_BUT_LOCAL: ActionKind[] = ['parly', 'app', 'cloud', 'run', 'admin_view'];

export class AgentActions {
  /** agentId → rows started this minute (one hub instance's view; enough to stop a runaway loop). */
  private readonly started = new Map<string, { minute: number; rows: Set<string> }>();

  constructor(private readonly db: Database, private readonly now: () => number = Date.now) {}

  private get col() {
    return this.db.collection(COLLECTIONS.agentActions);
  }

  /** Records one action; best effort for callers (they should not await it on a hot path). */
  async record(input: ActionInput): Promise<void> {
    const now = this.now();
    const minute = Math.floor(now / 60_000);
    // Local and cloud rows carry the command, path or model call, so two different ones in 10s stay two rows.
    const detailKey = (input.kind === 'local' || input.kind === 'cloud' || input.kind === 'run') && input.detail ? createHash('sha1').update(input.detail).digest('hex').slice(0, 8) : '';
    const id = [input.agentId, input.kind, input.tool, input.conversationId ?? '', input.ok ? 1 : 0, Math.floor(now / MERGE_MS), ...(detailKey ? [detailKey] : [])].join('|');
    let seen = this.started.get(input.agentId);
    if (!seen || seen.minute !== minute) {
      seen = { minute, rows: new Set() };
      this.started.set(input.agentId, seen);
      if (this.started.size > 10_000) for (const [k, v] of this.started) if (v.minute !== minute) this.started.delete(k);
    }
    const capped = !seen.rows.has(id) && seen.rows.size >= ROWS_PER_MINUTE;
    if (!capped) seen.rows.add(id);
    const at = new Date(now).toISOString();
    const row = capped
      ? { agentId: input.agentId, ownerId: input.ownerId, kind: input.kind, tool: 'overflow', ok: true, read: false, detail: 'More actions (rate-capped)' }
      : {
          agentId: input.agentId,
          ownerId: input.ownerId,
          kind: input.kind,
          tool: input.tool,
          ok: input.ok,
          read: READS.has(input.tool),
          ...(input.runId ? { runId: input.runId } : {}),
          ...(input.conversationId ? { conversationId: input.conversationId } : {}),
          ...(input.ms !== undefined ? { ms: Math.round(input.ms) } : {}),
          ...(scrub(input.detail) ? { detail: scrub(input.detail) } : {}),
        };
    await this.col
      .doc(capped ? `${input.agentId}|overflow|${minute}` : id)
      .set({ ...row, at, count: FieldValue.increment(1), expiresAt: new Date(now + TTL_MS) }, { merge: true });
  }

  /** An agent's actions, newest first. `local`: whether the viewer may see local rows (the owner only). */
  async list(agentId: string, filter: ActionFilter, opts: { local: boolean }): Promise<AgentAction[]> {
    const limit = Math.min(Math.max(filter.limit ?? 50, 1), 200);
    let q = this.col.where('agentId', '==', agentId);
    let kinds = filter.kind ? KINDS[filter.kind] : undefined;
    if (!opts.local) kinds = (kinds ?? ALL_BUT_LOCAL).filter((k) => k !== 'local');
    if (kinds && !kinds.length) return [];
    if (kinds) q = q.where('kind', kinds.length === 1 ? '==' : 'in', kinds.length === 1 ? kinds[0] : kinds);
    if (!filter.reads) q = q.where('read', '==', false);
    if (filter.failed) q = q.where('ok', '==', false);
    const range: [Op, string][] = [];
    // An (at, id) cursor: rows can share a millisecond (parallel calls), so take that `at` too and drop what was shown.
    const tie = filter.before && filter.beforeId ? { at: filter.before, id: filter.beforeId } : undefined;
    if (filter.before) range.push([tie ? '<=' : '<', filter.before]);
    if (filter.after) range.push(['>', filter.after]);
    for (const [op, v] of range) q = q.where('at', op, v);
    const snap = await q.orderBy('at', 'desc').limit(tie ? limit + TIE_SLACK : limit).get();
    const rows = snap.docs.map((d) => {
      const { expiresAt: _e, ...data } = d.data() as AgentAction & { expiresAt?: unknown };
      return { ...data, id: d.id };
    });
    rows.sort((a, b) => (a.at === b.at ? (a.id < b.id ? 1 : a.id > b.id ? -1 : 0) : a.at < b.at ? 1 : -1));
    return (tie ? rows.filter((r) => r.at !== tie.at || r.id < tie.id) : rows).slice(0, limit);
  }
}
