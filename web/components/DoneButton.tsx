'use client';

import { useOptimistic } from 'react';
import { Icon } from '@/components/Icon';
import { PendingButton } from '@/components/PendingButton';

/** A thread's Done/Reopen toggle: its label flips on click, before the server answers (and flips back if it fails). */
export function DoneButton({ done, action }: { done: boolean; action: (formData: FormData) => void | Promise<void> }) {
  const [shown, setShown] = useOptimistic(done);
  return (
    <form
      action={async (fd) => {
        setShown(!done);
        await action(fd);
      }}
      className="inline"
    >
      <PendingButton
        type="submit"
        className="tip msg-act"
        data-tip={shown ? 'Reopen thread' : 'Mark thread as done'}
        aria-label={shown ? 'Reopen thread' : 'Mark thread as done'}
      >
        <Icon name={shown ? 'reopen' : 'check'} size={16} />
      </PendingButton>
    </form>
  );
}
