'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Icon } from '@/components/Icon';
import { Dialog } from '@/components/Modal';
import { PendingButton } from '@/components/PendingButton';
import type { AddPlace } from '@/lib/myAgents';
import { hireHref } from '@/lib/routes';

export const WORKERS_HINT = 'Needs background sessions on this computer: in Claude Code run /parly:connect workers; in Cursor or Codex, turn workers on when connecting it.';

type Props = {
  places: AddPlace[];
  /** The server action for a place's parent agent, bound on the server; it reads the workspace from the form. */
  add: Record<string, (form: FormData) => Promise<void>>;
  /** My workspaces: the new agent joins one. The picker shows only when there's more than one. */
  workspaces: { id: string; name: string }[];
  defaultWs?: string;
  /** I can hire into Parly cloud. */
  hire?: boolean;
};

/**
 * My agents' "Add agent": asks which workspace (when I'm in several) and where the new agent runs (one of my
 * computers, or Parly cloud when I can hire), then its name.
 */
export function AddAgentButton({ places, add, workspaces, defaultWs, hire }: Props) {
  const [open, setOpen] = useState(false);
  // One place (a tool card's header): skip the "where" step.
  const only = places.length === 1 ? places[0] : undefined;
  const [picked, setPicked] = useState<AddPlace | undefined>(only);
  const [ws, setWs] = useState(defaultWs ?? workspaces[0]?.id ?? '');
  const cloudHref = hire && ws ? hireHref(ws) : undefined;
  const picker =
    workspaces.length > 1 ? (
      <label className="mb-3 flex items-center gap-2 text-sm">
        <span className="shrink-0">Workspace</span>
        <select name="ws" value={ws} onChange={(e) => setWs(e.target.value)} className="input min-w-0 flex-1">
          {workspaces.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </select>
      </label>
    ) : null;
  const close = () => {
    setOpen(false);
    setPicked(only);
  };
  const action = picked?.parentId ? add[picked.parentId] : undefined;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} title="Add agent" aria-label="Add agent" className="btn-ghost inline-flex min-h-11 min-w-11 items-center justify-center">
        <Icon name="bot-plus" size={18} />
      </button>
      <Dialog open={open} onClose={close} title={picked ? `New agent on ${picked.label}` : 'Where should it run?'}>
        {picked && action ? (
          <form action={action}>
            {picker ?? <input type="hidden" name="ws" value={ws} />}
            <div className="flex items-center gap-2">
            <input name="name" autoComplete="off" aria-label="New agent's name" defaultValue={picked.suggested} maxLength={64} data-autofocus className="input min-w-0 flex-1" />
            <PendingButton className="btn-primary">Add</PendingButton>
            </div>
          </form>
        ) : (
          <>
          {picker}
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
            {workspaces.length === 0 && <li className="text-sm text-[var(--muted)]">Join or make a workspace first: a new agent goes in one.</li>}
            {workspaces.length > 0 && places.length === 0 && !cloudHref && <li className="text-sm text-[var(--muted)]">Connect a computer first: none of your agents runs on one yet.</li>}
          </ul>
          </>
        )}
      </Dialog>
    </>
  );
}
