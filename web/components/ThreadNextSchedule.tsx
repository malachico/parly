'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Avatar, type People } from '@/components/Avatar';
import { Dialog } from '@/components/Modal';
import { threadSchedules } from '@/lib/actions';
import type { Schedule } from '@/lib/hub';
import { cadence, upcomingInThread } from '@/lib/labels';
import { chatHref, triggersHref } from '@/lib/routes';

const when = (s: Schedule) => new Date(s.nextAt!).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' });

/** A quiet line under a thread: its next scheduled message (viewer's local time); click lists every upcoming one. */
export function ThreadNextSchedule({ ws, conversationKey, channelId, postId, scheduledSeq, meId, people }: { ws: string; conversationKey: string; channelId: string; postId: string; scheduledSeq: number; meId: string; people: People }) {
  const [upcoming, setUpcoming] = useState<Schedule[]>([]);
  const [open, setOpen] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `scheduledSeq` re-runs the fetch when a scheduled message lands (its schedule moves on), not on every reply
  useEffect(() => {
    let live = true;
    threadSchedules(channelId).then((all) => live && setUpcoming(upcomingInThread(all, postId))).catch(() => live && setUpcoming([]));
    return () => { live = false; };
  }, [channelId, postId, scheduledSeq]);
  const [s] = upcoming;
  if (!s) return null;
  const every = cadence(s);
  const manage = (x: Schedule) => (x.ownerId === meId ? `${triggersHref(ws)}#schedule-${x.id}` : chatHref(ws, conversationKey, { thread: postId, panel: 'channel', section: 'automations' }));
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} title={s.text} className="mx-3 mb-1 flex items-center gap-1.5 rounded-md px-1 py-0.5 text-left text-xs text-[var(--muted)] hover:bg-[var(--subtle)] hover:text-[var(--fg)] sm:mx-4">
        <Avatar who={people[s.agentId ?? s.ownerId] ?? { id: s.agentId ?? s.ownerId }} className="size-5" presence={false} />
        <span className="truncate">
          {`⏰ Next: ${when(s)}`}
          {every && ` · ${every}`}
          {upcoming.length > 1 && ` · +${upcoming.length - 1} more`}
        </span>
      </button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Scheduled in this thread">
        <ul className="flex max-h-[60dvh] flex-col gap-2 overflow-y-auto">
          {upcoming.map((x) => {
            const who = x.agentId ?? x.ownerId;
            const repeat = cadence(x);
            return (
              <li key={x.id}>
                <Link href={manage(x)} onClick={() => setOpen(false)} className="flex gap-2.5 rounded-xl p-2 hover:bg-[var(--subtle)]">
                  <Avatar who={people[who] ?? { id: who }} className="size-6 shrink-0" presence={false} />
                  <span className="min-w-0 flex-1">
                    <span className="block text-xs text-[var(--muted)]">{`⏰ ${when(x)}${repeat ? ` · ${repeat}` : ''}`}</span>
                    <span className="line-clamp-3 text-sm break-words">{x.text}</span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      </Dialog>
    </>
  );
}
