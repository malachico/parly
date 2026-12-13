import { describe, expect, it } from 'vitest';
import { Billing } from '../src/billing/billing.js';
import { testDb } from './helpers.js';

// Pricing PR 7 (COLLAB_GATE): link a workspace's Paddle subscription from its first webhook, ownership-checked.

const T1 = '2027-01-15T10:00:00.000Z';
const T2 = '2027-01-15T10:00:05.000Z';
const yearly = [{ price: { id: 'pri_yp', billing_cycle: { interval: 'year' } }, quantity: 3 }, { price: { id: 'pri_ya', billing_cycle: { interval: 'year' } }, quantity: 2 }];
const subCreated = (id: string, wsId: string, nonce: string | undefined, at = T1, subId = 'sub_1') => ({
  event_id: id, event_type: 'subscription.created', occurred_at: at,
  data: { id: subId, status: 'active', customer_id: 'ctm_1', billing_cycle: { interval: 'year', frequency: 1 }, items: yearly, custom_data: { wsId, checkoutNonce: nonce } },
});
const txnCompleted = (id: string, wsId: string, nonce: string | undefined, at = T2, subId = 'sub_1') => ({
  event_id: id, event_type: 'transaction.completed', occurred_at: at,
  data: { id: 'txn_1', status: 'completed', subscription_id: subId, customer_id: 'ctm_1', items: yearly, custom_data: { wsId, checkoutNonce: nonce } },
});

async function setup() {
  const db = testDb();
  const billing = new Billing(db, { apiKey: 'pdl_sdbx_key', webhookSecret: 'whsec', environment: 'sandbox', prices: { wsYearly: { person: 'pri_yp', agent: 'pri_ya' } }, fetchImpl: fetch } as any);
  const ws = `ws-${Math.random().toString(36).slice(2, 8)}`;
  await db.collection('billing').doc(ws).set({ kind: 'workspace', plan: 'free' });
  const { checkoutNonce } = await billing.store.startWsCheckout(ws);
  const doc = async (id = ws) => (await db.collection('billing').doc(id).get()).data() as Record<string, any> | undefined;
  return { db, billing, ws, nonce: checkoutNonce, doc };
}

const linked = { paddleSubscriptionId: 'sub_1', paddleCustomerId: 'ctm_1', plan: 'paid', status: 'active', interval: 'year', prepaid: { person: 3, agent: 2 } };

