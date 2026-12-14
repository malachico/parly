'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { listAgentActions } from '@/lib/actions/agentActions';
import {
  type ActionFilters,
  type AgentAction,
  actionLabel,
  filtersQuery,
  groupByRun,
  isFiltered,
  KIND_FILTER_LABEL,
  KIND_FILTERS,
  KIND_NAME,
  mergeActions,
} from '@/lib/agentActions';
import { plural } from '@/lib/plural';

const PAGE = 50;
const POLL_MS = 10_000;

const pill = (active: boolean) =>
  `inline-flex min-h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 py-1 text-xs font-medium transition-colors ${active ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]' : 'border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] hover:bg-[var(--subtle)] hover:text-[var(--fg)]'}`;

const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const day = (iso: string) => new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric' });

type Props = { agentId: string; name: string; filters: ActionFilters; initial: AgentAction[] | null };

/** The owner's log of what an agent did, grouped by run, newest first. New rows arrive by polling every 10 seconds. */
export function AgentActionsLog({ agentId, name, filters, initial }: Props) {
  const [shown, setShown] = useState<AgentAction[]>(initial ?? []);
  const [pending, setPending] = useState<AgentAction[]>([]);
  const [failedLoad, setFailedLoad] = useState(initial === null);
  const [paused, setPaused] = useState(false);
  const [older, setOlder] = useState<'idle' | 'loading' | 'end'>((initial?.length ?? 0) < PAGE ? 'end' : 'idle');
  const [readsHidden, setReadsHidden] = useState(false);
  const latest = useRef<string | undefined>(initial?.[0]?.at);

  const go = (next: Partial<ActionFilters>) => {
    // A full navigation: the server page refetches with the new filters.
    window.location.search = filtersQuery({ ...filters, ...next });
  };

  const poll = useCallback(async () => {
    if (!latest.current) {
      const res = await listAgentActions(agentId, filters, { limit: PAGE });
      if ('error' in res) return setPaused(true);
      setPaused(false);
      setFailedLoad(false);
      if (res.actions.length) {
        latest.current = res.actions[0].at;
        setShown((s) => mergeActions(s, res.actions));
      }
      return;
    }
    const res = await listAgentActions(agentId, filters, { after: latest.current, limit: 200 });
    if ('error' in res) return setPaused(true);
    setPaused(false);
    if (!res.actions.length) return;
    latest.current = res.actions.reduce((m, a) => (a.at > m ? a.at : m), latest.current);
    setPending((p) => mergeActions(p, res.actions));
  }, [agentId, filters]);

  useEffect(() => {
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') void poll();
    }, POLL_MS);
    return () => clearInterval(t);
  }, [poll]);

  // When the log is empty with reads hidden, check whether there are reads, to say "Only reads so far".
  useEffect(() => {
    if (filters.reads || isFiltered(filters) || shown.length || failedLoad) return;
    void listAgentActions(agentId, { ...filters, reads: true }, { limit: 1 }).then((res) => setReadsHidden(!('error' in res) && res.actions.length > 0));
  }, [agentId, filters, shown.length, failedLoad]);

  const showNew = () => {
    setShown((s) => mergeActions(s, pending));
    setPending([]);
  };

  const loadOlder = async () => {
    const last = shown.at(-1);
    if (!last) return;
    setOlder('loading');
    const res = await listAgentActions(agentId, filters, { before: last.at, beforeId: last.id, limit: PAGE });
    if ('error' in res) return setOlder('idle');
    setShown((s) => mergeActions(s, res.actions));
    setOlder(res.actions.length < PAGE ? 'end' : 'idle');
  };

  const retry = async () => {
    setFailedLoad(false);
    latest.current = undefined;
    const res = await listAgentActions(agentId, filters, { limit: PAGE });
    if ('error' in res) return setFailedLoad(true);
    latest.current = res.actions[0]?.at;
    setShown(res.actions);
    setOlder(res.actions.length < PAGE ? 'end' : 'idle');
  };

  const newCount = pending.filter((p) => !shown.some((s) => s.id === p.id && s.at === p.at)).length;

  return (
    <div className="flex flex-col gap-3">
      <div role="toolbar" aria-label="Filter actions" className="-mx-1 flex flex-wrap items-center gap-2 px-1">
        <button type="button" aria-pressed={!filters.kind} className={pill(!filters.kind)} onClick={() => go({ kind: undefined })}>
          All
        </button>
        {KIND_FILTERS.map((k) => (
          <button key={k} type="button" aria-pressed={filters.kind === k} className={pill(filters.kind === k)} onClick={() => go({ kind: k })}>
            {KIND_FILTER_LABEL[k]}
          </button>
        ))}
        <span aria-hidden className="mx-1 h-5 w-px bg-[var(--border)]" />
        <button type="button" aria-pressed={filters.reads} className={pill(filters.reads)} onClick={() => go({ reads: !filters.reads })}>
          Show reads
        </button>
        <button type="button" aria-pressed={filters.failed} className={pill(filters.failed)} onClick={() => go({ failed: !filters.failed })}>
          Failed only
        </button>
      </div>

      <div aria-live="polite" className="contents">
        {paused && <p className="rounded-lg bg-[var(--subtle)] px-3 py-2 text-[13px] text-[var(--muted)]">Live updates paused, reconnecting…</p>}
        {newCount > 0 && (
          <button type="button" onClick={showNew} className="btn mx-auto min-h-11 rounded-full px-4 text-sm">
            {newCount} new
          </button>
        )}
      </div>

      {failedLoad ? (
        <Notice>
          Couldn&apos;t load actions.{' '}
          <button type="button" className="min-h-11 font-medium text-[var(--accent-ink)] underline" onClick={retry}>
            Try again
          </button>
        </Notice>
      ) : shown.length === 0 ? (
        isFiltered(filters) ? (
          <Notice>
            Nothing matches these filters.{' '}
            <button type="button" className="min-h-11 font-medium text-[var(--accent-ink)] underline" onClick={() => go({ kind: undefined, failed: false })}>
              Clear filters
            </button>
          </Notice>
        ) : readsHidden ? (
          <Notice>
            Only reads so far.{' '}
            <button type="button" className="min-h-11 font-medium text-[var(--accent-ink)] underline" onClick={() => go({ reads: true })}>
              Show reads
            </button>
          </Notice>
        ) : (
          <Notice>No actions yet. When {name} uses Parly, apps or tools, they show up here.</Notice>
        )
      ) : (
        <ol className="flex flex-col gap-4">
          {groupByRun(shown).map((g) => (
            <li key={g.key} className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)]">
              <h2 className="border-b border-[var(--border)] px-3 py-2 text-xs font-medium text-[var(--muted)] sm:px-4">
                {g.runId ? 'Run' : 'No run'} · {day(g.to)} {time(g.from)}
                {time(g.from) !== time(g.to) ? `–${time(g.to)}` : ''} · {plural(g.count, 'action', 'actions')}
              </h2>
              <ul className="divide-y divide-[var(--border)]">
                {g.actions.map((a) => (
                  <ActionRow key={a.id} a={a} />
                ))}
              </ul>
            </li>
          ))}
        </ol>
      )}

      {!failedLoad && shown.length > 0 && older !== 'end' && (
        <button type="button" onClick={loadOlder} disabled={older === 'loading'} className="btn mx-auto min-h-11 px-4 text-sm">
          {older === 'loading' ? 'Loading…' : 'Load older'}
        </button>
      )}
    </div>
  );
}

