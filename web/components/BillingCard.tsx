'use client';

import { useEffect, useState } from 'react';
import type { PaddleConfig } from '@/lib/hub';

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

/** Why a checkout button is still disabled: Paddle.js hasn't loaded yet. */
export const PADDLE_LOADING = 'Checkout is still loading';

/** Paddle.js, once per page, set up for this hub's environment. */
function usePaddle(paddle: PaddleConfig | undefined): PaddleJs | undefined {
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

/** Team checkout for a company: Paddle bills the company (`billingAccountId`), not the buyer. */
export function useTeamCheckout(config: PaddleConfig | undefined, me: { id: string; email?: string }) {
  const paddle = usePaddle(config);
  const [seatsInput, setSeatsInput] = useState('3');
  const seats = Math.max(3, Math.floor(Number(seatsInput)) || 3);
  const buy = (companyId: string, priceId: string, quantity = 1, kind = 'pool', had = 0) =>
    paddle?.Checkout.open({
      items: [{ priceId, quantity }],
      customData: { billingAccountId: companyId, ownerId: me.id },
      ...(me.email ? { customer: { email: me.email } } : {}),
      settings: { successUrl: `${window.location.origin}/billing?paid=${kind}&pool=${companyId}&had=${had}#${encodeURIComponent(companyId)}` },
    });
  const seatsField = (
    <label className="text-sm">
      Seats{' '}
      <input type="number" name="seats" autoComplete="off" min={3} value={seatsInput} onChange={(e) => setSeatsInput(e.target.value)} onBlur={() => setSeatsInput(String(seats))} className="input w-20" />
    </label>
  );
  return { paddle, seats, buy, seatsField };
}
