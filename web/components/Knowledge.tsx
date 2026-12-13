'use client';

import { useSearchParams } from 'next/navigation';
import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { Icon } from '@/components/Icon';
import { IconButton } from '@/components/IconButton';
import { WorkspaceGraph } from '@/components/graph/WorkspaceGraph';
import { type EntryCache, KnowledgeDetail } from '@/components/KnowledgeDetail';
import { type GraphEntries, listGraphEntries } from '@/lib/actions/graph';
import { appendPage, dedupe, isFillingIn, KIND_LABEL, KNOWLEDGE_KINDS, knowledgeUrl, listOpts, parseKnowledgeParams, searchQuery, styleOf, TIMES } from '@/lib/knowledge';
import { dayLabel } from '@/lib/labels';
import { plural } from '@/lib/plural';

const pill = (active: boolean) =>
  `inline-flex min-h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 py-1 text-xs font-medium transition-colors ${active ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]' : 'border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] hover:bg-[var(--subtle)] hover:text-[var(--fg)]'}`;

const seg = (active: boolean) =>
  `inline-flex min-h-10 flex-1 items-center justify-center rounded-[9px] px-3 text-xs font-medium transition-colors ${active ? 'bg-[var(--surface)] text-[var(--fg)] shadow-sm' : 'text-[var(--muted)] hover:text-[var(--fg)]'}`;

const TIME_LABEL = { '7d': '7 days', '30d': '30 days', '90d': '90 days' } as const;

/**
 * The Knowledge page: search and filters, the matching entries, and the open one beside them.
 * All of it lives in the URL (`q`, `kind`, `time`, `sort`, `entry`) so links and Back work; native history calls skip a server round trip.
 * Below `md` the list and the entry take turns full width.
 */
