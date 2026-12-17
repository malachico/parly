import Link from 'next/link';
import { me, workspaceBilling } from '@/lib/hub';
import { canvasBilling } from '@/lib/workspaceBilling';

/** The workspace is out of credits: what's paused here (`what`), and the way to keep going. Owners only; nothing while there are credits. */
export async function CreditsPaused({ what, ws }: { what: string; ws: string }) {
  const owner = (await me().catch(() => undefined))?.workspaces.find((w) => w.id === ws)?.owner;
  const billing = owner ? await workspaceBilling(ws) : undefined;
  if (!billing || canvasBilling(billing).used < 1) return null;
  return (
    <p role="status" className="flex flex-wrap items-center gap-x-2 rounded-xl bg-[var(--bad-bg)] px-3 py-2 text-sm text-[var(--bad-fg)]">
      <span>⏸ {what} paused: out of credits this month.</span>
      <Link href="/billing" className="font-semibold underline">
        Add credits
      </Link>
    </p>
  );
}
