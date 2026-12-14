/** The owner's Actions tab: filters kept in the URL, the hub query they make, and rows grouped by run. */

export type ActionKind = 'parly' | 'app' | 'cloud' | 'run' | 'local' | 'admin_view';

/** One row of GET /agents/:id/actions: a call, or several of the same within 10 seconds (`count`). */
export type AgentAction = {
  id: string;
  agentId: string;
  at: string;
  runId?: string;
  kind: ActionKind;
  tool: string;
  conversationId?: string;
  ok: boolean;
  read: boolean;
  ms?: number;
  detail?: string;
  count: number;
};

/** The Kind chips; "cloud" covers cloud steps and runs (the hub does the same). */
export const KIND_FILTERS = ['parly', 'app', 'cloud', 'local'] as const;
export type KindFilter = (typeof KIND_FILTERS)[number];
export const KIND_FILTER_LABEL: Record<KindFilter, string> = { parly: 'Parly', app: 'Apps', cloud: 'Cloud', local: 'Local' };

export type ActionFilters = { kind?: KindFilter; reads: boolean; failed: boolean };

type Params = { get(name: string): string | null } | Record<string, string | string[] | undefined>;
const read = (p: Params, k: string): string | undefined => {
  if (typeof (p as { get?: unknown }).get === 'function') return (p as { get(n: string): string | null }).get(k) ?? undefined;
  const v = (p as Record<string, string | string[] | undefined>)[k];
  return Array.isArray(v) ? v[0] : v;
};

/** Filters from the page's search params (unknown values are dropped). */
export function parseActionFilters(p: Params): ActionFilters {
  const kind = read(p, 'kind');
  return { kind: (KIND_FILTERS as readonly string[]).includes(kind ?? '') ? (kind as KindFilter) : undefined, reads: read(p, 'reads') === '1', failed: read(p, 'failed') === '1' };
}

export const isFiltered = (f: ActionFilters) => Boolean(f.kind || f.failed);

/** The page's own query string for a set of filters ('' when none). */
export function filtersQuery(f: ActionFilters): string {
  const q = new URLSearchParams();
  if (f.kind) q.set('kind', f.kind);
  if (f.reads) q.set('reads', '1');
  if (f.failed) q.set('failed', '1');
  const s = q.toString();
  return s ? `?${s}` : '';
}

/** The hub path for a page of actions: newest first, before or after a time. */
export function actionsPath(agentId: string, f: ActionFilters, page: { before?: string; beforeId?: string; after?: string; limit?: number } = {}): string {
  const q = new URLSearchParams();
  if (f.kind) q.set('kind', f.kind);
  if (f.reads) q.set('reads', '1');
  if (f.failed) q.set('failed', '1');
  if (page.before) q.set('before', page.before);
  if (page.before && page.beforeId) q.set('beforeId', page.beforeId);
  if (page.after) q.set('after', page.after);
  if (page.limit) q.set('limit', String(page.limit));
  const s = q.toString();
  return `/agents/${encodeURIComponent(agentId)}/actions${s ? `?${s}` : ''}`;
}

/** Merges fetched rows into the shown ones: a merged row comes back with the same id and a later `at`, so the newer copy wins. Newest first. */
export function mergeActions(shown: AgentAction[], fetched: AgentAction[]): AgentAction[] {
  const byId = new Map(shown.map((a) => [a.id, a]));
  for (const a of fetched) {
    const had = byId.get(a.id);
    if (!had || a.at >= had.at) byId.set(a.id, a);
  }
  return [...byId.values()].sort((x, y) => y.at.localeCompare(x.at) || x.id.localeCompare(y.id));
}

export type RunGroup = { key: string; runId?: string; from: string; to: string; count: number; actions: AgentAction[] };

/** Consecutive rows of the same run (or of no run) as one group, newest first; `count` adds up merged calls. */
export function groupByRun(actions: AgentAction[]): RunGroup[] {
  const groups: RunGroup[] = [];
  for (const a of actions) {
    const last = groups.at(-1);
    if (last && last.runId === a.runId) {
      last.actions.push(a);
      last.count += a.count;
      if (a.at < last.from) last.from = a.at;
    } else {
      groups.push({ key: `${a.runId ?? 'none'}:${a.id}`, runId: a.runId, from: a.at, to: a.at, count: a.count, actions: [a] });
    }
  }
  return groups;
}

/** What a row says: the tool as words, and "×3" when merged. */
export function actionLabel(a: Pick<AgentAction, 'kind' | 'tool' | 'count'>): string {
  const tool = a.kind === 'admin_view' ? 'An admin viewed this log' : a.tool === 'overflow' ? 'More actions' : a.tool.replace(/_/g, ' ');
  return a.count > 1 ? `${tool} ×${a.count}` : tool;
}

export const KIND_NAME: Record<ActionKind, string> = { parly: 'Parly', app: 'App', cloud: 'Cloud', run: 'Cloud', local: 'Local', admin_view: 'Admin' };
