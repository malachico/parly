'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { ActivityDots } from '@/components/ActivityBar';
import { Avatar, type AvatarOf } from '@/components/Avatar';
import { activityAge, formatActivityLine, nextActivityTick } from '@/lib/activityLine';
import { subscribeLive, useLiveDownSince } from '@/lib/live';
import { type AgentActivityRow, asActivity, groupRows, leadItem, liveHref, type Placed, rowKind, shownItems, summarize, whereOf } from '@/lib/myAgents';
import { presenceLabel } from '@/lib/presence';
import { agentHref } from '@/lib/routes';

/** The live stream down this long and the lines stop claiming live (as ActivityBar's STALE_AFTER_MS). */
const STALE_AFTER_MS = 30_000;
/** Activity events for many conversations can come in bursts: one refresh per this long at most. */
const REFRESH_EVERY_MS = 3_000;

type Props = { ws: string; meId: string; rows: AgentActivityRow[]; people: Record<string, Who>; now?: number };

/** "2 working · 5 idle", and "· 1 quiet" when any are. */
export function MyAgentsCounts({ rows, now }: { rows: AgentActivityRow[]; now: number }) {
  const c = summarize(rows, now);
  return (
    <p suppressHydrationWarning className="text-sm text-[var(--muted)]">
      <span className="font-medium text-[var(--fg)]">{c.working} working</span> · {c.idle} idle
      {c.quiet > 0 && <span> · {c.quiet} quiet</span>}
    </p>
  );
}

/**
 * #861 B4, "What are my agents doing": every agent in the workspace, working first. Each row is one link (one tab
 * stop) to where the agent is working, or to its profile when idle. Re-reads the hub when activity or presence
 * changes, throttled, and moves its clock on only when a line would read differently.
 */
