'use client';

import { useRouter } from 'next/navigation';
import { credits, meterColor, packPrice } from '@/lib/labels';
import { useEffect, useState } from 'react';
import { openBillingPortal } from '@/lib/actions';
import type { BillingView } from '@/lib/hub';
import { PendingButton } from '@/components/PendingButton';

type PaddleJs = {
  Environment: { set: (env: string) => void };
  Initialize: (opts: { token: string }) => void;
  Checkout: { open: (opts: Record<string, unknown>) => void };
};

declare global {
  interface Window {
    Paddle?: PaddleJs;
  }
}

const PLAN_NAMES = { free: 'Free', pro: 'Pro', team: 'Team' } as const;

/** Why a checkout button is still disabled: Paddle.js hasn't loaded yet. */
export const PADDLE_LOADING = 'Checkout is still loading';

/** Paddle.js, once per page, set up for this hub's environment. */
function usePaddle(paddle: BillingView['paddle']): PaddleJs | undefined {
  const [ready, setReady] = useState<PaddleJs>();
  useEffect(() => {
    if (!paddle) return;
    const init = () => {
      if (!window.Paddle) return;
      if (paddle.environment === 'sandbox') window.Paddle.Environment.set('sandbox');
      window.Paddle.Initialize({ token: paddle.clientToken });
      setReady(window.Paddle);
    };
    if (window.Paddle) return init();
    const script = document.createElement('script');
    script.src = 'https://cdn.paddle.com/paddle/v2/paddle.js';
    script.onload = init;
    document.head.appendChild(script);
  }, [paddle]);
  return ready;
}

/**
 * Your plan: what it gives you, and how to change it. Upgrading and top-ups open Paddle's checkout over the page
 * (Paddle is the merchant of record; no card reaches Parly); the hub hears of the payment from Paddle's webhook.
 */
