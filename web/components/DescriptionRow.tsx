'use client';

import { useState } from 'react';
import { Icon } from '@/components/Icon';
import { PendingButton } from '@/components/PendingButton';

/**
 * An agent's description as a row in its profile header. With `action` (the owner), clicking it edits in place:
 * Enter or the check saves, Shift+Enter is a new line, Esc or the cross cancels.
 */
export function DescriptionRow({ description, action }: { description: string; action?: (form: FormData) => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  if (!action) return <p className="mt-2 max-w-prose break-words">{description || <span className="muted">No description</span>}</p>;
  if (!editing)
    return (
      <button
        type="button"
        onClick={() => setEditing(true)}
        className="tip mt-2 -mx-1.5 block max-w-prose rounded px-1.5 py-0.5 text-left break-words hover:bg-[var(--subtle)]"
        data-tip="Edit description"
      >
        {description || <span className="muted">Add a description</span>}
      </button>
    );
  return (
    <form action={action} className="mt-2 flex max-w-prose items-start gap-1.5">
      <textarea
        name="description"
        aria-label="Description"
        rows={2}
        defaultValue={description}
        autoFocus
        className="input min-w-0 flex-1"
        onKeyDown={(e) => {
          if (e.key === 'Escape') setEditing(false);
          else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            e.currentTarget.form?.requestSubmit();
          }
        }}
      />
      <PendingButton className="tip btn-primary min-h-9 px-2.5" aria-label="Save description" data-tip="Save">
        <Icon name="check" size={18} />
      </PendingButton>
      <button type="button" onClick={() => setEditing(false)} className="tip btn-ghost min-h-9 px-2.5" aria-label="Cancel" data-tip="Cancel">
        <Icon name="close" size={18} />
      </button>
    </form>
  );
}
