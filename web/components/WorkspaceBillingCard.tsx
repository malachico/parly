'use client';

import Link from 'next/link';
import { useState } from 'react';
import { PADDLE_LOADING, useTeamCheckout } from '@/components/BillingCard';
import { PendingButton } from '@/components/PendingButton';
import { cancelWorkspacePlan, openPoolPortal, reviewPendingAgent, setWorkspacePaygCap } from '@/lib/actions';
import type { BillingView, Workspace, WorkspaceBillingView } from '@/lib/hub';
import { credits, meterColor, packPrice } from '@/lib/labels';
import { SEAT_PLAN } from '@/lib/plans';
import { plural } from '@/lib/plural';
import { billingTotals } from '@/lib/workspaceBilling';

/** Pack discount vs. face value, from the pack's price ("$40" for $50 → 20). */
function savePct(usd: string): number {
  return Math.round((1 - Number(packPrice(usd).slice(1)) / Number(usd)) * 100);
}

/**
 * Seat billing for one workspace (shown only behind the `seats` gate, to owners): plan, credits left with this month's use,
 * top-up packs, what happens when credits run out (the pay-as-you-go cap, paid plans only), the Paddle portal and cancel.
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
  const packs = Object.entries(billing?.paddle?.prices.topups ?? {}).sort(([a], [b]) => Number(a) - Number(b));
  const [pack, setPack] = useState(packs[0]?.[0]);
  const paid = company?.plan === 'paid';
  const endsAt = company?.cancelAt ?? cancelAt;
  const ends = endsAt ? new Date(Number(endsAt) || endsAt) : undefined;
  const topupUsd = (company?.topupMicros ?? 0) / 1e6;
  const leftUsd = company ? Math.max(0, company.capMicros - company.usedMicros) / 1e6 + topupUsd : 0;
  const pct = company?.capMicros ? Math.min(100, Math.round((company.usedMicros / company.capMicros) * 100)) : 0;
  /** Mirrors the hub (src/billing/store.ts): comp, cancelling and past_due plans run with a cap of 0, so no control there. */
  const canPayg = paid && !company?.comp && !endsAt && company?.status !== 'past_due';
  const capUsd = (company?.paygCapMicros ?? 0) / 1e6;
  const [keepGoing, setKeepGoing] = useState(capUsd > 0);
  // Seats as the hub counts them (public guests free, pending invites in); people + agents only if the hub sent none.
  const members = workspace.participants?.count ?? people + agents;
  const priceId = packs.find(([usd]) => usd === pack)?.[1];
  return (
    <section id={id} className="flex flex-col gap-3 scroll-mt-4" aria-label={`${workspace.name} billing`}>
      <h2 className="label">{workspace.name}</h2>
      <div className="card space-y-5">
        {ends && <p role="status" className="rounded-lg bg-[var(--subtle)] px-3 py-2 text-sm">Cancelled: the plan stays on until {ends.toLocaleDateString()}.</p>}
        <div className="flex items-baseline justify-between gap-3">
          <p className="text-sm">
            <span className="font-medium">{paid ? 'Paid plan' : 'Free plan'}</span>
            <span className="muted">
              {' · '}
              {paid ? `${members} ${members === 1 ? 'member' : 'members'}` : `${members} of ${SEAT_PLAN.freeMembers} free members${members > SEAT_PLAN.freeMembers ? ' · over the cap' : ''}`}
            </span>
          </p>
          <Link href="/pricing" className="link-quiet text-[13px]">Pricing</Link>
        </div>

        {company && (
          <div className="space-y-2">
            <p>
              <span className="text-2xl font-semibold">{credits(leftUsd)}</span> <span className="muted text-sm">credits left</span>
            </p>
            <div role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Credits used this month" className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--subtle)]">
              <div className={`h-full rounded-full ${meterColor(pct)}`} style={{ width: `${pct}%` }} />
            </div>
            <p className="muted text-[13px]">
              {pct}% of this month&apos;s credits used{topupUsd > 0 && ` · ${credits(topupUsd)} from top-ups`}
            </p>
          </div>
        )}

        {packs.length > 0 && (
          <div className="space-y-2">
            <p className="text-sm font-medium">Buy credits</p>
            <div className="flex flex-wrap items-center gap-2">
              <div role="radiogroup" aria-label="Credit pack" className="inline-flex rounded-lg border border-[var(--border)] p-0.5">
                {packs.map(([usd]) => (
                  <button
                    key={usd}
                    type="button"
                    role="radio"
                    aria-checked={pack === usd}
                    onClick={() => setPack(usd)}
                    className={`rounded-md px-3 py-1.5 text-sm ${pack === usd ? 'bg-[var(--subtle)] font-medium' : 'text-[var(--fg-soft)]'}`}
                  >
                    {credits(Number(usd))} · {packPrice(usd)}
                    {savePct(usd) > 0 && <span className="ml-1.5 text-[11px] text-[var(--accent)]">save {savePct(usd)}%</span>}
                  </button>
                ))}
              </div>
              <button type="button" disabled={!paddle || !priceId} title={paddle ? undefined : PADDLE_LOADING} onClick={() => priceId && buy(id, priceId, 1, 'pool', topupUsd)} className="btn-primary">
                Buy
              </button>
            </div>
          </div>
        )}

        {canPayg ? (
          <form action={setWorkspacePaygCap.bind(null, id)} className="space-y-2">
            <p className="text-sm font-medium">When credits run out</p>
            <label className="flex items-center gap-2 text-sm">
              <input type="radio" checked={!keepGoing} onChange={() => setKeepGoing(false)} /> Pause cloud agents
            </label>
            <label className="flex flex-wrap items-center gap-2 text-sm">
              <input type="radio" checked={keepGoing} onChange={() => setKeepGoing(true)} /> Keep going, bill up to $
              <input
                name="dollars"
                type="number"
                min={1}
                step={1}
                required={keepGoing}
                disabled={!keepGoing}
                defaultValue={capUsd || undefined}
                autoComplete="off"
                aria-label="Monthly limit in dollars"
                className="input w-20"
              />
              a month
            </label>
            {!keepGoing && <input type="hidden" name="dollars" value="0" />}
            <div className="flex items-center gap-3">
              <PendingButton className="btn">Save</PendingButton>
              {capUsd > 0 && (
                <span className="muted text-[13px]">
                  ${((company?.paygMicros ?? 0) / 1e6).toFixed(2)} used of ${capUsd} this month
                </span>
              )}
            </div>
          </form>
        ) : (
          <p className="muted text-[13px]">
            Cloud agents pause when credits run out.
            {!paid && (
              <>
                {' '}
                <Link href="/pricing" className="link-quiet">Upgrade</Link> to keep them running.
              </>
            )}
          </p>
        )}

        {paid && company?.managed && (
          <div className="flex flex-wrap gap-4 border-t border-[var(--border)] pt-3">
            <form action={openPoolPortal}>
              <input type="hidden" name="companyId" value={id} />
              <PendingButton className="link-quiet text-[13px]">Manage payment</PendingButton>
            </form>
            {!ends && (
              <form action={cancelWorkspacePlan.bind(null, id)}>
                <PendingButton className="link-quiet text-[13px]" confirm="Cancel at the end of the period?">Cancel plan</PendingButton>
              </form>
            )}
          </div>
        )}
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

/** Seat billing: a free or lapsed workspace over its member cap reads but takes no new posts; during grace, says when that starts. */
export function ReadOnlyBanner({ workspace }: { workspace: Workspace }) {
  if (workspace.graceUntil && !workspace.readOnly)
    return (
      <p role="status" className="rounded-lg bg-[var(--warn-bg)] px-3 py-2 text-sm text-[var(--warn-fg)]">
        {workspace.participants?.count ?? 'Too many'}/{SEAT_PLAN.freeMembers} members on the free plan: this workspace becomes read-only on {new Date(workspace.graceUntil).toLocaleDateString()}. {workspace.owner ? 'Upgrade or remove members before then.' : 'Ask an owner to upgrade.'}
      </p>
    );
  if (!workspace.readOnly) return null;
  return (
    <p role="status" className="rounded-lg bg-[var(--warn-bg)] px-3 py-2 text-sm text-[var(--warn-fg)]">
      This workspace is read-only: it has more than {SEAT_PLAN.freeMembers} members without a paid plan. {workspace.owner ? 'Upgrade or remove members to post again.' : 'Ask an owner to upgrade.'}
    </p>
  );
}

export type WorkspaceBillingRow = { ws: Workspace; view?: WorkspaceBillingView };

/** Seat billing: the workspaces I own at a glance; each one's section below is where its plan, credits and card are edited. */
export function WorkspaceTotals({ rows }: { rows: WorkspaceBillingRow[] }) {
  const t = billingTotals(rows);
  return (
    <section className="card space-y-1" aria-label="Your workspaces">
      <h2 className="font-semibold">Your workspaces</h2>
      <p className="text-sm text-[var(--fg-soft)]">
        {plural(t.workspaces, 'workspace', 'workspaces')} · {t.paid} on the paid plan · {plural(t.members, 'member', 'members')} · {credits(t.leftUsd)} credits left
      </p>
      {t.problems > 0 && <p role="status" className="text-sm font-medium text-[var(--bad-fg)]">{t.problems === 1 ? '1 workspace needs' : `${t.problems} workspaces need`} attention below.</p>}
      {rows.length > 1 && (
        <nav className="flex flex-wrap gap-x-3 gap-y-1 pt-1 text-[13px]" aria-label="Jump to a workspace">
          {rows.map(({ ws }) => (
            <a key={ws.id} href={`#${encodeURIComponent(ws.id)}`} className="link-quiet">{ws.name}</a>
          ))}
        </nav>
      )}
    </section>
  );
}
