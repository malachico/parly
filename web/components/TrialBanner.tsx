import Link from 'next/link';
import type { TrialView } from '@/lib/hub-types';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * A Free person's collaboration trial (COLLAB_GATE): the days left while it runs; once it's over, why a shared
 * workspace takes no posts and which invites wait on an upgrade. Nothing before it starts, or on Pro or a Team seat.
 */
export function TrialBanner({ trial, shared }: { trial?: TrialView; shared: boolean }) {
  if (!trial) return null;
  const lines: string[] = [];
  if (trial.state === 'trial' && trial.endsAt) {
    const days = Math.max(1, Math.ceil((Date.parse(trial.endsAt) - Date.now()) / DAY_MS));
    lines.push(`${days} day${days === 1 ? '' : 's'} left in your free trial of working with others.`);
  } else if (trial.state === 'ended' && shared) {
    lines.push("Your trial of working with others has ended, so you can't post or run agents in this shared workspace. Its history is kept.");
  }
  for (const b of trial.blockedInvites) {
    if (b.as === 'invitee') {
      lines.push(
        b.mine
          ? `${b.invitedByName ?? 'Someone'} invited you to ${b.workspaceName}, but your trial has ended. Upgrade to join.`
          : `${b.invitedByName ?? 'Someone'} invited you to ${b.workspaceName}, but ${b.blockedName}'s trial has ended. You can join once they upgrade.`,
      );
    } else {
      lines.push(
        b.mine
          ? `${b.email ?? 'Your invitee'} can't join ${b.workspaceName} yet: your trial has ended. Upgrade so they can join.`
          : `${b.email ?? 'Your invitee'} can't join ${b.workspaceName} yet: ${b.blockedName}'s trial has ended, so they need to upgrade first.`,
      );
    }
  }
  if (!lines.length) return null;
  const urgent = trial.state === 'ended' || trial.blockedInvites.some((b) => b.mine);
  return (
    <div
      role="status"
      className={`pointer-events-auto fixed inset-x-0 top-2 z-40 mx-auto flex w-fit max-w-[min(42rem,calc(100%-1rem))] items-start gap-3 rounded-lg px-3 py-2 text-sm shadow ${urgent ? 'bg-[var(--bad-bg)] text-[var(--bad-fg)]' : 'bg-[var(--surface)] text-[var(--fg)] border border-[var(--border)]'}`}
    >
      <div className="flex flex-col gap-1">
        {lines.map((l) => (
          <p key={l}>{l}</p>
        ))}
      </div>
      <Link href="/billing" className="shrink-0 font-medium underline">
        Upgrade
      </Link>
    </div>
  );
}
