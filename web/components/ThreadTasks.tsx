'use client';

import Link from 'next/link';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import type { People } from '@/components/Avatar';
import { ErrorNote } from '@/components/ui';
import { type ThreadTask, type ThreadTaskRow, threadTasks, updateThreadTask } from '@/lib/actions';
import { channelHref } from '@/lib/routes';
import { IconButton } from '@/components/IconButton';

// `enabled` is always true from the hub now (kept for older clients); nothing renders until the tasks load.
type Loaded = { enabled: boolean; tasks: ThreadTaskRow[] } | { error: string } | undefined;

// Last answer per channel and per thread, so a thread opens with its task bar already there (no pop-in that
// shifts the thread); the fetch on mount only confirms it. The channel list (fetched by the panel's Tasks link)
// seeds a thread not opened yet.
type Tasks = { enabled: boolean; tasks: ThreadTaskRow[] };
const cache = new Map<string, Tasks>();
function cached(channelId: string, post?: string): Tasks | undefined {
  const hit = cache.get(`${channelId}:${post ?? ''}`);
  if (hit || !post) return hit;
  const all = cache.get(`${channelId}:`);
  return all && { enabled: all.enabled, tasks: all.tasks.filter((r) => r.post === post) };
}

// One fetch per key at a time, shared by every hook on that key (feed rows, panel Tasks link, list, header).
// A refetch asked for mid-fetch queues one more run after it, so a change made during a fetch is never missed.
type Result = Tasks | { error: string };
const subs = new Map<string, Set<(v: Result) => void>>();
const running = new Map<string, boolean>(); // key → another run queued
const rowJson = (rows: ThreadTaskRow[] | undefined, post: string) => JSON.stringify(rows?.find((r) => r.post === post) ?? null);
export function fetchTasks(channelId: string, post?: string) {
  const key = `${channelId}:${post ?? ''}`;
  if (running.has(key)) return void running.set(key, true);
  running.set(key, false);
  threadTasks(channelId, post)
    .catch(() => ({ error: 'Could not load tasks.' }))
    .then((v) => {
      const again = running.get(key);
      running.delete(key);
      if ('enabled' in v) {
        const all = post ? cache.get(`${channelId}:`) : undefined;
        cache.set(key, v);
        // The thread's task changed (claim, done, status, hub reset): refresh the channel list the feed shows.
        if (all && rowJson(all.tasks, post as string) !== rowJson(v.tasks, post as string)) fetchTasks(channelId);
      }
      for (const f of subs.get(key) ?? []) f(v);
      if (again) fetchTasks(channelId, post);
    });
}

