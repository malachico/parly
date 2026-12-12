import type { GraphEntries, GraphEntry, GraphKind, GraphNodeDetails, GraphQuote } from './actions/graph';
import { channelHref, knowledgeHref } from './routes';

/** The kinds the Knowledge page lists, in its order: skills have their own library. */
export const KNOWLEDGE_KINDS = ['decision', 'person', 'topic', 'doc'] as const satisfies GraphKind[];
export type KnowledgeKind = (typeof KNOWLEDGE_KINDS)[number];
export const KIND_LABEL: Record<KnowledgeKind, string> = { decision: 'Decisions', person: 'People', topic: 'Topics', doc: 'Docs' };

/** A hub status meaning the entry is missing or not yours to read, as opposed to the hub failing. */
export const isMissing = (status: number) => status === 404 || status === 403;

/** The search to send: the trimmed text at 2 characters or more, else none (the hub ignores shorter ones). */
export const searchQuery = (q: string) => (q.trim().length >= 2 ? q.trim() : undefined);

/** Nothing recorded yet in any kind: the graph is still filling in, not a filter that matched nothing. */
export const isFillingIn = (data: Pick<GraphEntries, 'entries' | 'counts'>) =>
  data.entries.length === 0 && Object.values(data.counts).every((n) => !n);

/** `entries` by kind, in KNOWLEDGE_KINDS order, empty kinds left out. */
export const groupByKind = (entries: GraphEntry[]) =>
  KNOWLEDGE_KINDS.map((kind) => ({ kind, entries: entries.filter((e) => e.kind === kind) })).filter((g) => g.entries.length > 0);

/** `entries` with each id once, first one kept (a merged group can show up twice). */
export const dedupe = (entries: GraphEntry[]) => entries.filter((e, i) => entries.findIndex((x) => x.id === e.id) === i);

/** A next page appended to `prev`: an entry already shown (a merged group can span pages) is not repeated. */
export const appendPage = (prev: GraphEntry[], next: GraphEntry[]) => dedupe([...prev, ...next]);

export const TIMES = ['7d', '30d', '90d'] as const;
export type KnowledgeTime = (typeof TIMES)[number];
export type KnowledgeSort = 'recent' | 'linked';

/** The page's state from its URL: unknown values read as unset, so a hand-edited link still opens. */
export function parseKnowledgeParams(p: URLSearchParams) {
  const kind = p.get('kind');
  const time = p.get('time');
  return {
    entry: p.get('entry') || undefined,
    q: p.get('q') ?? '',
    kind: (KNOWLEDGE_KINDS as readonly string[]).includes(kind ?? '') ? (kind as KnowledgeKind) : undefined,
    time: (TIMES as readonly string[]).includes(time ?? '') ? (time as KnowledgeTime) : undefined,
    sort: (p.get('sort') === 'linked' ? 'linked' : 'recent') as KnowledgeSort,
  };
}
export type KnowledgeState = ReturnType<typeof parseKnowledgeParams>;

/** The hub's `since` for a time chip: that many days back from `now`, or none for Any. */
export const sinceOf = (time: KnowledgeTime | undefined, now = Date.now()) =>
  time ? new Date(now - Number.parseInt(time, 10) * 86_400_000).toISOString() : undefined;

/** What to ask the hub for the list in `s` (Load more adds its cursor). */
export const listOpts = (s: Pick<KnowledgeState, 'kind' | 'q' | 'time' | 'sort'>, now = Date.now()) => ({
  kind: s.kind,
  q: searchQuery(s.q),
  since: sinceOf(s.time, now),
  sort: s.sort === 'linked' ? ('linked' as const) : undefined,
});

/** The Knowledge page URL with `changes` applied to the params in `search` (an empty value removes it). */
export function knowledgeUrl(ws: string, search: string, changes: Record<string, string | undefined>): string {
  const params = new URLSearchParams(search);
  for (const [k, v] of Object.entries(changes)) {
    if (v) params.set(k, v);
    else params.delete(k);
  }
  const qs = params.toString();
  return `${knowledgeHref(ws)}${qs ? `?${qs}` : ''}`;
}

/** A quote's "Open in chat" link: its message in the channel or thread; a DM (or a key it can't read) has none. */
export function quoteHref(ws: string, q: Pick<GraphQuote, 'conversationId' | 'messageId'>): string | null {
  const [type, a, b] = q.conversationId.split(':');
  if (type === 'channel' && a) return channelHref(ws, a, { at: q.messageId });
  if (type === 'thread' && a && b) return channelHref(ws, a, { thread: b, at: q.messageId });
  return null;
}

/** Every kind's singular label, skills included (a neighbour can be one). */
export const KIND_NAME: Record<GraphKind, string> = { decision: 'Decision', person: 'Person', topic: 'Topic', doc: 'Doc', skill: 'Skill' };

const KIND_STYLE: Record<string, { fill: string; stroke: string }> = {
  decision: { fill: 'var(--info-bg)', stroke: 'var(--info-fg)' },
  topic: { fill: 'var(--warn-bg)', stroke: 'var(--warn-fg)' },
  person: { fill: 'var(--ok-bg)', stroke: 'var(--ok-fg)' },
  doc: { fill: 'var(--subtle)', stroke: 'var(--fg-soft)' },
  skill: { fill: 'var(--bad-bg)', stroke: 'var(--bad-fg)' },
};
/** A kind's dot colours, as CSS variables. */
export const styleOf = (kind: string) => KIND_STYLE[kind] ?? { fill: 'var(--subtle)', stroke: 'var(--muted)' };

/** The Knowledge page URL with `?entry=` set to `id` (or cleared), the other params in `search` kept. */
export const entryUrl = (ws: string, search: string, id: string | null) => knowledgeUrl(ws, search, { entry: id ?? undefined });

/** Each source message as a chat link, in its thread when it has one (as the canvas opens a message); a DM (no channel) has none to give. */
export const sourceLinks = (ws: string, sources: GraphEntry['sources']) =>
  sources
    .filter((s) => s.channelId)
    .flatMap((s) =>
      (s.messageIds.length ? s.messageIds : [undefined]).map((m) => ({
        key: `${s.channelId}:${s.thread ?? ''}:${m ?? ''}`,
        inThread: Boolean(s.thread),
        href: channelHref(ws, s.channelId, { ...(s.thread ? { thread: s.thread } : {}), ...(m ? { at: m } : {}) }),
      })),
    );

/** The drawer's breadcrumbs after visiting `id`: back to it when it's already on the trail, else onto the end (the last `max` kept). */
export function trailTo(trail: string[], id: string, max = 8): string[] {
  const at = trail.indexOf(id);
  return at >= 0 ? trail.slice(0, at + 1) : [...trail, id].slice(-max);
}

/** Connections by relation, in the hub's order; a neighbour past the node cap (no entry in `nodes`) is left out. */
export function connectionGroups(details: Pick<GraphNodeDetails, 'neighbours' | 'nodes'>) {
  const byId = new Map(details.nodes.map((n) => [n.id, n]));
  return Object.entries(details.neighbours)
    .map(([relation, list]) => ({
      relation,
      items: list.flatMap((n) => {
        const entry = byId.get(n.id);
        return entry ? [{ entry, direction: n.direction }] : [];
      }),
    }))
    .filter((g) => g.items.length > 0);
}
