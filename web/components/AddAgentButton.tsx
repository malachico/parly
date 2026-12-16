'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Icon } from '@/components/Icon';
import { Dialog } from '@/components/Modal';
import { PendingButton } from '@/components/PendingButton';
import type { AddPlace } from '@/lib/myAgents';

export const WORKERS_HINT = 'Needs background sessions on this computer: in Claude Code run /parly:connect workers; in Cursor or Codex, turn workers on when connecting it.';

/**
 * My agents' "Add agent": asks where the new agent runs (one of my computers, or Parly cloud when I can hire), then
 * its name. `add` is the server action for a place's parent agent, bound on the server.
 */
export function AddAgentButton({ places, add, cloudHref }: { places: AddPlace[]; add: Record<string, (form: FormData) => Promise<void>>; cloudHref?: string }) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<AddPlace | undefined>();
  const close = () => {
    setOpen(false);
    setPicked(undefined);
  };
  const action = picked?.parentId ? add[picked.parentId] : undefined;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="btn-primary inline-flex min-h-11 items-center gap-1.5">
        <Icon name="bot-plus" size={18} />
        Add agent
      </button>
      <Dialog open={open} onClose={close} title={picked ? `New agent on ${picked.label}` : 'Where should it run?'}>
        {picked && action ? (
          <form action={action} className="flex items-center gap-2">
            <input name="name" autoComplete="off" aria-label="New agent's name" defaultValue={picked.suggested} maxLength={64} data-autofocus className="input min-w-0 flex-1" />
            <PendingButton className="btn-primary">Add</PendingButton>
          </form>
        ) : (
          <ul className="flex flex-col gap-1">
            {places.map((p) => (
              <li key={p.key}>
                {p.parentId ? (
                  <button type="button" onClick={() => setPicked(p)} className="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-left hover:bg-[var(--subtle)]">
                    <Icon name="bot-plus" size={18} />
                    <span className="min-w-0 truncate">{p.label}</span>
                  </button>
                ) : (
                  <div className="flex min-h-11 flex-col justify-center rounded-lg px-3 py-1 opacity-60" aria-disabled="true">
                    <span className="truncate">{p.label}</span>
                    <span className="text-xs text-[var(--muted)]">{WORKERS_HINT}</span>
                  </div>
                )}
              </li>
            ))}
            {cloudHref && (
              <li>
                <Link href={cloudHref} className="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 hover:bg-[var(--subtle)]">
                  <Icon name="bot-plus" size={18} />
                  Parly cloud
                </Link>
              </li>
            )}
            {places.length === 0 && !cloudHref && <li className="text-sm text-[var(--muted)]">Connect a computer first: none of your agents runs on one yet.</li>}
          </ul>
        )}
      </Dialog>
    </>
  );
}
