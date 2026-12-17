'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { Avatar, type AvatarOf, type People } from '@/components/Avatar';
import { activityShows, formatActivityLine, nextActivityTick, type ActivityTone } from '@/lib/activityLine';
import type { ActivityItem } from '@/lib/hub';
import { useLiveDownSince } from '@/lib/live';
import { agentHref, dmHref } from '@/lib/routes';

const whoOf = (people: People, id: string): AvatarOf => people[id] ?? { id };

type Props = { items?: ActivityItem[]; people?: People; hrefBase?: string; ws?: string };

/** Where an agent's avatar goes: the thread it's active in, else a DM with it. */
function hrefOf(a: ActivityItem, who: AvatarOf, hrefBase?: string, ws?: string): string | undefined {
  if (a.thread && hrefBase) return `${hrefBase}${hrefBase.includes('?') ? '&' : '?'}thread=${encodeURIComponent(a.thread)}`;
  return ws && !who.webhookChannel ? dmHref(ws, a.agentId) : undefined;
}

/** One item per agent: working beats reading beats waking. */
function perAgent(items: ActivityItem[] | undefined, states: ActivityItem['state'][]): ActivityItem[] {
  const rank = (s: ActivityItem['state']) => (s === 'working' ? 2 : s === 'reading' ? 1 : 0);
  const byAgent = new Map<string, ActivityItem>();
  for (const a of items ?? []) {
    if (!states.includes(a.state)) continue;
    const prev = byAgent.get(a.agentId);
    if (!prev || rank(a.state) >= rank(prev.state)) byAgent.set(a.agentId, a);
  }
  return [...byAgent.values()];
}

const ALL: ActivityItem['state'][] = ['waking', 'reading', 'working'];

/**
 * The row under a post: who's seen it (`seen`, rendered by the caller) and the agents' activity. Callers pass every
 * other agent's activity, waking included.
 */
export function ActivityRow({ seen, hasSeen, rowThread, ...props }: Props & { seen?: React.ReactNode; hasSeen?: boolean; rowThread?: string }) {
  // A thread with replies shows its own agents in its row (ThreadRowActivity), not here too.
  if (rowThread) props = { ...props, items: props.items?.filter((a) => a.thread !== rowThread) };
  if (!hasSeen && !perAgent(props.items, ALL).length) return null;
  return (
    <div className="mt-1 flex flex-wrap items-center justify-end gap-1.5">
      {seen}
      <ActivityLines {...props} />
    </div>
  );
}

/** Live agent activity under a post: one line per agent (ActivityLines). */
export function ActivityBar(props: Props) {
  return <ActivityLines {...props} />;
}

// Quiet dots are hollow, so fresh and quiet differ without the bounce (reduced motion) and without colour.
const DOT: Record<ActivityTone, string> = { live: 'activity-dot bg-[var(--ok-fg)]', stuck: 'bg-[var(--warn-fg)]', quiet: 'border border-[var(--muted)]' };

/** `truncate` without its nowrap, which would drop the pieces' leading spaces (" · 20s ago"). */
const CUT = 'overflow-hidden text-ellipsis';

/** The live stream down this long and the lines stop claiming live (#861 B5). */
export const STALE_AFTER_MS = 30_000;

/**
 * The clock the lines read, moved on only when one of them would change (nextActivityTick) or the stream has been
 * down STALE_AFTER_MS: going quiet, stuck or gone costs no fetch.
 */
function useActivityClock(items: ActivityItem[], downSince: number | undefined): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let id: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      const t = Date.now();
      const stale = downSince !== undefined && t - downSince < STALE_AFTER_MS ? downSince + STALE_AFTER_MS - t : undefined;
      const waits = [nextActivityTick(items, t), stale].filter((w): w is number => w !== undefined);
      if (!waits.length) return;
      id = setTimeout(() => {
        setNow(Date.now());
        arm();
      }, Math.min(...waits));
    };
    arm();
    return () => clearTimeout(id);
  }, [items, downSince]);
  return now;
}

/** Three dots: bouncing while live, still when stuck or quiet. Shared by every surface that shows activity. */
export function ActivityDots({ tone }: { tone: ActivityTone }) {
  const cls = `size-1 rounded-full ${DOT[tone]}`;
  return (
    <span aria-hidden data-tone={tone} className="inline-flex shrink-0 items-center gap-0.5 px-0.5">
      <span className={cls} />
      <span className={`${cls} [animation-delay:400ms]`} />
      <span className={`${cls} [animation-delay:800ms]`} />
    </span>
  );
}

/**
 * #861 B1: `[dots] [avatar] Name · what · age`, one line per agent, waking included. The sentence is the line's
 * accessible name; where the line came from is in its tooltip. Quiet adds "What can I do?" (the agent's profile).
 */
