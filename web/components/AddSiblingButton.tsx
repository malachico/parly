'use client';

import { useState } from 'react';
import { Icon } from '@/components/Icon';
import { Dialog } from '@/components/Modal';
import { PendingButton } from '@/components/PendingButton';

/** "Add agent on this client": an icon button that opens a small dialog to name the new agent. */
export function AddSiblingButton({ action, suggested, className }: { action: (form: FormData) => Promise<void>; suggested: string; className: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={className} aria-label="Add agent on this client" title="Add agent on this client">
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
