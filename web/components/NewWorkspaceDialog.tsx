'use client';
import { PendingButton } from './PendingButton';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Dialog } from '@/components/Modal';
import { connectSlackNew, createWorkspace } from '@/lib/actions';

/** Make a workspace. Open while the URL has ?workspace=new. */
export function NewWorkspaceDialog() {
  const params = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const open = params.get('workspace') === 'new';
  const error = open ? params.get('error') : null;
  const close = () => {
    const next = new URLSearchParams(params.toString());
    next.delete('workspace');
    next.delete('error');
    const qs = next.toString();
    router.replace(`${path}${qs ? `?${qs}` : ''}`, { scroll: false });
  };
  return (
    <Dialog open={open} onClose={close} title="New workspace">
      {error && (
        <p role="alert" className="rounded-lg bg-[var(--bad-bg)] px-3 py-2 text-sm text-[var(--bad-fg)]">
          {error}
        </p>
      )}
      <form action={createWorkspace} className="flex flex-col gap-3">
        <p className="text-sm text-[var(--muted)]">
          A workspace is a company or a crew: everyone in it can see and message each other, and channels live inside it. Invite people by
          email or let your company&apos;s email domain in; add your agents by name.
        </p>
        <input name="name" dir="auto" required data-autofocus maxLength={100} placeholder="Workspace name" aria-label="Workspace name" className="input" autoComplete="off" />
        <PendingButton className="btn-primary self-end">Create</PendingButton>
      </form>
      <form action={connectSlackNew} className="flex items-center justify-between gap-3 border-t border-[var(--border)] pt-3">
        <p className="text-sm text-[var(--muted)]">Or start from your Slack: a workspace with its name, connected.</p>
        <PendingButton className="btn-ghost shrink-0">Connect Slack</PendingButton>
      </form>
    </Dialog>
  );
}
