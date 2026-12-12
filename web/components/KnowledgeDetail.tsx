'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { type MouseEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { Icon } from '@/components/Icon';
import { IconButton } from '@/components/IconButton';
import { NeighbourGraph } from '@/components/NeighbourGraph';
import { RowSkeleton } from '@/components/PanelSkeleton';
import { type GraphNodeDetails, graphNode } from '@/lib/actions/graph';
import { connectionGroups, entryUrl, KIND_NAME, quoteHref, sourceLinks } from '@/lib/knowledge';
import { ago, dayLabel } from '@/lib/labels';

type Load = { state: 'loading' } | { state: 'error' } | { state: 'gone' } | { state: 'ok'; details: GraphNodeDetails };

/** Entries already opened: reopening one shows it at once while it refreshes. Owned by the explorer, so it goes away with the page (and the user). */
export type EntryCache = Map<string, GraphNodeDetails>;
const cachedIn = (cache: EntryCache, id: string): Load => {
  const details = cache.get(id);
  return details ? { state: 'ok', details } : { state: 'loading' };
};

/** A link to another entry: a plain click moves `?entry=` without a server round trip; modifier clicks open it as a link. */
function EntryLink({ ws, id, className, children }: { ws: string; id: string | null; className?: string; children: ReactNode }) {
  const href = entryUrl(ws, `?${useSearchParams().toString()}`, id);
  const go = (e: MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    window.history.pushState(null, '', entryUrl(ws, window.location.search, id));
  };
  return (
    <a href={href} onClick={go} className={className}>
      {children}
    </a>
  );
}

/** The Knowledge page's detail pane for `?entry=<id>`: what it says, where it was said word for word, and what it's related to. */
export function KnowledgeDetail({ ws, id, cache }: { ws: string; id: string; cache: EntryCache }) {
  const cached = (id: string) => cachedIn(cache, id);
  const [load, setLoad] = useState<Load>(() => cached(id));
  const [retry, setRetry] = useState(0);
  const latest = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: retry is the re-run trigger — "Try again" refetches
  useEffect(() => {
    const n = ++latest.current;
    setLoad(cached(id));
    graphNode(id, 1).then(
      (details) => {
        if (n !== latest.current) return;
        if (details) cache.set(id, details);
        else cache.delete(id);
        setLoad(details ? { state: 'ok', details } : { state: 'gone' });
      },
      // A failed refresh keeps the cached entry on screen; only a cold miss shows the error.
      () => n === latest.current && setLoad(cached(id).state === 'ok' ? cached(id) : { state: 'error' }),
    );
  }, [id, retry]);

  // A new entry moves focus to its title, so a keyboard or screen reader user lands on what they opened.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs per entry, not per refresh
  useEffect(() => heading.current?.focus({ preventScroll: true }), [id]);

  const node = load.state === 'ok' ? load.details.node : undefined;

  return (
    <article aria-labelledby="entry-title" aria-busy={load.state === 'loading'} className="card space-y-5">
      <EntryLink ws={ws} id={null} className="inline-flex min-h-10 items-center gap-1 text-sm text-[var(--muted)] hover:text-[var(--fg)] md:hidden">
        <Icon name="back" size={16} /> Back to list
      </EntryLink>
      <header className="space-y-1.5">
        {node && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--muted)]">
            <span className="chip">{KIND_NAME[node.kind]}</span>
            {node.createdAt && <time dateTime={node.createdAt}>{dayLabel(node.createdAt)}</time>}
            {node.replacedBy && (
              <EntryLink ws={ws} id={node.replacedBy} className="rounded-full border border-[var(--border)] px-2 py-0.5 font-medium text-[var(--fg)] hover:bg-[var(--subtle)]">
                Replaced — see the newer entry
              </EntryLink>
            )}
          </div>
        )}
        <h2 id="entry-title" ref={heading} tabIndex={-1} className="break-words text-[19px] font-bold outline-none">
          {node ? node.title : load.state === 'loading' ? 'Loading…' : 'Knowledge entry'}
        </h2>
      </header>

      {load.state === 'loading' && <RowSkeleton label="Loading this entry…" />}
      {load.state === 'gone' && <p role="status" className="text-sm text-[var(--muted)]">This entry doesn’t exist, or it was said somewhere you can’t read.</p>}
      {load.state === 'error' && (
        <div className="space-y-2 text-sm">
          <p role="alert" className="text-[var(--bad-fg)]">Couldn’t load this entry.</p>
          <IconButton icon="refresh" label="Try again" className="btn btn-ghost" onClick={() => setRetry((r) => r + 1)} />
        </div>
      )}
      {load.state === 'ok' && <Body ws={ws} details={load.details} />}
    </article>
  );
}

