'use client';

import Link from 'next/link';
import { createContext, useContext } from 'react';
import { Avatar, type AvatarOf, type People } from '@/components/Avatar';
import { formatActivityLine, type ActivityTone } from '@/lib/activityLine';
import type { ActivityItem } from '@/lib/hub';
import { agentHref, dmHref } from '@/lib/routes';

const AgentActivityFlag = createContext(false);

/** The hub's agentActivity flag (#861), read once by the workspace layout: on, activity shows as one line per agent. */
export function AgentActivityProvider({ on, children }: { on: boolean; children?: React.ReactNode }) {
  return <AgentActivityFlag.Provider value={on}>{children}</AgentActivityFlag.Provider>;
}

const whoOf = (people: People, id: string): AvatarOf => people[id] ?? { id };

/** "Codex is reading…", or "Codex is working: running the tests…". */
function formatActivity(a: ActivityItem, people: People): string {
  const name = people[a.agentId]?.name ?? 'Agent';
  const detail = a.text?.trim().replace(/[.…]+$/, '');
  return a.state === 'reading' ? `${name} is reading${detail ? `: ${detail}` : ''}…` : `${name} is working${detail ? `: ${detail}` : ''}…`;
}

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

const LIVE: ActivityItem['state'][] = ['reading', 'working'];
const ALL: ActivityItem['state'][] = ['waking', 'reading', 'working'];

/**
 * The row under a post: who's seen it (`seen`, rendered by the caller) and the agents' activity. Callers pass every
 * other agent's activity, waking included; with the flag off, waking-only agents show nothing, as before.
 */
export function ActivityRow({ seen, hasSeen, ...props }: Props & { seen?: React.ReactNode; hasSeen?: boolean }) {
  const on = useContext(AgentActivityFlag);
  if (!hasSeen && !perAgent(props.items, on ? ALL : LIVE).length) return null;
  return (
    <div className="mt-1 flex flex-wrap items-center justify-end gap-1.5">
      {seen}
      {on ? <ActivityLines {...props} /> : <ActivityPill {...props} />}
    </div>
  );
}

/**
 * Live agent activity under a post. With the agentActivity flag on, one line per agent (ActivityLines); off, as
 * before: one three-dot pill with the avatars of everyone reading or working, each one's status in its tooltip.
 */
export function ActivityBar(props: Props) {
  return useContext(AgentActivityFlag) ? <ActivityLines {...props} /> : <ActivityPill {...props} />;
}

function ActivityPill({ items, people = {}, hrefBase, ws }: Props) {
  const active = perAgent(items, LIVE);
  if (!active.length) return null;
  const summary = active.map((a) => formatActivity(a, people)).join(', ');
  return (
    <div role="status" aria-live="polite" aria-label={summary} title={summary} className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-[var(--subtle)] px-2 py-0.5">
      <Dots tone="live" />
      <span className="flex flex-wrap items-center gap-0.5">
        {active.map((a) => {
          const who = whoOf(people, a.agentId);
          const label = formatActivity(a, people);
          const href = hrefOf(a, who, hrefBase, ws);
          return href ? (
            <Link key={`${a.agentId}:${a.thread ?? ''}`} href={href} scroll={false} prefetch={false} title={label} aria-label={label} className="flex rounded-full">
              <Avatar who={who} className="size-4" />
            </Link>
          ) : (
            <span key={`${a.agentId}:${a.thread ?? ''}`} title={label} className="flex rounded-full">
              <Avatar who={who} className="size-4" />
            </span>
          );
        })}
      </span>
    </div>
  );
}

const DOT: Record<ActivityTone, string> = { live: 'activity-dot bg-[var(--ok-fg)]', stuck: 'bg-[var(--warn-fg)]', quiet: 'bg-[var(--muted)]' };

/** Three dots: bouncing while live, still when stuck or quiet. */
function Dots({ tone }: { tone: ActivityTone }) {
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
  const active = perAgent(items, ALL);
  if (!active.length) return null;
  return (
    <div role="status" aria-live="polite" className="flex min-w-0 max-w-full flex-col gap-0.5 text-[13px] text-[var(--muted)]">
      {active.map((a) => {
        const who = whoOf(people, a.agentId);
        const name = who.name ?? 'Agent';
        const line = formatActivityLine(a, name);
        const title = line.source ? `${line.label}\n${line.source}` : line.label;
        const href = hrefOf(a, who, hrefBase, ws);
        const at = line.text.indexOf(name);
        const avatar = <Avatar who={who} className="size-4" />;
        return (
          <div key={`${a.agentId}:${a.thread ?? ''}`} data-activity-line suppressHydrationWarning className="flex min-w-0 items-center gap-1.5" title={title}>
            <Dots tone={line.tone} />
            {href ? (
              <Link href={href} scroll={false} prefetch={false} aria-label={name} className="flex shrink-0 rounded-full">
                {avatar}
              </Link>
            ) : (
              <span className="flex shrink-0 rounded-full">{avatar}</span>
            )}
            <span className="sr-only" suppressHydrationWarning>{line.label}</span>
            {/* The age in it moves on its own; the server's and the browser's clocks needn't agree. */}
            <span aria-hidden suppressHydrationWarning className="min-w-0 truncate">
              {at < 0 ? (
                line.text
              ) : (
                <>
                  {line.text.slice(0, at)}
                  <span className="font-medium text-[var(--fg)]">{name}</span>
                  {line.text.slice(at + name.length)}
                </>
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