/** No `channelId` (a DM's timeline): fetches nothing. */
export function useTasks(channelId?: string, post?: string, refresh?: unknown) {
  const [data, setData] = useState<Loaded>(() => (channelId ? cached(channelId, post) : undefined));
  const key = channelId && `${channelId}:${post ?? ''}`;
  useEffect(() => {
    if (!key) return;
    // A failed refetch keeps what's shown instead of hiding the bar (each new message refetches).
    const f = (v: Result) => setData((prev) => ('error' in v && prev && !('error' in prev) ? prev : v));
    const set = subs.get(key) ?? new Set();
    subs.set(key, set.add(f));
    return () => void set.delete(f);
  }, [key]);
  const load = useCallback(() => {
    if (channelId) fetchTasks(channelId, post);
  }, [channelId, post]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `refresh` only re-runs the fetch
  useEffect(load, [load, refresh]);
  return [data, load, setData] as const;
}

const STATE_LABEL: Record<ThreadTask['state'], string> = { open: 'Open', in_progress: 'In progress', waiting: 'Waiting', stuck: 'Stuck' };

export function TaskLine({ task, done, people }: { task: ThreadTask; done: boolean; people: People }) {
  const name = (id: string) => people[id]?.name ?? id;
  return (
    <>
      {done ? <span className="chip !bg-[var(--ok-bg)] !text-[var(--ok-fg)]">Done</span> : <span className={`chip ${task.state === 'stuck' ? '!bg-[var(--bad-bg)] !text-[var(--bad-fg)]' : ''}`}>{STATE_LABEL[task.state]}</span>}
      <span className="text-[var(--muted)]">{task.owner ? name(task.owner) : 'Unowned'}</span>
      {task.status && <span className="min-w-0 [overflow-wrap:anywhere]">{task.status}</span>}
    </>
  );
}

/** Under the thread header: the thread's task, Claim when unowned, Done/Reopen when the existing toggle isn't shown. */
export function ThreadTaskHeader({ ws, channelId, post, done, people, showDoneButton, onDone, refresh }: { ws: string; channelId: string; post: string; done: boolean; people: People; showDoneButton: boolean; onDone: (done: boolean) => void; /** Refetch when this changes (hub-side resets the header didn't cause). */ refresh?: string }) {
  const [data, reload] = useTasks(channelId, post, refresh);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // ponytail: holds the bar's height while loading (cold page load, deep link) so the thread doesn't shift.
  if (!data || 'error' in data) return <div aria-hidden className="border-b border-[var(--border)] px-4 py-2"><div className="min-h-8" /></div>;
  if (!data.enabled) return null;
  const task = data.tasks[0]?.task;
  const act = async (body: { claim?: true; done?: boolean }) => {
    setBusy(true);
    setError(undefined);
    const res = await updateThreadTask(ws, channelId, post, body).catch(() => ({ ok: false as const, error: 'Something went wrong.' }));
    setBusy(false);
    if (!res.ok) return setError(res.error);
    if (body.done !== undefined) onDone(body.done);
    reload();
  };
  return (
    <div aria-label="Task" className="flex flex-col gap-2 border-b border-[var(--border)] px-4 py-2 text-xs">
      <div className="flex min-h-8 min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        {task ? <TaskLine task={task} done={done} people={people} /> : <span className="text-[var(--muted)]">{done ? 'Done' : 'No task yet'}</span>}
        <span className="ml-auto flex gap-2">
          {!done && !task?.owner && <IconButton icon="person" label="Claim" iconSize={16} tipAlign="end" className="btn-ghost !min-h-8 !px-2" disabled={busy} onClick={() => act({ claim: true })} />}
          {showDoneButton && <IconButton icon={done ? 'reopen' : 'check'} label={done ? 'Reopen' : 'Done'} iconSize={16} tipAlign="end" className="btn-ghost !min-h-8 !px-2" disabled={busy} onClick={() => act({ done: !done })} />}
        </span>
      </div>
      <ErrorNote error={error} />
    </div>
  );
}

/** The channel's threads that have a task (`?filter=tasks`); `fallback` (the normal timeline) if the hub says `enabled: false`, which it no longer does. */
export function ThreadTaskList({ ws, channelId, people, fallback }: { ws: string; channelId: string; people: People; fallback: ReactNode }) {
  const [data, reload, setData] = useTasks(channelId);
  if (data && 'enabled' in data && !data.enabled) return <>{fallback}</>;
  return (
    <section aria-label="Thread tasks" className="py-2">
      {!data && <p className="py-10 text-center text-sm text-[var(--muted)]">Loading tasks…</p>}
      {data && 'error' in data && (
        <div className="flex flex-col items-center gap-2 py-6">
          <ErrorNote error={data.error} />
          <IconButton icon="refresh" label="Try again" className="btn-ghost" onClick={() => { setData(undefined); reload(); }} />
        </div>
      )}
      {data && 'tasks' in data && data.tasks.length === 0 && <p className="py-10 text-center text-sm text-[var(--muted)]">No thread tasks in this channel.</p>}
      {data && 'tasks' in data && data.tasks.length > 0 && (
        <ul className="flex flex-col">
          {data.tasks.map((row) => (
            <li key={row.post}>
              <Link href={channelHref(ws, channelId, { thread: row.post, filter: 'tasks' })} className="flex min-w-0 flex-col gap-1 rounded-lg px-3 py-2 hover:bg-[var(--subtle)]">
                <span className="truncate text-sm">{row.text || 'Thread'}</span>
                <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                  <TaskLine task={row.task} done={row.done} people={people} />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The "Tasks" link in the channel panel's thread filter, shown once the tasks load. */
export function TasksFilterLink({ ws, channelId }: { ws: string; channelId: string }) {
  const [data] = useTasks(channelId);
  if (!data || !('enabled' in data) || !data.enabled) return null;
  return <Link href={channelHref(ws, channelId, { filter: 'tasks' })} className="text-[var(--accent)] hover:underline">Tasks</Link>;
}