export function KnowledgeExplorer({ ws, initial }: { ws: string; initial: GraphEntries }) {
  const state = parseKnowledgeParams(useSearchParams());
  const { entry, kind, time, sort, view } = state;
  const [text, setText] = useState(state.q);
  const [data, setData] = useState(initial);
  const [loading, setLoading] = useState(false);
  const [retry, setRetry] = useState(0);
  const latest = useRef(0);
  const first = useRef(true);
  const lastEntry = useRef(entry);
  const cache = useRef<EntryCache>(new Map()).current;
  const query = searchQuery(state.q);

  // Back/forward can change `q` under the box.
  useEffect(() => setText(state.q), [state.q]);

  const push = (changes: Record<string, string | undefined>) => window.history.pushState(null, '', knowledgeUrl(ws, window.location.search, changes));
  const type = (q: string) => {
    setText(q);
    window.history.replaceState(null, '', knowledgeUrl(ws, window.location.search, { q }));
  };

  // Refetch on new filters (a search debounced) or on Retry; a stale answer is dropped. The server fetched the first.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `query` stands for `state.q`; `retry` only re-runs the fetch
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const n = ++latest.current;
    const t = setTimeout(
      () => {
        setLoading(true);
        listGraphEntries(ws, listOpts(state)).then((d) => {
          if (n !== latest.current) return;
          // A failed refresh keeps what's on screen and says so.
          setData((prev) => (d.error && prev.entries.length ? { ...prev, error: d.error } : d));
          setLoading(false);
        });
      },
      query ? 250 : 0,
    );
    return () => clearTimeout(t);
  }, [ws, kind, query, time, sort, view, retry]);

  // Back from an entry returns focus to its row.
  useEffect(() => {
    const prev = lastEntry.current;
    lastEntry.current = entry;
    if (prev && !entry) document.querySelector<HTMLElement>(`[data-entry="${CSS.escape(prev)}"]`)?.focus();
  }, [entry]);

  const more = async () => {
    if (!data.nextCursor) return;
    const n = latest.current;
    setLoading(true);
    const d = await listGraphEntries(ws, { ...listOpts(state), cursor: data.nextCursor });
    if (n !== latest.current) return;
    if (d.error) {
      setData((prev) => ({ ...prev, error: d.error }));
      return setLoading(false);
    }
    const entries = appendPage(data.entries, d.entries);
    // The hub only links entries on the same page; re-fetch the links among everything loaded so pages connect.
    // ponytail: past 300 loaded entries (the hub's ids cap) the new page's links are only appended; batch the ids if graphs get that big.
    const linked = entries.length <= 300 ? await listGraphEntries(ws, { ids: entries.map((e) => e.id).join(',') }) : null;
    if (n !== latest.current) return;
    setData((prev) => ({ ...d, counts: prev.counts, entries, edges: linked && !linked.error ? linked.edges : [...prev.edges, ...d.edges] }));
    setLoading(false);
  };

  // Arrow keys, Home and End move between rows; Enter or a click opens one.
  const onListKey = (e: KeyboardEvent<HTMLUListElement>) => {
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-entry]')];
    const i = rows.indexOf(document.activeElement as HTMLElement);
    const next = ({ ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: rows.length - 1 } as Record<string, number>)[e.key];
    if (next === undefined || !rows.length) return;
    e.preventDefault();
    rows[Math.max(0, Math.min(rows.length - 1, next))].focus();
  };

  const clear = () => {
    setText('');
    push({ q: undefined, kind: undefined, time: undefined, sort: undefined });
  };

  const entries = dedupe(data.entries);
  const total = KNOWLEDGE_KINDS.reduce((sum, k) => sum + (data.counts[k] ?? 0), 0);
  const detail = entry ? (
    <KnowledgeDetail ws={ws} id={entry} cache={cache} />
  ) : (
    <div className="card text-sm text-[var(--muted)]">Pick an entry to see where it was said and what it’s related to.</div>
  );

  // Only the first, successful, unfiltered empty answer means the workspace has nothing yet; once the filters show they stay (no unmount mid-typing).
  if (data === initial && isFillingIn(initial) && !initial.error && !state.q && !kind && !time)
    return (
      <div className="space-y-4">
        <div className={`card space-y-1 text-sm ${entry ? 'max-md:hidden' : ''}`}>
          <p className="font-medium">Nothing here yet</p>
          <p className="text-[var(--muted)]">
            Knowledge fills in as conversations happen: decisions, the people and topics involved, and the docs shared show up here on their own.
          </p>
        </div>
        {entry && detail}
      </div>
    );

  return (
    <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] lg:grid-cols-[11rem_minmax(0,1fr)_minmax(0,1.2fr)]">
      <div className={`min-w-0 space-y-3 md:col-span-2 lg:col-span-1 ${entry ? 'max-md:hidden' : ''}`}>
        <label className="relative block">
          <span className="sr-only">Search knowledge</span>
          <Icon name="search" size={16} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-[var(--muted)]" />
          <input
            type="search"
            className="input w-full !pr-10 !pl-9 [&::-webkit-search-cancel-button]:hidden"
            value={text}
            onChange={(e) => type(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && type('')}
            placeholder="Search decisions, people, topics, docs"
            autoComplete="off"
          />
          {text && (
            <button type="button" aria-label="Clear search" data-tip="Clear search" data-tip-align="end" className="tip absolute top-1/2 right-0 inline-flex size-10 -translate-y-1/2 items-center justify-center rounded-[8px] text-[var(--muted)] hover:bg-[var(--subtle)] hover:text-[var(--fg)]" onClick={() => type('')}>
              <Icon name="close" size={14} />
            </button>
          )}
        </label>
        <div className="flex flex-wrap gap-x-4 gap-y-3 lg:flex-col">
          <nav aria-label="Filter by kind" className="flex gap-2 max-sm:-mx-1 max-sm:w-full max-sm:overflow-x-auto max-sm:px-1 sm:flex-wrap lg:flex-col lg:items-start">
            <button type="button" aria-pressed={!kind} className={pill(!kind)} onClick={() => push({ kind: undefined })}>
              All <span className="tabular-nums opacity-70">{total}</span>
            </button>
            {KNOWLEDGE_KINDS.map((k) => (
              <button key={k} type="button" aria-pressed={kind === k} className={pill(kind === k)} onClick={() => push({ kind: k })}>
                <span aria-hidden="true" className="size-2.5 rounded-full border" style={{ background: styleOf(k).fill, borderColor: styleOf(k).stroke }} />
                {KIND_LABEL[k]} <span className="tabular-nums opacity-70">{data.counts[k] ?? 0}</span>
              </button>
            ))}
          </nav>
          <div role="group" aria-label="Filter by time" className="flex flex-wrap gap-2">
            <button type="button" aria-pressed={!time} className={pill(!time)} onClick={() => push({ time: undefined })}>
              Any time
            </button>
            {TIMES.map((t) => (
              <button key={t} type="button" aria-pressed={time === t} aria-label={`Last ${TIME_LABEL[t]}`} className={pill(time === t)} onClick={() => push({ time: t })}>
                {t}
              </button>
            ))}
          </div>
          <div role="group" aria-label="View" className="inline-flex w-full max-w-60 rounded-[11px] bg-[var(--subtle)] p-0.5">
            <button type="button" aria-pressed={view === 'graph'} className={seg(view === 'graph')} onClick={() => push({ view: undefined })}>
              Graph
            </button>
            <button type="button" aria-pressed={view === 'list'} className={seg(view === 'list')} onClick={() => push({ view: 'list' })}>
              List
            </button>
          </div>
          <div role="group" aria-label="Sort" className="inline-flex w-full max-w-60 rounded-[11px] bg-[var(--subtle)] p-0.5">
            <button type="button" aria-pressed={sort === 'recent'} className={seg(sort === 'recent')} onClick={() => push({ sort: undefined })}>
              Recent
            </button>
            <button type="button" aria-pressed={sort === 'linked'} className={seg(sort === 'linked')} onClick={() => push({ sort: 'linked' })}>
              Most linked
            </button>
          </div>
        </div>
      </div>

      <section aria-label="Knowledge entries" className={`min-w-0 space-y-3 ${entry ? 'max-md:hidden' : view === 'graph' ? 'md:col-span-2 lg:col-span-2' : ''}`}>
        <p aria-live="polite" className="sr-only">
          {loading ? 'Loading' : data.error ? 'Couldn’t load knowledge' : plural(entries.length, 'entry', 'entries')}
        </p>

        {data.error && entries.length > 0 && (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-[var(--border)] bg-[var(--subtle)] px-3 py-2 text-sm">
            <span>Showing previous results — couldn’t update</span>
            <IconButton icon="refresh" label="Retry" tipAlign="end" className="btn btn-ghost min-h-10" disabled={loading} onClick={() => setRetry((n) => n + 1)} />
          </div>
        )}

        <div aria-busy={loading} className={`motion-safe:transition-opacity ${loading ? 'opacity-60' : ''}`}>
          {data.error && entries.length === 0 ? (
            <div role="alert" className="card flex flex-wrap items-center justify-between gap-3 text-sm">
              <div>
                <p className="font-medium">Couldn’t load knowledge</p>
                <p className="text-[var(--muted)]">Check your connection and try again.</p>
              </div>
              <IconButton icon="refresh" label="Retry" className="btn" disabled={loading} onClick={() => setRetry((n) => n + 1)} />
            </div>
          ) : entries.length === 0 ? (
            loading ? (
              <p className="text-sm text-[var(--muted)]">Loading…</p>
            ) : (
              <div className="card space-y-3 text-sm">
                <p className="font-medium">
                  {query
                    ? `No matches for “${state.q.trim()}”${kind ? ` in ${KIND_LABEL[kind].toLowerCase()}` : ''}`
                    : `No ${kind ? KIND_LABEL[kind].toLowerCase() : 'entries'} ${time ? `in the last ${TIME_LABEL[time]}` : 'yet'}`}
                </p>
                <IconButton icon="close" label="Clear search and filters" className="btn min-h-10" onClick={clear} />
              </div>
            )
          ) : view === 'graph' ? (
            <WorkspaceGraph entries={entries} edges={data.edges} selected={entry ?? null} onOpen={(e) => push({ entry: e.id })} />
          ) : (
            <ul className="space-y-0.5" onKeyDown={onListKey}>
              {entries.map((e) => (
                <li key={e.id}>
                  <button
                    type="button"
                    data-entry={e.id}
                    aria-current={entry === e.id ? 'true' : undefined}
                    onClick={() => push({ entry: e.id })}
                    className={`block w-full rounded-lg px-2 py-2 text-left hover:bg-[var(--subtle)] focus-visible:outline-2 focus-visible:outline-[var(--accent)] ${entry === e.id ? 'bg-[var(--subtle)]' : ''}`}
                  >
                    <span className="flex items-baseline gap-1.5">
                      <span aria-hidden="true" className="size-2.5 shrink-0 self-center rounded-full border" style={{ background: styleOf(e.kind).fill, borderColor: styleOf(e.kind).stroke }} />
                      <span className="min-w-0 flex-1 break-words text-sm font-medium">{e.title}</span>
                      {e.createdAt && <span className="shrink-0 text-xs text-[var(--muted)]">{dayLabel(e.createdAt)}</span>}
                    </span>
                    {e.summary && <span className="line-clamp-2 block break-words pl-4 text-xs text-[var(--muted)]">{e.summary}</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {data.nextCursor && entries.length > 0 && (
          <IconButton icon="chevron-down" label={loading ? 'Loading…' : 'Load more'} className="btn btn-ghost w-full" disabled={loading} onClick={more} />
        )}
      </section>

      <div className={`min-w-0 md:sticky md:top-4 md:self-start ${entry ? '' : view === 'graph' ? 'hidden' : 'max-md:hidden'}`}>{detail}</div>
    </div>
  );
}