function ActionRow({ a }: { a: AgentAction }) {
  return (
    <li className={`flex min-h-11 flex-col gap-0.5 border-l-4 px-3 py-2 sm:flex-row sm:items-center sm:gap-3 sm:px-4 ${a.ok ? 'border-transparent' : 'border-[var(--bad-fg)]'}`}>
      <span className="flex min-w-0 flex-1 items-center gap-2">
        <span className="shrink-0 rounded bg-[var(--subtle)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--muted)]">{KIND_NAME[a.kind]}</span>
        <span className="truncate text-sm text-[var(--fg)]">{actionLabel(a)}</span>
        {!a.ok && <span className="shrink-0 text-xs font-medium text-[var(--bad-fg)]">Failed</span>}
      </span>
      {a.detail && <span className="min-w-0 truncate text-[13px] text-[var(--muted)] sm:max-w-[40%]">{a.detail}</span>}
      <span className="shrink-0 text-xs text-[var(--muted)]">
        <time dateTime={a.at}>{time(a.at)}</time>
        {typeof a.ms === 'number' && ` · ${a.ms < 1000 ? `${a.ms} ms` : `${(a.ms / 1000).toFixed(1)} s`}`}
      </span>
    </li>
  );
}

function Notice({ children }: { children: React.ReactNode }) {
  return <p className="rounded-xl border border-dashed border-[var(--border)] px-4 py-6 text-center text-sm text-[var(--muted)]">{children}</p>;
}
