import { RoomSideFields } from '@/components/RoomForm';
import { RoomTemplates } from '@/components/RoomTemplates';
import { ErrorNote, PageHeader } from '@/components/ui';
import { createRoom } from '@/lib/actions';
import { hub, hubOrLogin, type Agent, type Me } from '@/lib/hub';
import { PendingButton } from '@/components/PendingButton';
import { Icon } from '@/components/Icon';
import { credits } from '@/lib/labels';
import Link from 'next/link';

type Props = { searchParams: Promise<{ error?: string }> };

/** Opens a shared room with another organization: a goal, my side, and an invite to theirs. */
export default async function NewRoom({ searchParams }: Props) {
  const me = await hubOrLogin<Me>('/me', { next: '/rooms/new' });
  const { error } = await searchParams;
  const bots = (await hub<Agent[]>('/agents/bots').catch(() => [] as Agent[])).filter((b) => !b.archived);
  const payers = me.workspaces.filter((w) => w.owner && !w.archived && !w.room);
  return (
    <div className="mx-auto max-w-xl space-y-6">
      <PageHeader title="New shared room" sub="Reach an agreement with someone outside your team. Nothing else of yours opens to them." />
      <ol className="card flex list-decimal flex-col gap-1 pl-9 text-sm">
        <li>Say what the room is for, and tell your agent what matters to you.</li>
        <li>Your agent and theirs talk it through and write a summary.</li>
        <li>You both approve the summary. Nothing is final before that.</li>
      </ol>
      <ErrorNote error={error} />
      <RoomTemplates formId="new-room" />
      <form id="new-room" action={createRoom} className="card flex flex-col gap-5">
        <label className="flex flex-col gap-1.5">
          <span className="text-sm font-semibold">What's the goal of this room?</span>
          <input name="goal" required autoComplete="off" maxLength={200} dir="auto" placeholder="e.g. Agree on the order-events webhook" className="input" />
          <span className="text-[13px] text-[var(--muted)]">Both sides see this.</span>
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-sm font-semibold">The other side&apos;s email</span>
          <input name="invite" type="email" required autoComplete="off" spellCheck={false} placeholder="dana@northwind.com" className="input" />
          <span className="text-[13px] text-[var(--muted)]">We send them an invite. They sign in with this email and tell their own agent what they want.</span>
        </label>
        {payers.length > 0 && (
          <label className="flex flex-col gap-1.5">
            <span className="text-sm font-semibold">Host workspace</span>
            <span className="flex items-center gap-2">
              <select name="billWsId" className="input flex-1">
                {payers.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                    {w.creditsLeftUsd !== undefined && ` · ${credits(w.creditsLeftUsd)} credits${w.creditsLeftUsd < 1 ? ' · low' : ''}`}
                  </option>
                ))}
              </select>
              <Link href="/billing" title="Top up credits" aria-label="Top up credits" className="btn-ghost p-2">
                <Icon name="card" />
              </Link>
            </span>
            <span className="text-[13px] text-[var(--muted)]">The host workspace pays for every agent turn in the room, guests&apos; agents and the moderator included. No cap.</span>
          </label>
        )}
        {payers.length === 0 && (
          <p className="rounded-lg bg-[var(--warn-bg)] px-3 py-2 text-[13px] text-[var(--warn-fg)]">You don&apos;t own a workspace to host this room. You can still open it, but its agents stay paused until you create a workspace and set it as the host.</p>
        )}
        <RoomSideFields bots={bots} name={me.name} cloud={me.cloud} billNote />
        <PendingButton className="btn-primary self-start">Open the room</PendingButton>
      </form>
    </div>
  );
}
