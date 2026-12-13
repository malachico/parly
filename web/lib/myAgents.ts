import { activityShows, FRESH_MS } from './activityLine';
import type { ActivityItem, AgentStatus, Presence } from './hub-types';

import { botActivityHref, channelHref, dmHref } from './routes';

/** One live line of an agent, as GET /agents/activity sends it (#861 B2): titled, or redacted. */
export type LiveItem =
  | { conversation: string; thread?: string; title: string; state: string; text?: string; source?: string; at: string; since?: string; private?: undefined }
  | { private: true; state: string; source?: string; at: string; since?: string };

/** One agent's row of GET /agents/activity?workspace=. */
export type AgentActivityRow = { agentId: string; presence: Presence; live: LiveItem[]; status?: AgentStatus };

/** What a row says at a glance: working (fresh), working but quiet, waking or reading, or idle. */
export type RowKind = 'working' | 'quiet' | 'waking' | 'reading' | 'idle';

const ms = (iso: string | undefined) => {
  const t = iso ? Date.parse(iso) : Number.NaN;
  return Number.isNaN(t) ? 0 : t;
};

/** A live item in the shape formatActivityLine reads. */
export const asActivity = (agentId: string, i: LiveItem): ActivityItem =>
  ({ agentId, state: i.state, at: i.at, ...(i.since ? { since: i.since } : {}), ...(i.source ? { source: i.source } : {}), ...(!i.private && i.text ? { text: i.text } : {}), ...(!i.private && i.thread ? { thread: i.thread } : {}) }) as ActivityItem;

/** The row's items still worth a line now: working ones past QUIET_MS are over, as in the chat. */
export const shownItems = (row: AgentActivityRow, now: number): LiveItem[] => row.live.filter((i) => activityShows(asActivity(row.agentId, i), now));

/** The row's first working item that is fresh, else its first working one, else its first. */
export function leadItem(row: AgentActivityRow, now: number): LiveItem | undefined {
  const live = shownItems(row, now);
  const working = live.filter((i) => i.state === 'working');
  return working.find((i) => now - ms(i.at) < FRESH_MS) ?? working[0] ?? live[0];
}

export function rowKind(row: AgentActivityRow, now: number): RowKind {
  const lead = leadItem(row, now);
  if (!lead) return 'idle';
  if (lead.state === 'working') return now - ms(lead.at) < FRESH_MS ? 'working' : 'quiet';
  return lead.state === 'waking' ? 'waking' : 'reading';
}

const RANK: Record<RowKind, number> = { working: 0, quiet: 1, waking: 2, reading: 2, idle: 3 };

const lastSeen = (p: Presence) => ('lastSeen' in p ? p.lastSeen : 'checkedAt' in p ? p.checkedAt : undefined) ?? '';

/**
 * The hub's order, kept on the client as the clock moves: working first (newest first), then quiet, then waking or
 * reading, then idle by when they were last seen.
 */
export function sortRows(rows: AgentActivityRow[], now: number): AgentActivityRow[] {
  const keyed = rows.map((r) => ({ r, rank: RANK[rowKind(r, now)], newest: Math.max(0, ...shownItems(r, now).map((i) => ms(i.at))) }));
  keyed.sort((x, y) => x.rank - y.rank || (x.rank < 3 ? y.newest - x.newest : lastSeen(y.r.presence).localeCompare(lastSeen(x.r.presence))));
  return keyed.map((k) => k.r);
}

/** The header's counts: "2 working · 5 idle · 1 quiet". Waking and reading count as working; they are on it. */
export function summarize(rows: AgentActivityRow[], now: number): { working: number; idle: number; quiet: number } {
  const out = { working: 0, idle: 0, quiet: 0 };
  for (const r of rows) {
    const k = rowKind(r, now);
    if (k === 'idle') out.idle++;
    else if (k === 'quiet') out.quiet++;
    else out.working++;
  }
  return out;
}

/**
 * Where a live line goes. A channel or a thread opens in the chat; the agent's DM with me is my chat with it; its DM
 * with someone else (I own it) is its read-only transcript. Redacted or unparseable: nowhere.
 */
export function liveHref(ws: string, agentId: string, meId: string, item: LiveItem): string | undefined {
  if (item.private) return undefined;
  const key = item.conversation;
  if (key.startsWith('channel:')) {
    const id = key.slice('channel:'.length);
    return id ? channelHref(ws, id, item.thread ? { thread: item.thread } : undefined) : undefined;
  }
  if (key.startsWith('thread:')) {
    const [, ch, post] = key.split(':');
    return ch && post ? channelHref(ws, ch, { thread: post }) : undefined;
  }
  if (key.startsWith('dm:')) {
    const other = key
      .slice(3)
      .split('_')
      .find((p) => p && p !== agentId);
    if (!other) return undefined;
    return other === meId ? dmHref(ws, agentId) : botActivityHref(ws, agentId, key);
  }
  return undefined;
}