describe('workspace subscription linking', () => {
  it('links from subscription.created first, then the transaction is a known subscription', async () => {
    const s = await setup();
    expect(await s.billing.handle(subCreated('e1', s.ws, s.nonce))).toBe('done');
    expect(await s.doc()).toMatchObject({ ...linked, subscriptionEventAt: T1 });
    expect((await s.doc())!.checkoutNonce).toBeUndefined();
    await s.billing.handle(txnCompleted('e2', s.ws, s.nonce));
    expect(await s.doc()).toMatchObject(linked);
  });

  it('links from transaction.completed first; the older subscription.created after it changes nothing', async () => {
    const s = await setup();
    expect(await s.billing.handle(txnCompleted('e1', s.ws, s.nonce))).toBe('done');
    expect(await s.doc()).toMatchObject({ ...linked, subscriptionEventAt: T2 });
    expect(await s.billing.handle(subCreated('e2', s.ws, s.nonce, T1))).toBe('ignored');
    expect(await s.doc()).toMatchObject({ ...linked, subscriptionEventAt: T2 });
  });

  it('ignores a subscription event older than the newest applied one', async () => {
    const s = await setup();
    await s.billing.handle(subCreated('e1', s.ws, s.nonce));
    const pausedLater = { event_id: 'e2', event_type: 'subscription.paused', occurred_at: '2027-03-01T00:00:00.000Z', data: { id: 'sub_1', status: 'paused', items: yearly, billing_cycle: { interval: 'year' } } };
    const canceledEarlier = { event_id: 'e3', event_type: 'subscription.canceled', occurred_at: '2027-02-01T00:00:00.000Z', data: { id: 'sub_1', status: 'canceled', items: yearly } };
    await s.billing.handle(pausedLater);
    expect(await s.billing.handle(canceledEarlier)).toBe('ignored');
    expect(await s.doc()).toMatchObject({ plan: 'paid', status: 'active', goodStanding: true, prepaid: { person: 3, agent: 2 }, subscriptionEventAt: '2027-03-01T00:00:00.000Z' });
  });

  it('keeps prepaid seats while paused', async () => {
    const s = await setup();
    await s.billing.handle(subCreated('e1', s.ws, s.nonce));
    await s.billing.handle({ event_id: 'e2', event_type: 'subscription.paused', occurred_at: T2, data: { id: 'sub_1', status: 'paused', current_billing_period: null, items: yearly, billing_cycle: { interval: 'year' } } });
    expect(await s.doc()).toMatchObject({ prepaid: { person: 3, agent: 2 }, interval: 'year' });
  });

  it('rejects a wsId the checkout did not start (forged custom_data)', async () => {
    const s = await setup();
    expect(await s.billing.handle(subCreated('e1', s.ws, 'forged'))).toBe('ignored');
    expect(await s.billing.handle(subCreated('e2', s.ws, undefined))).toBe('ignored');
    expect((await s.doc())!.paddleSubscriptionId).toBeUndefined();
  });

  it('rejects a subscription already linked to another workspace', async () => {
    const s = await setup();
    await s.billing.handle(subCreated('e1', s.ws, s.nonce));
    const other = `ws-other-${Math.random().toString(36).slice(2, 8)}`;
    await s.db.collection('billing').doc(other).set({ kind: 'workspace', plan: 'free' });
    const { checkoutNonce } = await s.billing.store.startWsCheckout(other);
    await s.billing.handle(subCreated('e2', other, checkoutNonce, T2));
    expect((await s.doc(other))!.paddleSubscriptionId).toBeUndefined();
    expect(await s.doc()).toMatchObject({ paddleSubscriptionId: 'sub_1' });
  });

  it('rejects a second subscription on an already-linked workspace, and checkout for it', async () => {
    const s = await setup();
    await s.billing.handle(subCreated('e1', s.ws, s.nonce));
    await expect(s.billing.store.startWsCheckout(s.ws)).rejects.toThrow(/already has a subscription/);
    expect(await s.billing.handle(subCreated('e2', s.ws, s.nonce, T2, 'sub_2'))).toBe('ignored');
    expect(await s.doc()).toMatchObject({ paddleSubscriptionId: 'sub_1' });
  });

  it('re-subscribes after a lapse: checkout opens again and the new subscription replaces the old', async () => {
    const s = await setup();
    await s.billing.handle(subCreated('e1', s.ws, s.nonce));
    await s.db.collection('billing').doc(s.ws).set({ cancelAt: '2027-02-01T00:00:00.000Z' }, { merge: true });
    expect(await s.billing.store.lapseWorkspaces(new Date('2027-02-02T00:00:00.000Z'))).toHaveLength(1);
    expect(await s.doc()).toMatchObject({ plan: 'free', paddleSubscriptionId: 'sub_1' });
    const { checkoutNonce } = await s.billing.store.startWsCheckout(s.ws);
    expect(await s.billing.handle(subCreated('e2', s.ws, checkoutNonce, '2027-02-03T00:00:00.000Z', 'sub_2'))).toBe('done');
    const d = (await s.doc())!;
    expect(d).toMatchObject({ plan: 'paid', paddleSubscriptionId: 'sub_2', prepaid: { person: 3, agent: 2 } });
    expect(d.lapsedAt).toBeUndefined();
  });

  it('a real subscription replaces an admin comp: comp cleared, billing anchored at the link', async () => {
    const s = await setup();
    await s.billing.store.adminSetWsPlan(s.ws, { plan: 'comp', compUntil: '2026-09-01T00:00:00.000Z' }, new Date('2026-06-01T00:00:00Z'));
    const { checkoutNonce } = await s.billing.store.startWsCheckout(s.ws);
    expect(await s.billing.handle(subCreated('e1', s.ws, checkoutNonce))).toBe('done');
    const d = (await s.doc())!;
    expect(d).toMatchObject(linked);
    expect(d.comp).toBeUndefined();
    expect(d.compUntil).toBeUndefined();
    expect(d.anchorAt).not.toBe('2026-06-01');
    await expect(s.billing.store.adminSetWsPlan(s.ws, { plan: 'comp' })).rejects.toMatchObject({ code: 'conflict' });
  });

  it('clears graceUntil when a subscription links', async () => {
    const s = await setup();
    await s.db.collection('billing').doc(s.ws).set({ graceUntil: '2027-01-01T00:00:00.000Z' }, { merge: true });
    expect(await s.billing.handle(subCreated('e1', s.ws, s.nonce))).toBe('done');
    const d = (await s.doc())!;
    expect(d).toMatchObject({ plan: 'paid', paddleSubscriptionId: 'sub_1' });
    expect(d.graceUntil).toBeUndefined();
  });

  it('a second checkout start reuses the open nonce, so the first checkout still links', async () => {
    const s = await setup();
    expect((await s.billing.store.startWsCheckout(s.ws)).checkoutNonce).toBe(s.nonce);
    expect(await s.billing.handle(subCreated('e1', s.ws, s.nonce))).toBe('done');
    expect(await s.doc()).toMatchObject(linked);
  });

  it('changes nothing without a workspace billing doc (gate off)', async () => {
    const s = await setup();
    await expect(s.billing.store.startWsCheckout('ws-none')).rejects.toThrow(/Not a workspace/);
    expect(await s.billing.handle(subCreated('e1', 'ws-none', 'x'))).toBe('ignored');
    expect(await s.doc('ws-none')).toBeUndefined();
  });
});
