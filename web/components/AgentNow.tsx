'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { ActivityDots } from '@/components/ActivityBar';
import { formatActivityLine, nextActivityTick } from '@/lib/activityLine';
import type { LiveItem, Presence } from '@/lib/hub-types';
import { asActivity, shownItems, whereOf, liveHref } from '@/lib/myAgents';
import { presenceLabel } from '@/lib/presence';

/**
 * An agent profile's "Now" (#861): each conversation it's live in as one activity line with its link, or "Not working
 * on anything right now." plus how it's present. Lines age on the clock, as in the chat.
 */
export function AgentNow({ ws, meId, agentId, name, live, presence, now: initialNow }: { ws: string; meId: string; agentId: string; name: string; live: LiveItem[]; presence?: Presence; now?: number }) {
  const [now, setNow] = useState(() => initialNow ?? Date.now());
  useEffect(() => {
    let id: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      const wait = nextActivityTick(live, Date.now());
      if (wait === undefined) return;
      id = setTimeout(() => {
        setNow(Date.now());
        arm();
      }, wait);
    };
    setNow(Date.now());
    arm();
    return () => clearTimeout(id);
  }, [live]);

  const shown = shownItems({ agentId, live }, now);
  return (
    <section aria-label="Now" className="flex flex-col gap-2" data-agent-now>
      <h3 className="label">Now</h3>
      {shown.length === 0 ? (
        <p className="m-0 text-sm text-[var(--muted)]">
          Not working on anything right now.
          {presence && <span suppressHydrationWarning> {presenceLabel(presence, now).text}</span>}
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-1 p-0">
          {shown.map((i, n) => {
            const line = formatActivityLine(asActivity(agentId, i), name, { now, private: !!i.private });
            const where = whereOf(i);
            const href = liveHref(ws, agentId, meId, i);
            const body = (
              <>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span suppressHydrationWarning className="truncate text-sm" title={line.label}>
                    {line.text}
                  </span>
                  {where && <span className="truncate text-xs text-[var(--muted)]">{where}</span>}
                </span>
                <ActivityDots tone={line.tone} />
              </>
            );
            const cls = 'flex min-h-11 min-w-0 items-center gap-3 rounded-lg px-2 py-1';
            return (
              <li key={`${n}:${i.private ? 'private' : `${i.conversation}:${i.thread ?? ''}`}`} data-tone={line.tone}>
                {href ? (
                  <Link href={href} prefetch={false} className={`${cls} hover:bg-[var(--subtle)]`} aria-label={line.label}>
                    {body}
                  </Link>
                ) : (
                  <span className={cls}>{body}</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
