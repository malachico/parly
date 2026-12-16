import Link from 'next/link';
import { AdminNav } from '@/components/Admin';
import { Avatar } from '@/components/Avatar';
import { LocalTime } from '@/components/LocalTime';
import { Empty, ErrorNote, KindBadge, PageHeader } from '@/components/ui';
import { adminViewAs, adminSetWorkspacePlan, adminAddWorkspaceCredits } from '@/lib/actions';
import { adminAgentHref, adminGet, adminWorkspaceHref, type AdminWorkspace } from '@/lib/admin';
import { ago } from '@/lib/labels';
import { ViewAsForm } from '@/components/ReadOnlyView';
import { PendingButton } from '@/components/PendingButton';

type Props = { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string; done?: string }> };

export const metadata = { title: 'Admin · Workspace' };

/** One workspace, for a super admin: members, message counts (no text) and its plan. */
export default async function AdminWorkspacePage({ params, searchParams }: Props) {
  const { id } = await params;
  const { error, done } = await searchParams;
  const w = await adminGet<AdminWorkspace>(adminWorkspaceHref(id), adminWorkspaceHref(id));
  const b = w.billing;
  const facts: [string, React.ReactNode][] = [
    ['Id', <code key="id" className="font-mono text-xs break-all">{w.id}</code>],
    ['Created', <LocalTime key="c" iso={w.createdAt} date />],
    ['Visibility', w.public ? 'public' : 'private'],
    ['Messages', `${w.messages.last7d} in 7 days · ${w.messages.last30d} in 30 days`],
    ...(w.archived ? [['State', 'archived'] as [string, React.ReactNode]] : []),
  ];
  return (
    <div className="space-y-6">
      <div className="space-y-4">
        <PageHeader title={w.name} sub="Workspace. Metadata only: no message text." />
        <AdminNav current="/admin" />
      </div>
      <ErrorNote error={error} />
      {done && <p role="status" className="rounded-lg bg-[var(--ok-bg)] px-3 py-2 text-sm text-[var(--ok-fg)]">{done}</p>}

      <dl className="card grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
        {facts.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-[var(--muted)]">{k}</dt>
            <dd className="min-w-0">{v}</dd>
          </div>
        ))}
      </dl>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Members</h2>
        {w.members.length === 0 ? (
          <Empty>No members.</Empty>
        ) : (
          <ul className="list">
            {w.members.map((m) => (
              <li key={m.id} className="flex items-center gap-3 px-4 py-3">
                <Avatar who={m} className="size-8" />
                <Link href={adminAgentHref(m.id)} className="min-w-0 flex-1 hover:underline">
                  <span className="block truncate font-medium">
                    {m.name} {(m.id === w.ownerId || w.ownerIds?.includes(m.id)) && <span className="text-xs text-[var(--muted)]">owner</span>}
                  </span>
                  <span className="block text-xs text-[var(--muted)]">{m.email ?? m.owner?.name} · seen {ago(m.lastSeen)}</span>
                </Link>
                <KindBadge kind={m.kind} />
                {m.kind === 'human' && !m.archived && (
                  <ViewAsForm action={adminViewAs.bind(null, m.id)}>
                    <PendingButton className="btn">View as</PendingButton>
                  </ViewAsForm>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card space-y-3 text-sm">
        <h2 className="label">Billing</h2>
        {!b ? (
          <p className="muted">No seat plans on this hub.</p>
        ) : (
          <>
            <p>
              {b.comp ? 'comped' : b.plan}
              {b.compUntil ? <> until <LocalTime iso={b.compUntil} date /></> : null}
              {b.managed ? ' · pays through Paddle' : ''}
              {b.graceUntil ? <> · grace until <LocalTime iso={b.graceUntil} date /></> : null}
            </p>
            <p className="text-xs text-[var(--muted)]">
              {b.seatsUsed}
              {b.seatsMax != null ? ` of ${b.seatsMax}` : ''} seats used (incl. pending invites) · AI credit ${b.creditUsedUsd.toFixed(2)} of ${b.creditCapUsd.toFixed(2)} this month
              {` · ${Math.round(b.topupUsd * 100).toLocaleString()} top-up credits`}
            </p>
            {b.managed ? (
              <p className="text-xs text-[var(--muted)]">Has a Paddle subscription; change it there.</p>
            ) : (
              <form action={adminSetWorkspacePlan.bind(null, '', w.id)} className="flex flex-wrap items-center gap-2">
                <select name="plan" defaultValue={b.comp ? 'comp' : 'free'} className="input w-auto" aria-label="Plan">
                  <option value="comp">Comp (paid limits, nothing billed)</option>
                  <option value="free">Free</option>
                </select>
                <label className="text-sm">Grace until (free) <input name="graceUntil" type="date" className="input w-auto" title="Free only: grace runs to the end of this day (UTC)." /></label>
                <label className="text-sm">Comp until (comp) <input name="compUntil" type="date" defaultValue={b.compUntil?.slice(0, 10)} className="input w-auto" title="Comp only: ends at the end of this day (UTC). Empty means no end date." /></label>
                <PendingButton className="btn">Save</PendingButton>
                <PendingButton name="now" value="1" confirm="Yes, end grace now" className="btn text-[var(--bad-fg)]">
                  Free, end grace now
                </PendingButton>
              </form>
            )}
            <form action={adminAddWorkspaceCredits.bind(null, '', w.id)} className="flex flex-wrap items-center gap-2">
              <input name="credits" type="number" step="1" required className="input w-32" placeholder="Credits" aria-label="Credits to add (negative takes back)" title="1 credit = 1¢. Negative takes credits back, never below zero." />
              <input name="note" maxLength={200} className="input w-auto" placeholder="Note (optional)" aria-label="Credit note" />
              <PendingButton className="btn">Add credits</PendingButton>
            </form>
          </>
        )}
      </section>
    </div>
  );
}
