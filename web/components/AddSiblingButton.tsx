'use client';

import { useState } from 'react';
import { Icon } from '@/components/Icon';
import { Dialog } from '@/components/Modal';
import { PendingButton } from '@/components/PendingButton';

/** "Add agent on this client": an icon button that opens a small dialog to name the new agent. */
export function AddSiblingButton({ action, suggested, className, disabledHint }: { action: (form: FormData) => Promise<void>; suggested: string; className: string; disabledHint?: string }) {
  const [open, setOpen] = useState(false);
  // A disabled button shows no tooltip in every browser, so the hint sits on a wrapper.
  if (disabledHint) {
    return (
      <span title={disabledHint} className="inline-flex">
        <button type="button" disabled className={`${className} opacity-40`} aria-label={`Add agent on this client: ${disabledHint}`}>
          <Icon name="bot-plus" size={18} />
        </button>
      </span>
    );
  }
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
