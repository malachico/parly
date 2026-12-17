import Link from 'next/link';
import { me, workspaceBilling } from '@/lib/hub';
import { canvasBilling } from '@/lib/workspaceBilling';

/** The workspace is out of credits, its payment failed or its plan was cancelled: what's paused here (`what`), and the way to keep going. Owners only; nothing while it can run. */
export async function CreditsPaused({ what, ws }: { what: string; ws: string }) {
  const owner = (await me().catch(() => undefined))?.workspaces.find((w) => w.id === ws)?.owner;
  const billing = owner ? await workspaceBilling(ws) : undefined;
  const state = billing && canvasBilling(billing);
  if (!state || state.used < 1) return null;
  const [why, action] =
    state.blockedBy === 'payment' ? ['payment failed', 'Update card'] : state.blockedBy === 'cancelled' ? ['plan cancelled', 'See billing'] : ['out of credits this month', 'Add credits'];
  return (
    <p role="status" className="flex flex-wrap items-center gap-x-2 rounded-xl bg-[var(--bad-bg)] px-3 py-2 text-sm text-[var(--bad-fg)]">
      <span>⏸ {what} paused: {why}.</span>
      <Link href="/billing" className="font-semibold underline">
        {action}
      </Link>
    </p>
  );
}
