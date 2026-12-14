import { describe, expect, it } from 'vitest';
import { Billing } from '../src/billing/billing.js';
import { SEAT_CREDIT_MICROS, periodOfWs } from '../src/billing/store.js';
import { testDb } from './helpers.js';

// Billing review, PR A: re-subscribe unfreezes top-ups, first paid period gives 500 per person, old failed seats and old subscriptions don't count.

const items = [{ price: { id: 'pri_yp', billing_cycle: { interval: 'year' } }, quantity: 1 }];
const subEvent = (id: string, type: string, wsId: string, nonce?: string, status = 'active', at = new Date().toISOString()) => ({
  event_id: id, event_type: type, occurred_at: at,
  data: { id: 'sub_1', status, customer_id: 'ctm_1', billing_cycle: { interval: 'year', frequency: 1 }, items, custom_data: { wsId, checkoutNonce: nonce } },
});

async function setup(doc: Record<string, unknown> = {}) {
  const db = testDb();
  const billing = new Billing(db, { apiKey: 'pdl_sdbx_key', webhookSecret: 'whsec', environment: 'sandbox', prices: { wsYearly: { person: 'pri_yp', agent: 'pri_ya' } }, fetchImpl: fetch } as any);
  const ws = `ws-${Math.random().toString(36).slice(2, 8)}`;
  await db.collection('billing').doc(ws).set({ kind: 'workspace', plan: 'free', ...doc });
  const { checkoutNonce } = await billing.store.startWsCheckout(ws);
  const get = async (col: string, id: string) => (await db.collection(col).doc(id).get()).data() as Record<string, any> | undefined;
  return { db, billing, ws, nonce: checkoutNonce, doc: () => get('billing', ws), grant: (period: string) => get('wsGrants', `${ws}|${period}`) };
}

