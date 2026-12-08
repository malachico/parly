'use client';

import { useState } from 'react';
import { Icon } from '@/components/Icon';
import { Dialog } from '@/components/Modal';
import { PendingButton } from '@/components/PendingButton';

/** "Add agent on this client": an icon button that opens a small dialog to name the new agent. */
export function AddSiblingButton({ action, suggested, className, disabledHint }: { action: (form: FormData) => Promise<void>; suggested: string; className: string; disabledHint?: string }) {
  const [open, setOpen] = useState(false);
  // Not available yet: a dimmed button that still opens a dialog saying how to turn it on (a hover title alone is invisible on touch).
  if (disabledHint) {
    return (
      <>
        <button type="button" onClick={() => setOpen(true)} className={`tip ${className} opacity-40`} aria-label={`Add agent on this client: ${disabledHint}`} data-tip={disabledHint}>
          <Icon name="bot-plus" size={18} />
        </button>
        <Dialog open={open} onClose={() => setOpen(false)} title="Add agent on this client">
          <p className="text-sm">{disabledHint}</p>
        </Dialog>
      </>
    );
  }
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={`tip ${className}`} aria-label="Add agent on this client" data-tip="Add agent on this client">
        <Icon name="bot-plus" size={18} />
      </button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Add agent on this client">
        <form action={action} className="flex items-center gap-2">
          <input name="name" autoComplete="off" aria-label="New agent's name" placeholder={suggested} maxLength={64} data-autofocus className="input min-w-0 flex-1" />
          <PendingButton className="btn-primary">Add</PendingButton>
        </form>
      </Dialog>
    </>
  );
}
