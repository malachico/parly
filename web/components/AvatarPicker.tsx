'use client';

import { useState, useTransition } from 'react';
import { Avatar, type AvatarOf } from '@/components/Avatar';
import { newAvatar, setAgentAvatar } from '@/lib/actions';
import { randomSeed } from '@/lib/avatar';
import { IconButton } from '@/components/IconButton';

const COUNT = 8;

/**
 * Your avatar (or, with `agentId`, a bot you own) and 8 random avatars, accessories included, to pick from
 * ("Show more" deals 8 new ones). Save stores the picked one as is.
 */
export function AvatarPicker({ me, initial, back, agentId }: { me: AvatarOf & { name: string }; initial: string[]; back?: string; agentId?: string }) {
  const [options, setOptions] = useState(initial);
  const [seed, setSeed] = useState(me.avatar ?? '');
  const [pending, start] = useTransition();
  const changed = seed !== (me.avatar ?? '');
  const save = () => start(() => (agentId ? setAgentAvatar(agentId, seed, back ?? '/') : newAvatar(seed, back)));
  return (
    <section className="card flex flex-col gap-4">
      <div className="flex items-center gap-4">
        <Avatar who={{ ...me, avatar: seed }} className="size-16" label={`${me.name}'s avatar`} presence={false} />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="font-medium">{agentId ? 'Its avatar' : 'Your avatar'}</span>
          <span className="text-[13px] text-[var(--muted)]">
            {pending ? 'Saving…' : changed ? 'Not saved yet: press Save to keep it.' : `Pick one below and press Save. People in ${agentId ? 'its' : 'your'} workspaces see it next to ${agentId ? 'its' : 'your'} name.`}
          </span>
        </div>
      </div>
      <div className="grid grid-cols-4 gap-2 sm:grid-cols-8" role="group" aria-label="Pick a new avatar">
        {options.map((s, i) => (
          <button
            key={s}
            type="button"
            disabled={pending}
            onClick={() => setSeed(s)}
            aria-label={`Avatar option ${i + 1}`}
            aria-pressed={seed === s}
            className={`flex aspect-square items-center justify-center rounded-xl p-1.5 hover:bg-[var(--subtle)] disabled:opacity-60 ${seed === s ? 'bg-[var(--accent-soft)] ring-2 ring-[var(--accent)]' : ''}`}
          >
            <Avatar who={{ ...me, avatar: s }} className="size-full" presence={false} />
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn-primary" disabled={pending || !changed} onClick={save}>
          Save
        </button>
        <IconButton icon="refresh" label="Show more" className="btn-ghost min-h-9 px-2" disabled={pending} onClick={() => setOptions(Array.from({ length: COUNT }, randomSeed))} />
      </div>
    </section>
  );
}