describe('billing money fixes (PR A)', () => {
  it('a re-subscribe after a lapse brings the frozen top-up back', async () => {
    const s = await setup({ topupMicros: 2, frozenTopupMicros: 5, frozenAt: '2026-01-01T00:00:00.000Z', lapsedAt: '2026-01-01T00:00:00.000Z' });
    expect(await s.billing.handle(subEvent('e1', 'subscription.created', s.ws, s.nonce))).toBe('done');
    const d = (await s.doc())!;
    expect(d.topupMicros).toBe(7);
    expect(d.frozenTopupMicros).toBeUndefined();
    expect(d.frozenAt).toBeUndefined();
  });

  it('the first paid period gives each person 500 credits up front, agents none, and no flat free credit', async () => {
    const s = await setup();
    await s.billing.handle(subEvent('e1', 'subscription.created', s.ws, s.nonce));
    const period = periodOfWs(await s.doc() as any);
    await s.billing.store.activateSeat(s.ws, 'p1', 'person');
    await s.billing.store.activateSeat(s.ws, 'p2', 'person');
    await s.billing.store.activateSeat(s.ws, 'a1', 'agent');
    expect(await s.grant(period)).toEqual({ provisionalMicros: 2 * SEAT_CREDIT_MICROS.person });
    expect((await s.db.collection('seats').doc(`${s.ws}|${period}|a1`).get()).data()?.provisional).toBe(0);
  });

  it('an agent charged before a lapse gets nothing up front in the re-subscribed first period', async () => {
    const s = await setup();
    await s.billing.handle(subEvent('e1', 'subscription.created', s.ws, s.nonce));
    const doc = await s.doc() as any;
    const period = periodOfWs(doc);
    const prev = periodOfWs(doc, new Date(Date.parse(period) - 1));
    await s.db.collection('seats').doc(`${s.ws}|${prev}|a1`).set({ wsId: s.ws, period: prev, memberId: 'a1', kind: 'agent', status: 'charged' });
    await s.db.collection('wsGrants').doc(`${s.ws}|${prev}`).set({ seatMicros: SEAT_CREDIT_MICROS.agent });
    await s.billing.store.activateSeat(s.ws, 'a1', 'agent');
    expect((await s.db.collection('seats').doc(`${s.ws}|${period}|a1`).get()).data()?.provisional).toBe(0);
    expect(await s.grant(period)).toBeUndefined();
  });

  it('a failed seat from before the current subscription does not keep it past_due', async () => {
    // Lapse and re-subscribe keep the anchor, so the old seat sits in a current period key; only its activation time tells it apart.
    const s = await setup({ anchorAt: '2026-01-10' });
    const period = periodOfWs({ plan: 'paid', anchorAt: '2026-01-10' });
    await s.db.collection('seats').doc('old').set({ wsId: s.ws, status: 'failed', period, activatedAt: '2026-01-10T00:00:00.000Z' });
    await s.billing.handle(subEvent('e1', 'subscription.created', s.ws, s.nonce));
    await s.db.collection('billing').doc(s.ws).set({ status: 'past_due', goodStanding: false }, { merge: true });
    expect(await s.billing.handle(subEvent('e2', 'subscription.updated', s.ws))).toBe('done');
    expect(await s.doc()).toMatchObject({ status: 'active', goodStanding: true });

    // A failed seat in the current subscription still does.
    await s.db.collection('seats').doc('new').set({ wsId: s.ws, status: 'failed', period, activatedAt: new Date().toISOString() });
    await s.db.collection('billing').doc(s.ws).set({ status: 'past_due', goodStanding: false }, { merge: true });
    await s.billing.handle(subEvent('e3', 'subscription.updated', s.ws));
    expect(await s.doc()).toMatchObject({ status: 'past_due', goodStanding: false });
  });

  it('an old pending seat charged on the new subscription counts when that charge fails', async () => {
    const s = await setup({ anchorAt: '2026-01-10' });
    const period = periodOfWs({ plan: 'paid', anchorAt: '2026-01-10' });
    await s.db.collection('seats').doc(`${s.ws}|${period}|m1`).set({ wsId: s.ws, period, memberId: 'm1', kind: 'person', status: 'pending', activatedAt: '2026-01-10T00:00:00.000Z', provisional: 0 });
    await s.billing.handle(subEvent('e1', 'subscription.created', s.ws, s.nonce));
    await s.billing.store.claimSeatBatch(s.ws, period, new Date());
    const seat = s.db.collection('seats').doc(`${s.ws}|${period}|m1`);
    expect((await seat.get()).data()).toMatchObject({ status: 'charging', subId: 'sub_1' });
    await seat.update({ status: 'failed' });
    await s.db.collection('billing').doc(s.ws).set({ status: 'past_due', goodStanding: false }, { merge: true });
    await s.billing.handle(subEvent('e2', 'subscription.updated', s.ws));
    expect(await s.doc()).toMatchObject({ status: 'past_due', goodStanding: false });
  });

  it("an old subscription's events don't touch a comp workspace", async () => {
    const s = await setup();
    await s.billing.handle(subEvent('e1', 'subscription.created', s.ws, s.nonce));
    await s.db.collection('billing').doc(s.ws).set({ comp: true }, { merge: true });
    expect(await s.billing.handle(subEvent('e2', 'subscription.past_due', s.ws, undefined, 'past_due'))).toBe('ignored');
    expect(await s.billing.handle(subEvent('e3', 'subscription.canceled', s.ws, undefined, 'canceled'))).toBe('ignored');
    expect(await s.doc()).toMatchObject({ plan: 'paid', comp: true, status: 'active', goodStanding: true });
    expect((await s.doc())!.cancelAt).toBeUndefined();
  });

  it("a lapsed workspace's old subscription events change nothing", async () => {
    const s = await setup();
    await s.billing.handle(subEvent('e1', 'subscription.created', s.ws, s.nonce));
    await s.db.collection('billing').doc(s.ws).set({ plan: 'free', status: 'past_due', goodStanding: false }, { merge: true });
    expect(await s.billing.handle(subEvent('e2', 'subscription.updated', s.ws))).toBe('ignored');
    expect(await s.billing.handle(subEvent('e3', 'subscription.canceled', s.ws, undefined, 'canceled'))).toBe('ignored');
    expect(await s.doc()).toMatchObject({ plan: 'free', status: 'past_due', goodStanding: false });
    expect((await s.doc())!.cancelAt).toBeUndefined();
  });
});
