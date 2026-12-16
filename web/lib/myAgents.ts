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

/** My own agent as GET /agents/bots gives it: what the Add agent chooser reads. */
export type MyBot = { id: string; name: string; kind?: string; archived?: boolean; cloud?: boolean; hosted?: boolean; hostsSiblings?: boolean; client?: { id: string; label: string } };

/** A group on the account's My agents page: where its agents run. */
export type PlaceGroup<T extends MyBot> = { key: string; title: string; bots: T[]; /** A computer's group: its id, for its setup and tokens. */ computer?: string };

/**
 * My live agents by where they run: one group per computer ("On MacBook-Air", by name), mine on a computer the hub
 * doesn't name (the clients flag off), Parly cloud, then anything else (A2A, webhooks). Oldest first in each group.
 * Connected computers with no agents yet still get a group, empty, so their setup stays one click away.
 */
export function placeGroups<T extends MyBot>(bots: T[], connected: { id: string; label: string }[] = []): PlaceGroup<T>[] {
  const computers = new Map<string, PlaceGroup<T>>();
  const computer = (id: string, label: string) => computers.get(id) ?? { key: `client:${id}`, title: `On ${label}`, bots: [], computer: id };
  for (const c of connected) computers.set(c.id, computer(c.id, c.label));
  const local: PlaceGroup<T> = { key: 'local', title: 'On a computer', bots: [] };
  const cloud: PlaceGroup<T> = { key: 'cloud', title: 'Parly cloud', bots: [] };
  const other: PlaceGroup<T> = { key: 'other', title: 'Connected another way', bots: [] };
  for (const b of bots) {
    if (b.archived) continue;
    if (b.cloud || b.hosted) cloud.bots.push(b);
    else if (b.client) {
      const g = computer(b.client.id, b.client.label);
      g.bots.push(b);
      computers.set(b.client.id, g);
    } else if (b.kind === 'mailbox') local.bots.push(b);
    else other.bots.push(b);
  }
  const named = [...computers.values()].sort((a, b) => a.title.localeCompare(b.title));
  return [...named, ...[local, cloud, other].filter((g) => g.bots.length > 0)];
}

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
