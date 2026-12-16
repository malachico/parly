import { activityShows, FRESH_MS } from './activityLine';
import type { ActivityItem, AgentStatus, LiveItem, Presence } from './hub-types';

import { nextFreeName } from './agentNames';
import { botActivityHref, channelHref, dmHref } from './routes';

export type { LiveItem };

/** One agent's row of GET /agents/activity?workspace=. */
export type AgentActivityRow = { agentId: string; presence: Presence; live: LiveItem[]; status?: AgentStatus };

/** What a row says at a glance: working (fresh), working but quiet, waking or reading, or idle. */
export type RowKind = 'working' | 'quiet' | 'waking' | 'reading' | 'idle';

/** What the shown/lead helpers read: an agent and its live lines (a row, a canvas agent, a profile's day). */
type Lines = Pick<AgentActivityRow, 'agentId' | 'live'>;

const ms = (iso: string | undefined) => {
  const t = iso ? Date.parse(iso) : Number.NaN;
  return Number.isNaN(t) ? 0 : t;
};

/** A live item in the shape formatActivityLine reads. */
export const asActivity = (agentId: string, i: LiveItem): ActivityItem =>
  ({ agentId, state: i.state, at: i.at, ...(i.since ? { since: i.since } : {}), ...(i.source ? { source: i.source } : {}), ...(!i.private && i.text ? { text: i.text } : {}), ...(!i.private && i.thread ? { thread: i.thread } : {}) }) as ActivityItem;

/** The row's items still worth a line now: working ones past QUIET_MS are over, as in the chat. */
export const shownItems = (row: Lines, now: number): LiveItem[] => row.live.filter((i) => activityShows(asActivity(row.agentId, i), now));

/** The row's first working item that is fresh, else its first working one, else its first. */
export function leadItem(row: Lines, now: number): LiveItem | undefined {
  const live = shownItems(row, now);
  const working = live.filter((i) => i.state === 'working');
  return working.find((i) => now - ms(i.at) < FRESH_MS) ?? working[0] ?? live[0];
}

export function rowKind(row: Lines, now: number): RowKind {
  const lead = leadItem(row, now);
  if (!lead) return 'idle';
  if (lead.state === 'working') return now - ms(lead.at) < FRESH_MS ? 'working' : 'quiet';
  return lead.state === 'waking' ? 'waking' : 'reading';
}

/** Where in: "#design", "DM with Dana", or nothing for a private one. */
export const whereOf = (i: LiveItem) => (i.private ? undefined : i.conversation.startsWith('dm:') ? `DM with ${i.title}` : `#${i.title}${i.thread ? ' · thread' : ''}`);

/** In this team's channel or one of its threads: the conversation a live line is in, unless it's redacted. */
const inChannel = (i: LiveItem, channelId: string) => !i.private && (i.conversation === `channel:${channelId}` || i.conversation.startsWith(`thread:${channelId}:`));

/** Working now (fresh, as rowKind's 'working') in this channel or its threads: the canvas's team count. */
export const workingInChannel = (row: Lines, channelId: string, now: number): boolean =>
  shownItems(row, now).some((i) => i.state === 'working' && now - ms(i.at) < FRESH_MS && inChannel(i, channelId));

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

/** What grouping needs of each agent: who owns it, whether Parly runs it, and (owner, clients flag) its computer. */
export type Placed = { ownerId?: string; cloud?: boolean; client?: { id: string; label: string } };

export type RowGroup = { key: string; title: string; rows: AgentActivityRow[] };

/**
 * My agents by where they run, then everyone else's: one group per computer of mine ("On MacBook-Air"), mine with no
 * known computer, mine in Parly's cloud, then other people's. Working first inside each group; computers come in the
 * order of their busiest agent.
 */
export function groupRows(rows: AgentActivityRow[], people: Record<string, Placed | undefined>, meId: string, now: number): RowGroup[] {
  const computers = new Map<string, RowGroup>();
  const mine: RowGroup = { key: 'mine', title: 'My agents', rows: [] };
  const cloud: RowGroup = { key: 'cloud', title: 'In Parly cloud', rows: [] };
  const others: RowGroup = { key: 'others', title: "Other people's agents in this workspace", rows: [] };
  for (const r of sortRows(rows, now)) {
    const p = people[r.agentId];
    if (!p || p.ownerId !== meId) others.rows.push(r);
    else if (p.cloud) cloud.rows.push(r);
    else if (p.client) {
      const g = computers.get(p.client.id) ?? { key: `client:${p.client.id}`, title: `On ${p.client.label}`, rows: [] };
      g.rows.push(r);
      computers.set(p.client.id, g);
    } else mine.rows.push(r);
  }
  return [...computers.values(), mine, cloud, others].filter((g) => g.rows.length > 0);
}

/** My own agent as GET /agents/bots gives it: what the Add agent chooser reads. */
export type MyBot = { id: string; name: string; kind?: string; archived?: boolean; cloud?: boolean; hosted?: boolean; hostsSiblings?: boolean; client?: { id: string; label: string } };

/**
 * Where "Add agent" can put a new agent: under `parentId`, an agent of mine already on that computer that runs
 * background sessions. Without one the place is shown but `parentId` is unset.
 */
export type AddPlace = { key: string; label: string; parentId?: string; suggested: string };

/**
 * One place per computer of mine (when the hub says which computer each agent is on), else one per agent of mine
 * that runs on a computer ("Next to Pro Claude Code"). Ready places first. The suggested name is the first free one
 * after the parent's name, as the hub would pick.
 */
export function addPlaces(bots: MyBot[]): AddPlace[] {
  const live = bots.filter((b) => !b.archived);
  const taken = live.map((b) => b.name);
  const local = live.filter((b) => b.kind === 'mailbox' && !b.cloud && !b.hosted);
  const byPlace = new Map<string, { label: string; first: MyBot; bots: MyBot[] }>();
  for (const b of local) {
    const key = b.client ? `client:${b.client.id}` : `agent:${b.id}`;
    const place = byPlace.get(key) ?? { label: b.client ? b.client.label : `Next to ${b.name}`, first: b, bots: [] };
    place.bots.push(b);
    byPlace.set(key, place);
  }
  const places = [...byPlace].map(([key, { label, first, bots: here }]): AddPlace => {
    const parent = here.find((b) => b.hostsSiblings);
    return { key, label, ...(parent ? { parentId: parent.id } : {}), suggested: nextFreeName((parent ?? first).name, taken) };
  });
  return places.sort((a, b) => Number(!!b.parentId) - Number(!!a.parentId));
}
