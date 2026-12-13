'use client';

import { PADDLE_LOADING, useTeamCheckout } from '@/components/BillingCard';
import { PendingButton } from '@/components/PendingButton';
import { cancelWorkspacePlan, openPoolPortal, reviewPendingAgent, setWorkspacePaygCap } from '@/lib/actions';
import type { BillingView, Workspace, WorkspaceBillingView } from '@/lib/hub';
import { WORKSPACE_BILLING_ANCHOR } from '@/lib/creditsOut';
import { credits, packPrice } from '@/lib/labels';
import { SEAT_PLAN } from '@/lib/plans';

const PLAN_NAMES = { free: 'Free', paid: 'Paid' } as const;

/**
 * Seat billing for one workspace (shown only behind the `seats` gate, to owners): plan, members, credits left,
 * top-ups, the pay-as-you-go cap, cancel and the Paddle portal.
 * Shows member counts, not this period's active seats; swap in the hub's per-period seat split when it exists.
 */
export function WorkspaceBillingCard({
  workspace,
  company,
  billing,
  me,
  people,
  agents,
  cancelAt,
}: {
  workspace: Workspace;
  company?: WorkspaceBillingView;
  billing?: BillingView;
  me: { id: string; email?: string };
  people: number;
  agents: number;
  /** Flash: when the plan just cancelled ends (fallback until the view shows `cancelAt`). */
  cancelAt?: string;
}) {
  const id = workspace.id;
  const { paddle, buy } = useTeamCheckout(billing ?? ({} as BillingView), me);
  const topups = billing?.paddle?.prices.topups ?? {};
  const paid = company?.plan === 'paid';
  const endsAt = company?.cancelAt ?? cancelAt;
  const ends = endsAt ? new Date(Number(endsAt) || endsAt) : undefined;
  const topupUsd = (company?.topupMicros ?? 0) / 1e6;
  const leftUsd = company ? Math.max(0, company.capMicros - company.usedMicros) / 1e6 + topupUsd : 0;
  return (
    <section id={WORKSPACE_BILLING_ANCHOR} className="flex flex-col gap-3 scroll-mt-4" aria-label="Workspace billing">
      <h2 className="label">Billing</h2>
      <div className="card space-y-3">
        {ends && <p role="status" className="rounded-lg bg-[var(--subtle)] px-3 py-2 text-sm">Cancelled: the plan stays on until {ends.toLocaleDateString()}.</p>}
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <div>
            <p className="label">Plan · {PLAN_NAMES[company?.plan ?? 'free']}</p>
            <p className="text-sm">
              {people} {people === 1 ? 'person' : 'people'} · {agents} {agents === 1 ? 'local agent' : 'local agents'} (members)
            </p>
            <p className="muted text-[13px]">
              ${SEAT_PLAN.monthly.person} a person and ${SEAT_PLAN.monthly.agent} a local agent a month, billed at the end of the month for active seats. Cloud agents take no seat; they use credits. Free up to {SEAT_PLAN.freeMembers} members.
            </p>
          </div>
          {company && (
            <div className="sm:text-right">
              <p className="label">Credits left</p>
              <p className="text-xl font-semibold">{credits(leftUsd)}</p>
              {topupUsd > 0 && <p className="muted text-[13px]">{credits(topupUsd)} from top-ups</p>}
            </div>
          )}
        </div>
        {Object.keys(topups).length > 0 && (
          <div className="flex flex-wrap gap-2">
            {Object.entries(topups)
              .sort(([a], [b]) => Number(a) - Number(b))
              .map(([usd, priceId]) => (
                <button key={priceId} type="button" disabled={!paddle} title={paddle ? undefined : PADDLE_LOADING} onClick={() => buy(id, priceId, 1, 'pool', topupUsd)} className="btn">
                  Add {credits(Number(usd))} credits · {packPrice(usd)}
                </button>
              ))}
          </div>
        )}
        <form action={setWorkspacePaygCap.bind(null, id)} className="flex flex-wrap items-center gap-2">
          <label className="text-sm">
            Auto top-up cap ($ a month, 0 for none){' '}
            <input name="dollars" type="number" min={0} step={1} required autoComplete="off" className="input w-24" />
          </label>
          <PendingButton className="btn">Save cap</PendingButton>
        </form>
        <div className="flex flex-wrap gap-2">
          {paid && (
            <form action={openPoolPortal}>
              <input type="hidden" name="companyId" value={id} />
              <PendingButton className="btn">Manage payment</PendingButton>
            </form>
          )}
          {paid && !ends && (
            <form action={cancelWorkspacePlan.bind(null, id)}>
              <PendingButton className="btn-ghost" confirm="Cancel at the end of the period?">Cancel plan</PendingButton>
            </form>
          )}
        </div>
      </div>
    </section>
  );
}

/** Owner: agents waiting for a paid seat, each approved or denied. */
export function PendingAgents({ workspace, names }: { workspace: Workspace; names: Record<string, string> }) {
  const pending = Object.entries(workspace.pendingAgents ?? {});
  if (pending.length === 0) return null;
  return (
    <section className="flex flex-col gap-3" aria-label="Agents waiting for approval">
      <h2 className="label">Waiting for approval · {pending.length}</h2>
      <ul className="list">
        {pending.map(([agent, { requestedBy }]) => (
          <li key={agent} className="flex flex-wrap items-center gap-2 p-3">
            <span className="min-w-0 flex-1 text-sm">
              <span className="font-medium">{names[agent] ?? agent}</span>
              <span className="muted"> · added by {names[requestedBy] ?? requestedBy}</span>
            </span>
            <form action={reviewPendingAgent.bind(null, workspace.id, agent, true)}>
              <PendingButton className="btn-primary">Approve</PendingButton>
            </form>
            <form action={reviewPendingAgent.bind(null, workspace.id, agent, false)}>
              <PendingButton className="btn">Deny</PendingButton>
            </form>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Seat billing: a free or lapsed workspace over its member cap reads but takes no new posts. Dormant until the hub sends `readOnly`. */
export function ReadOnlyBanner({ workspace }: { workspace: Workspace }) {
  if (!workspace.readOnly) return null;
  return (
    <p role="status" className="rounded-lg bg-[var(--warn-bg)] px-3 py-2 text-sm text-[var(--warn-fg)]">
      This workspace is read-only: it has more than {SEAT_PLAN.freeMembers} members without a paid plan. {workspace.owner ? 'Upgrade or remove members to post again.' : 'Ask an owner to upgrade.'}
    </p>
  );
}