export function BillingCard({
  billing: view,
  me,
  paid,
  had,
}: {
  billing: BillingView;
  me: { id: string; email?: string };
  /** Back from Paddle's checkout: `topup` (with `had`, the top-ups before it). */
  paid?: string;
  had?: string;
}) {
  // Absent when a company pays (its amounts are hidden there anyway) or from a hub before leftUsd.
  const billing = { ...view, monthlyUsd: view.monthlyUsd ?? 0, extraUsd: view.extraUsd ?? 0, leftUsd: view.leftUsd ?? 0 };
  const paddle = usePaddle(billing.paddle);
  // Paddle's webhook usually lands a moment after its checkout sends you back: until it does, the page refreshes.
  const landed = paid === 'topup' ? billing.extraUsd > Number(had ?? 0) : true;
  const slow = useRefreshUntil(landed);
  const prices = billing.paddle?.prices ?? {};
  const checkout = (priceId: string, kind: 'topup') =>
    paddle?.Checkout.open({
      items: [{ priceId, quantity: 1 }],
      customData: { ownerId: me.id },
      ...(me.email ? { customer: { email: me.email } } : {}),
      settings: { successUrl: `${window.location.origin}/billing?paid=${kind}&had=${billing.extraUsd}` },
    });
  const pct = Math.min(100, Math.round(billing.used * 100));
  // On Team the company pool pays: your own credits don't matter, so the pool card shows the balance.
  const pooled = Boolean(billing.company);
  const ends = billing.periodEnd ? new Date(billing.periodEnd).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : undefined;

  return (
    <section id="billing" className="card scroll-mt-6 space-y-4" aria-label="Plan and billing">
      {paid && (
        <p role="status" className={`rounded-lg px-3 py-2 text-sm font-medium ${landed ? 'bg-[var(--ok-bg)] text-[var(--ok-fg)]' : 'bg-[var(--subtle)]'}`}>
          {!landed
            ? slow
              ? 'Payment received. Your plan is taking longer than usual to update: reload this page in a minute.'
              : 'Payment received. Updating your plan…'
            : `Top-up added. You have ${credits(billing.leftUsd)} credits left.`}
        </p>
      )}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 flex-1">
          <p className="label">Your plan</p>
          <h2 className="text-xl font-semibold">{PLAN_NAMES[billing.plan]}</h2>
          <p className="muted text-[13px]">
            {pooled ? 'Your company pool pays for your agents' : `${credits(billing.monthlyUsd)} credits a month${billing.extraUsd > 0 ? ` + ${credits(billing.extraUsd)} from top-ups` : ''}`}
            {billing.workspaces?.max != null
              ? ` · ${billing.workspaces.count} of ${billing.workspaces.max} workspaces`
              : ''}
            {billing.cancelAtPeriodEnd && ends ? ` · ends ${ends}` : ends && billing.plan === 'pro' ? ` · renews ${ends}` : ''}
          </p>
        </div>
        {!pooled && (
          <div className="shrink-0 sm:text-right">
            <p className="label">Balance</p>
            <p className="text-xl font-semibold">{credits(billing.leftUsd)}</p>
            <p className="muted text-[13px]">credits left · {pct}% used</p>
          </div>
        )}
      </div>
      {!pooled && (
        <div role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Credits used this month" className="h-2 w-full overflow-hidden rounded-full bg-[var(--subtle)]">
          <div className={`h-full rounded-full ${meterColor(pct)}`} style={{ width: `${pct}%` }} />
        </div>
      )}

      {billing.plan !== 'free' && !billing.company && prices.topups && Object.keys(prices.topups).length > 0 && (
        <div className="space-y-2">
          <p className="text-sm font-medium">Top up credits</p>
          <p className="muted text-[13px]">Used after the month&apos;s credits; whatever&apos;s left carries over.</p>
          <div className="flex flex-wrap gap-2">
            {Object.entries(prices.topups)
              .sort(([a], [b]) => Number(a) - Number(b))
              .map(([usd, priceId]) => (
                <button key={priceId} type="button" disabled={!paddle} title={paddle ? undefined : PADDLE_LOADING} onClick={() => checkout(priceId, 'topup')} className="btn">
                  {credits(Number(usd))} credits · {packPrice(usd)}
                </button>
              ))}
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-3 text-[13px]">
        {billing.canManage ? (
          <form action={openBillingPortal}>
            <PendingButton className="btn-ghost min-h-8 px-2.5">Manage subscription and invoices</PendingButton>
          </form>
        ) : (
          <span className="muted">No payment details on file.</span>
        )}
      </div>

    </section>
  );
}

/** Team checkout for a company: Paddle bills the company (`billingAccountId`), not the buyer. */
export function useTeamCheckout(billing: BillingView, me: { id: string; email?: string }) {
  const paddle = usePaddle(billing.paddle);
  const [seatsInput, setSeatsInput] = useState('3');
  const seats = Math.max(3, Math.floor(Number(seatsInput)) || 3);
  const buy = (companyId: string, priceId: string, quantity = 1, kind = 'pool', had = 0) =>
    paddle?.Checkout.open({
      items: [{ priceId, quantity }],
      customData: { billingAccountId: companyId, ownerId: me.id },
      ...(me.email ? { customer: { email: me.email } } : {}),
      settings: { successUrl: `${window.location.origin}/billing?paid=${kind}&pool=${companyId}&had=${had}` },
    });
  const seatsField = (
    <label className="text-sm">
      Seats{' '}
      <input type="number" name="seats" autoComplete="off" min={3} value={seatsInput} onChange={(e) => setSeatsInput(e.target.value)} onBlur={() => setSeatsInput(String(seats))} className="input w-20" />
    </label>
  );
  return { paddle, seats, buy, seatsField };
}

/** Paddle's webhook usually lands a moment after its checkout sends you back: refresh the page until `landed`; true once it gives up after a minute. */
function useRefreshUntil(landed: boolean): boolean {
  const router = useRouter();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (landed) return;
    const tick = setInterval(() => document.hidden || router.refresh(), 2000);
    const giveUp = setTimeout(() => (clearInterval(tick), setSlow(true)), 60_000);
    return () => (clearInterval(tick), clearTimeout(giveUp));
  }, [landed, router]);
  return slow;
}