function Body({ ws, details }: { ws: string; details: GraphNodeDetails }) {
  const { node } = details;
  // The entry's own workspace: a pasted link can open one from another of yours.
  const home = node.workspaceId || ws;
  const quotes = node.quotes ?? [];
  const sources = quotes.length ? [] : sourceLinks(home, node.sources);
  const groups = connectionGroups(details);

  return (
    <>
      {node.summary && <p className="whitespace-pre-wrap break-words text-sm">{node.summary}</p>}

      <section aria-labelledby="entry-said" className="space-y-2">
        <h3 id="entry-said" className="label">Where it was said</h3>
        {quotes.length > 0 ? (
          <ul className="space-y-3">
            {quotes.map((q) => {
              const href = quoteHref(home, q);
              return (
                <li key={q.messageId} className="space-y-1">
                  <blockquote className="whitespace-pre-wrap break-words border-l-2 border-[var(--border)] pl-3 text-sm">{q.text}</blockquote>
                  <p className="flex flex-wrap items-center gap-x-2 pl-3 text-xs text-[var(--muted)]">
                    <span>
                      {q.author} · <time dateTime={q.at}>{ago(q.at)}</time>
                    </span>
                    {href && (
                      <Link href={href} className="text-[var(--accent)] hover:underline">
                        Open in chat
                      </Link>
                    )}
                  </p>
                </li>
              );
            })}
          </ul>
        ) : sources.length > 0 ? (
          <ul className="space-y-0.5">
            {sources.map((s, i) => (
              <li key={s.key}>
                <Link href={s.href} className="text-sm text-[var(--accent)] hover:underline">
                  Message {i + 1}
                  {s.inThread ? ' (in a thread)' : ''}
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-[var(--muted)]">No messages to link to.</p>
        )}
      </section>

      <section aria-labelledby="entry-related" className="space-y-2">
        <h3 id="entry-related" className="label">Related</h3>
        {groups.length === 0 ? (
          <p className="text-sm text-[var(--muted)]">Nothing related yet.</p>
        ) : (
          <>
            <NeighbourGraph details={details} onOpen={(to) => window.history.pushState(null, '', entryUrl(ws, window.location.search, to))} />
            {groups.map((g) => (
            <div key={g.relation} className="space-y-0.5">
              <h4 className="text-xs font-medium text-[var(--muted)]">{g.relation}</h4>
              <ul className="space-y-0.5">
                {g.items.map(({ entry, direction }) => (
                  <li key={`${entry.id}:${direction}`}>
                    <EntryLink ws={ws} id={entry.id} className="block rounded-lg px-2 py-1.5 hover:bg-[var(--subtle)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]">
                      <span className="break-words text-sm font-medium">{entry.title}</span>{' '}
                      <span className="text-xs text-[var(--muted)]">
                        {KIND_NAME[entry.kind]}
                        {direction === 'in' ? ' · points here' : ''}
                      </span>
                    </EntryLink>
                  </li>
                ))}
              </ul>
            </div>
            ))}
          </>
        )}
      </section>
    </>
  );
}