export function MyAgents({ ws, meId, rows, people, now: initialNow }: Props) {
  const router = useRouter();
  const downSince = useLiveDownSince();
  const [now, setNow] = useState(() => initialNow ?? Date.now());
  const all = useMemo(() => rows.flatMap((r) => r.live), [rows]);

  useEffect(() => {
    let id: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      const wait = nextActivityTick(all, Date.now());
      if (wait === undefined) return;
      id = setTimeout(() => {
        setNow(Date.now());
        arm();
      }, wait);
    };
    setNow(Date.now());
    arm();
    return () => clearTimeout(id);
  }, [all]);

  useEffect(() => {
    if (downSince === undefined) return;
    const left = downSince + STALE_AFTER_MS - Date.now();
    if (left <= 0) return setNow(Date.now());
    const id = setTimeout(() => setNow(Date.now()), left);
    return () => clearTimeout(id);
  }, [downSince]);

  useEffect(() => {
    let last = 0;
    let pending: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      pending = undefined;
      last = Date.now();
      router.refresh();
    };
    let missed = false;
    const stop = subscribeLive((e) => {
      if (e.type !== 'activity' && e.type !== 'presence') return;
      if (document.visibilityState !== 'visible') missed = true;
      else if (!pending) pending = setTimeout(refresh, Math.max(0, last + REFRESH_EVERY_MS - Date.now()));
    });
    // Events that came in while the tab was hidden were skipped: catch up once it shows again.
    const onShow = () => {
      if (document.visibilityState !== 'visible' || !missed) return;
      missed = false;
      if (!pending) refresh();
    };
    document.addEventListener('visibilitychange', onShow);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onShow);
      clearTimeout(pending);
    };
  }, [router]);

  const stale = downSince !== undefined && now - downSince >= STALE_AFTER_MS;
  const groups = useMemo(() => groupRows(rows, people, meId, now), [rows, people, meId, now]);
  return (
    <div className="flex flex-col gap-3">
      <MyAgentsCounts rows={rows} now={now} />
      {groups.map((g) => (
        <section key={g.key} aria-labelledby={`group-${g.key}`} className="flex flex-col gap-1.5">
          <h2 id={`group-${g.key}`} className="text-xs font-medium tracking-wide text-[var(--muted)] uppercase">
            {g.title}
          </h2>
          <ul className="flex flex-col divide-y divide-[var(--border)] overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)]">
            {g.rows.map((row) => {
              // The group's title already says which computer.
              const { client: _, ...who } = people[row.agentId] ?? { id: row.agentId };
              return (
                <li key={row.agentId}>
                  <AgentRow ws={ws} meId={meId} row={row} who={who} now={now} stale={stale} />
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}

const ROW = 'flex min-h-12 min-w-0 items-center gap-3 px-3 py-2 hover:bg-[var(--subtle)] focus-visible:bg-[var(--subtle)] sm:px-4';

/** `client`: the owner's computer it runs on (set only for the owner with computers on). */
export type Who = AvatarOf & Placed & { name?: string };

export function AgentRow({ ws, meId, row, who, now, stale }: { ws: string; meId: string; row: AgentActivityRow; who: Who; now: number; stale: boolean }) {
  const name = who.name ?? 'Agent';
  // Plain text: the row is already a link to the agent.
  const on = who.client && <span className="min-w-0 shrink-[999] truncate text-xs text-[var(--muted)]">on {who.client.label}</span>;
  const kind = rowKind(row, now);
  const live = shownItems(row, now);
  const lead = leadItem(row, now);
  const avatar = <Avatar who={{ ...who, presence: row.presence }} className="size-8" />;

  if (kind === 'idle' || !lead) {
    const p = presenceLabel(row.presence, now);
    const status = row.status;
    const at = status ? Date.parse(status.at) : Number.NaN;
    return (
      <Link href={agentHref(ws, row.agentId)} prefetch={false} className={ROW} data-row-kind="idle">
        {avatar}
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-baseline gap-1.5">
            <span className="min-w-0 truncate font-medium text-[var(--fg)]">{name}</span>
            {on}
          </span>
          <span suppressHydrationWarning className="truncate text-[13px] text-[var(--muted)]">
            {p.text}
            {status && ` · Last: ${status.text}${Number.isNaN(at) ? '' : ` · ${activityAge(now - at)} ago`}`}
          </span>
        </span>
      </Link>
    );
  }

  const line = formatActivityLine(asActivity(row.agentId, lead), name, { now, stale, private: !!lead.private });
  const tone = stale && line.tone === 'live' ? 'quiet' : line.tone;
  const where = whereOf(lead);
  const body = (
    <>
      {avatar}
      <span className="flex min-w-0 flex-1 flex-col">
        <span suppressHydrationWarning className="truncate text-[13px] text-[var(--muted)]" title={line.source ? `${line.label}\n${line.source}` : line.label}>
          {line.text}
        </span>
        {where && <span className="truncate text-xs text-[var(--muted)]">{where}</span>}
        {on}
      </span>
      <ActivityDots tone={tone} />
    </>
  );

  // More than one conversation: the row says so and opens to each; one tab stop until opened.
  if (live.length > 1) {
    return (
      <details className="group" data-row-kind={kind}>
        <summary className={`${ROW} cursor-pointer list-none`} aria-label={`${line.label} Working in ${live.length} conversations.`}>
          {body}
          <span className="shrink-0 text-xs text-[var(--muted)]">{live.length} conversations</span>
        </summary>
        <ul className="flex flex-col pb-1">
          {live.map((i, n) => {
            const href = liveHref(ws, row.agentId, meId, i);
            const l = formatActivityLine(asActivity(row.agentId, i), name, { now, stale, private: !!i.private });
            const label = `${whereOf(i) ?? 'A private conversation'}: ${l.text}`;
            const cls = 'flex min-h-11 min-w-0 items-center gap-2 py-1 pl-14 pr-3 text-[13px] text-[var(--muted)] sm:pr-4';
            return (
              <li key={`${n}:${i.private ? 'private' : `${i.conversation}:${i.thread ?? ''}`}`}>
                {href ? (
                  <Link href={href} prefetch={false} className={`${cls} hover:bg-[var(--subtle)]`} aria-label={label}>
                    <span suppressHydrationWarning className="truncate">
                      {label}
                    </span>
                  </Link>
                ) : (
                  <span className={cls}>
                    <span suppressHydrationWarning className="truncate">
                      {label}
                    </span>
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      </details>
    );
  }

  const href = liveHref(ws, row.agentId, meId, lead) ?? agentHref(ws, row.agentId);
  return (
    <Link href={href} prefetch={false} className={ROW} aria-label={line.label} data-row-kind={kind}>
      {body}
    </Link>
  );
}
