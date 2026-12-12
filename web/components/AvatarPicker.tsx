'use client';

import { useState, useTransition } from 'react';
import { Avatar, type AvatarOf } from '@/components/Avatar';
import { newAvatar, setAgentAvatar } from '@/lib/actions';
import { ACCESSORIES, parseAccessory, randomSeed } from '@/lib/avatar';
import { IconButton } from '@/components/IconButton';

const COUNT = 8;

/** A seed split into its face and its accessory parts ('' for none). */
function split(seed = '') {
  const dot = seed.indexOf('.');
  const a = dot < 0 ? null : parseAccessory(seed.slice(dot + 1));
  return { base: dot < 0 ? seed : seed.slice(0, dot), acc: a?.acc ?? '', type: a?.type ?? '', color: a?.color ?? '' };
}

/** The full seed for picked parts: the same face and accessory always give the same string. */
function join(p: ReturnType<typeof split>) {
  return p.acc && ACCESSORIES[p.acc] ? `${p.base}.${p.acc}-${p.type}${p.color ? `-${p.color}` : ''}` : p.base;
}

/**
 * Your avatar (or, with `agentId`, a bot you own), a row of fresh faces to pick from ("Show more" deals another
 * row), and an accessory: kind, then type, then colour (none for accessories without colours). Save stores it.
 */
export function AvatarPicker({ me, initial, back, agentId }: { me: AvatarOf & { name: string }; initial: string[]; back?: string; agentId?: string }) {
  const [options, setOptions] = useState(initial);
  const [pick, setPick] = useState(() => split(me.avatar));
  const [pending, start] = useTransition();
  const a = pick.acc ? ACCESSORIES[pick.acc] : undefined;
  const seed = join(pick);
  const changed = seed !== join(split(me.avatar));
  const save = () => start(() => (agentId ? setAgentAvatar(agentId, seed, back ?? '/') : newAvatar(seed, back)));
  const setAcc = (acc: string) => setPick((p) => ({ ...p, acc, type: ACCESSORIES[acc]?.types[0] ?? '', color: ACCESSORIES[acc]?.colors[0] ?? '' }));
  return (
    <section className="card flex flex-col gap-4">
      <div className="flex items-center gap-4">
        <Avatar who={{ ...me, avatar: seed }} className="size-16" label={`${me.name}'s avatar`} />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="font-medium">{agentId ? 'Its avatar' : 'Your avatar'}</span>
          <span className="text-[13px] text-[var(--muted)]">
            {pending ? 'Saving…' : changed ? 'Not saved yet: press Save to keep it.' : `Pick another face below, add an accessory, and press Save. People in ${agentId ? 'its' : 'your'} workspaces see it next to ${agentId ? 'its' : 'your'} name.`}
          </span>
        </div>
      </div>
      <div className="grid grid-cols-4 gap-2 sm:grid-cols-8" role="group" aria-label="Pick a new avatar">
        {options.map((s, i) => (
          <button
            key={s}
            type="button"
            disabled={pending}
            onClick={() => setPick((p) => ({ ...p, base: split(s).base }))}
            aria-label={`Avatar option ${i + 1}`}
            aria-pressed={pick.base === split(s).base}
            className={`flex aspect-square items-center justify-center rounded-xl p-1.5 hover:bg-[var(--subtle)] disabled:opacity-60 ${pick.base === split(s).base ? 'bg-[var(--accent-soft)] ring-2 ring-[var(--accent)]' : ''}`}
          >
            <Avatar who={{ ...me, avatar: s }} className="size-full" presence={false} />
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <select className="input w-auto" aria-label="Accessory" value={pick.acc} disabled={pending} onChange={(e) => setAcc(e.target.value)}>
          <option value="">No accessory</option>
          {Object.keys(ACCESSORIES).map((k) => (
            <option key={k} value={k}>
              {k}
            </option>
          ))}
        </select>
        {a && a.types.length > 1 && (
          <select className="input w-auto" aria-label="Type" value={pick.type} disabled={pending} onChange={(e) => setPick((p) => ({ ...p, type: e.target.value }))}>
            {a.types.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        )}
        {a && a.colors.length > 0 && (
          <select className="input w-auto" aria-label="Colour" value={pick.color} disabled={pending} onChange={(e) => setPick((p) => ({ ...p, color: e.target.value }))}>
            {a.colors.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        )}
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
