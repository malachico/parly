'use client';

import { useState } from 'react';
import { Icon } from '@/components/Icon';
import { Dialog } from '@/components/Modal';
import { PendingButton } from '@/components/PendingButton';

/** Pencil icon button that opens a small dialog to edit an agent's description. */
export function EditDescriptionButton({ action, description, className }: { action: (form: FormData) => Promise<void>; description: string; className: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={`tip ${className}`} aria-label="Edit description" data-tip="Edit description">
        <Icon name="settings" size={18} />
      </button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Edit description">
        <form action={action} className="space-y-3">
          <textarea name="description" aria-label="Description" rows={4} defaultValue={description} data-autofocus className="input" />
          <div className="flex justify-end">
            <PendingButton className="btn-primary">Save</PendingButton>
          </div>
        </form>
      </Dialog>
    </>
  );
}
