import type { Workspace, WorkspaceBillingView } from './hub-types';
import { credits } from './labels';
import { SEAT_PLAN } from './plans';

/** Where a workspace's billing lives: its section on /billing, anchored by the workspace id. */
export function workspaceBillingHref(ws: string): string {
  return `/billing#${encodeURIComponent(ws)}`;
}

/** Credits a seat workspace has left this period: its monthly credit not yet used, plus top-ups (dollars). */
export function creditsLeftUsd(view: Pick<WorkspaceBillingView, 'capMicros' | 'usedMicros' | 'topupMicros'>): number {
  return Math.max(0, view.capMicros - view.usedMicros) / 1e6 + view.topupMicros / 1e6;
}

/** The hub refuses every charge of a paid workspace out of good standing (store.ts wsBlocked), whatever its credits. */
function paymentFailed(view: Pick<WorkspaceBillingView, 'plan' | 'goodStanding'>): boolean {
  return view.plan === 'paid' && !view.goodStanding;
}

/** The canvas banner's view of a workspace: `used` 0..1 of this period's credits; 1 once nothing can run. */
export function canvasBilling(view: WorkspaceBillingView): { leftUsd: number; used: number; blockedBy?: 'budget' } {
  const leftUsd = creditsLeftUsd(view);
  if (paymentFailed(view)) return { leftUsd, used: 1 };
  if (leftUsd <= 0) {
    if (view.paygCapMicros > view.paygMicros) return { leftUsd, used: 0 };
    return { leftUsd, used: 1, ...(view.paygCapMicros > 0 ? { blockedBy: 'budget' as const } : {}) };
  }
  const total = view.capMicros + view.topupMicros;
  return { leftUsd, used: total ? 1 - (leftUsd * 1e6) / total : 0 };
}

export type BillingLine = { text: string; tone: 'ok' | 'warn' | 'bad' };

/**
 * The single billing line shown in workspace settings: the first problem, or else a short summary.
 * Problems in the order an owner must act on them: read-only, payment failed, credits gone, read-only soon, cancelling.
 */
export function billingLine(
  view: WorkspaceBillingView | undefined,
  ws: Pick<Workspace, 'participants' | 'readOnly' | 'graceUntil'>,
): BillingLine {
  const members = ws.participants?.count;
  if (ws.readOnly) return { tone: 'bad', text: `Read-only: more than ${SEAT_PLAN.freeMembers} members on the free plan` };
  if (view && (view.status === 'past_due' || paymentFailed(view))) return { tone: 'bad', text: 'Payment failed: update your card to keep the plan' };
  const left = view ? creditsLeftUsd(view) : undefined;
  const paygRoom = view ? view.paygCapMicros > view.paygMicros : false;
  if (left !== undefined && left <= 0 && !paygRoom) return { tone: 'bad', text: 'Credits ran out: cloud agents are paused' };
  if (ws.graceUntil) return { tone: 'warn', text: `Over ${SEAT_PLAN.freeMembers} free members: read-only from ${new Date(ws.graceUntil).toLocaleDateString()}` };
  const paid = view ? view.plan === 'paid' : ws.participants?.plan === 'paid';
  const parts = [
    paid ? (view?.comp ? 'Paid plan (comped)' : 'Paid plan') : 'Free plan',
    members === undefined ? undefined : paid ? `${members} ${members === 1 ? 'member' : 'members'}` : `${members} of ${SEAT_PLAN.freeMembers} members`,
    left === undefined ? undefined : left <= 0 ? 'credits used up, pay-as-you-go on' : `${credits(left)} credits left`,
  ];
  if (view?.status === 'cancelling' && view.cancelAt)
    return { tone: 'warn', text: `${parts.filter(Boolean).join(' · ')} · ends ${new Date(Number(view.cancelAt) || view.cancelAt).toLocaleDateString()}` };
  return { tone: 'ok', text: parts.filter(Boolean).join(' · ') };
}

/** Totals across the workspaces I own, for the top of /billing. */
export function billingTotals(rows: { ws: Pick<Workspace, 'participants' | 'readOnly' | 'graceUntil'>; view?: WorkspaceBillingView }[]) {
  let members = 0;
  let paid = 0;
  let leftUsd = 0;
  let problems = 0;
  for (const { ws, view } of rows) {
    members += ws.participants?.count ?? 0;
    if (view?.plan === 'paid') paid++;
    if (view) leftUsd += creditsLeftUsd(view);
    if (billingLine(view, ws).tone === 'bad') problems++;
  }
  return { workspaces: rows.length, members, paid, leftUsd, problems };
}