function ActivityLines({ items, people = {}, hrefBase, ws }: Props) {
  const all = useMemo(() => perAgent(items, ALL), [items]);
  const downSince = useLiveDownSince();
  const now = useActivityClock(all, downSince);
  const stale = downSince !== undefined && now - downSince >= STALE_AFTER_MS;
  const active = all.filter((a) => activityShows(a, now));
  if (!active.length) return null;
  return (
    <div role="status" aria-live="polite" className="flex min-w-0 max-w-full flex-col gap-0.5 text-[13px] text-[var(--muted)]">
      {active.map((a) => {
        const who = whoOf(people, a.agentId);
        const name = who.name ?? 'Agent';
        const line = formatActivityLine(a, name, { now, stale });
        const title = line.source ? `${line.label}\n${line.source}` : line.label;
        const href = hrefOf(a, who, hrefBase, ws);
        const { lead, body, trail, started } = line.parts;
        const at = lead.indexOf(name);
        const avatar = <Avatar who={who} className="size-4" presence={false} />;
        return (
          <div key={`${a.agentId}:${a.thread ?? ''}`} data-activity-line data-tone={line.tone} suppressHydrationWarning className="flex min-w-0 items-center gap-1.5" title={title}>
            <ActivityDots tone={stale && line.tone === 'live' ? 'quiet' : line.tone} />
            {href ? (
              <Link href={href} scroll={false} prefetch={false} aria-label={name} className="flex shrink-0 rounded-full">
                {avatar}
              </Link>
            ) : (
              <span className="flex shrink-0 rounded-full">{avatar}</span>
            )}
            <span className="sr-only" suppressHydrationWarning>
              {line.label}
            </span>
            {/* The age in it moves on its own; the server's and the browser's clocks needn't agree. On a narrow
                line "started" goes first, then the agent's text shortens; the name and the age stay whole. */}
            <span aria-hidden className="flex min-w-0 overflow-hidden whitespace-pre">
              <span suppressHydrationWarning className={`max-w-full shrink-0 ${CUT}`}>
                {at < 0 ? (
                  lead
                ) : (
                  <>
                    {lead.slice(0, at)}
                    <span className="font-medium text-[var(--fg)]">{name}</span>
                    {lead.slice(at + name.length)}
                  </>
                )}
              </span>
              {body && (
                <span suppressHydrationWarning className={`min-w-0 ${CUT}`}>
                  {body}
                </span>
              )}
              {trail && (
                <span suppressHydrationWarning className="shrink-0">
                  {trail}
                </span>
              )}
              {started && (
                <span suppressHydrationWarning className="hidden shrink-0 sm:inline">
                  {started}
                </span>
              )}
            </span>
            {line.tone === 'quiet' && ws && !who.webhookChannel && (
              <Link href={agentHref(ws, a.agentId)} prefetch={false} className="shrink-0 underline">
                What can I do?
              </Link>
            )}
          </div>
        );
      })}
    </div>
  );
}

/**
 * #861 B2, the thread row: `●●● Compi`, or `●●● 2 agents` when several are at it; dots only on mobile. Only quiet
 * runs: still gray dots and no name. Every line in full is in the tooltip and read out.
 * Rendered inside the row's link, so no links of its own.
 */
export function ThreadRowActivity({ items, people = {} }: Pick<Props, 'items' | 'people'>) {
  const all = useMemo(() => perAgent(items, ALL), [items]);
  const downSince = useLiveDownSince();
  const now = useActivityClock(all, downSince);
  const stale = downSince !== undefined && now - downSince >= STALE_AFTER_MS;
  const shown = all.filter((a) => activityShows(a, now));
  if (!shown.length) return null;
  const lines = shown.map((a) => ({ a, line: formatActivityLine(a, people[a.agentId]?.name ?? 'Agent', { now, stale }) }));
  const awake = lines.filter(({ line }) => line.tone !== 'quiet');
  const tone: ActivityTone = stale || !awake.length ? 'quiet' : awake.some(({ line }) => line.tone === 'live') ? 'live' : 'stuck';
  const words = awake.length === 1 ? (people[awake[0].a.agentId]?.name ?? 'Agent') : awake.length > 1 ? `${awake.length} agents` : undefined;
  const label = lines.map(({ line }) => line.label).join(' ');
  return (
    <span data-thread-activity data-tone={tone} title={lines.map(({ line }) => line.label).join('\n')} suppressHydrationWarning className="inline-flex items-center gap-1 text-xs font-normal text-[var(--muted)]">
      <ActivityDots tone={tone} />
      {words && (
        <span aria-hidden className="hidden max-w-32 truncate sm:inline">
          {words}
        </span>
      )}
      <span className="sr-only" suppressHydrationWarning>
        {label}
      </span>
    </span>
  );
}
