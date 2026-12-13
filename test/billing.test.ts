import { createHmac } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { verifyPaddleSignature, limitsOf } from '../src/billing/billing.js';
import { testConfig, testDb, testPerson } from './helpers.js';

const SECRET = 'pdl_ntfset_test';
const PADDLE = { apiKey: 'pdl_sdbx_key', webhookSecret: SECRET, clientToken: 'test_tok', environment: 'sandbox' as const, prices: { pro: 'pri_pro', topups: { '10': 'pri_t10', '25': 'pri_t25' } } };
const CLOUD = { model: 'gemini-4-argon', project: 'proj', location: 'global', prices: { input: 2, output: 12 } };

const sign = (body: string, ts = Math.floor(Date.now() / 1000)) => `ts=${ts};h1=${createHmac('sha256', SECRET).update(`${ts}:${body}`).digest('hex')}`;

describe('Paddle signatures', () => {
  it('accepts a fresh, correct one and nothing else', () => {
    const body = '{"a":1}';
    expect(verifyPaddleSignature(Buffer.from(body), sign(body), SECRET)).toBe(true);
    expect(verifyPaddleSignature(Buffer.from('{"a":2}'), sign(body), SECRET)).toBe(false);
    expect(verifyPaddleSignature(Buffer.from(body), sign(body, Math.floor(Date.now() / 1000) - 600), SECRET)).toBe(false);
    expect(verifyPaddleSignature(Buffer.from(body), undefined, SECRET)).toBe(false);
  });

  it('accepts signatures during rotation when multiple h1 values are present', () => {
    const body = '{"rotation":true}';
    const ts = Math.floor(Date.now() / 1000);
    const oldSig = createHmac('sha256', 'old_secret').update(`${ts}:${body}`).digest('hex');
    const newSig = createHmac('sha256', SECRET).update(`${ts}:${body}`).digest('hex');
    const header = `ts=${ts};h1=${oldSig};h1=${newSig}`;
    expect(verifyPaddleSignature(Buffer.from(body), header, SECRET)).toBe(true);
    expect(verifyPaddleSignature(Buffer.from(body), header, 'old_secret')).toBe(true);
    expect(verifyPaddleSignature(Buffer.from(body), header, 'wrong_secret')).toBe(false);
  });
});

describe('plans', () => {
  it('Paddle sets the plan, top-ups are spent after the month, and the plan sets workspace limits', async () => {
    const { app, hub } = createApp({ db: testDb(), config: testConfig({ paddle: PADDLE, cloudAgents: CLOUD, llmMonthlyAllowanceUsd: 2 }) });
    const server = app.listen(0);
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/billing/paddle`;
    const post = (event: object, signature?: string) => {
      const body = JSON.stringify(event);
      return fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'paddle-signature': signature ?? sign(body) }, body });
    };
    try {
      const person = await testPerson(hub.registry, 'Payer');
      expect(await hub.llm.limits(person.id)).toMatchObject({ plan: 'free', monthlyMicros: 2_000_000, maxWorkspaces: 2, maxParticipants: 25 });

      // An admin's override changes one person's limits, and null clears it.
      await hub.billing.setPlan(person.id, { plan: 'free', maxWorkspaces: 4 });
      expect((await hub.llm.limits(person.id)).maxWorkspaces).toBe(4);
      await hub.billing.setPlan(person.id, { plan: 'free', maxWorkspaces: null });
      expect((await hub.llm.limits(person.id)).maxWorkspaces).toBe(2);

      // A forged event changes nothing.
      const sub = { event_id: 'evt_1', event_type: 'subscription.created', data: { id: 'sub_1', status: 'active', customer_id: 'ctm_1', custom_data: { ownerId: person.id }, current_billing_period: { ends_at: '2026-11-19T00:00:00Z' } } };
      expect((await post(sub, 'ts=1;h1=00')).status).toBe(401);
      expect((await hub.llm.limits(person.id)).plan).toBe('free');

      // Subscribing makes them Pro, once even when Paddle retries.
      expect(await (await post(sub)).json()).toMatchObject({ outcome: 'done' });
      expect(await (await post(sub)).json()).toMatchObject({ outcome: 'seen' });
      expect(await hub.llm.limits(person.id)).toMatchObject({ plan: 'pro', monthlyMicros: 15_000_000, maxWorkspaces: 10, maxParticipants: 50 });
      await hub.createCloudAgent(person, { name: 'D' });

      // A $10 top-up (one pack, 1,000 credits): spent only once the month's 1,500 credits are. Model calls cost twice ours.
      await post({ event_id: 'evt_2', event_type: 'transaction.completed', data: { id: 'txn_1', customer_id: 'ctm_1', custom_data: { ownerId: person.id }, items: [{ price: { id: 'pri_t10' }, quantity: 1 }] } });
      expect((await hub.llm.limits(person.id)).extraMicros).toBe(10_000_000);
      // A workspace top-up (its owner buys with billingAccountId) credits the workspace's record, not the buyer's.
      const pool = await hub.registry.createWorkspace(person, 'pool-co');
      await post({ event_id: 'evt_pool', event_type: 'transaction.completed', data: { id: 'txn_pool', customer_id: 'ctm_1', custom_data: { billingAccountId: pool.id, ownerId: person.id }, items: [{ price: { id: 'pri_t10' }, quantity: 1 }] } });
      expect(await hub.billing.get(pool.id)).toMatchObject({ extraMicros: 10_000_000 });
      expect((await hub.billing.get(pool.id))?.paddleCustomerId).toBeUndefined();
      expect((await hub.llm.limits(person.id)).extraMicros).toBe(10_000_000);
      await hub.llm.add(person.id, 6_000_000); // 12 of the month
      expect((await hub.llm.limits(person.id)).extraMicros).toBe(10_000_000);
      await hub.llm.add(person.id, 2_000_000); // 3 more of the month, then 1 of the top-up
      expect((await hub.llm.limits(person.id)).extraMicros).toBe(9_000_000);
      await hub.llm.charge(person.id, 300); // an app action or event costs credits too: 3 more of the top-up
      expect((await hub.llm.limits(person.id)).extraMicros).toBe(6_000_000);
      expect(await hub.llm.used(person.id)).toBeCloseTo(19 / 25);
      expect(await hub.llm.balance(person.id)).toEqual({ spentMicros: 19_000_000, capMicros: 25_000_000 }); // 600 credits left

      // Cancelled: back to Free, the top-up balance stays.
      await post({ event_id: 'evt_3', event_type: 'subscription.canceled', data: { id: 'sub_1', status: 'canceled', customer_id: 'ctm_1' } });
      expect(await hub.llm.limits(person.id)).toMatchObject({ plan: 'free', extraMicros: 6_000_000 });

      // Malformed JSON with a valid signature returns 400 (not 500).
      const badJson = '{not-json';
      const badRes = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'paddle-signature': sign(badJson) },
        body: badJson,
      });
      expect(badRes.status).toBe(400);
    } finally {
      server.close();
    }
  });
});

describe('Paddle webhook edge cases', () => {
  it('a late cancel of an old subscription, an admin override, a lapsed period and a retried top-up are all handled', async () => {
    const { app, hub } = createApp({ db: testDb(), config: testConfig({ paddle: PADDLE, cloudAgents: CLOUD, llmMonthlyAllowanceUsd: 2 }) });
    const server = app.listen(0);
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/billing/paddle`;
    const post = (event: object) => {
      const body = JSON.stringify(event);
      return fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'paddle-signature': sign(body) }, body });
    };
    try {
      const person = await testPerson(hub.registry, 'Resubscriber');
      const sub = (id: string, eventId: string, status: string) => ({ event_id: eventId, event_type: status === 'active' ? 'subscription.created' : 'subscription.canceled', data: { id, status, customer_id: 'ctm_9', custom_data: { ownerId: person.id } } });
      await post(sub('sub_old', 'e1', 'active'));
      await post(sub('sub_new', 'e2', 'active')); // subscribed again
      // The old subscription's cancel arrives late: they stay Pro on the new one.
      expect(await (await post(sub('sub_old', 'e3', 'canceled'))).json()).toMatchObject({ outcome: 'ignored' });
      expect((await hub.llm.limits(person.id)).plan).toBe('pro');

      // An admin's allowance bump while Pro doesn't survive Paddle moving them back to Free.
      await hub.billing.setPlan(person.id, { plan: 'pro', allowanceUsd: 100 });
      await post(sub('sub_new', 'e4', 'canceled'));
      expect(await hub.llm.limits(person.id)).toMatchObject({ plan: 'free', monthlyMicros: 2_000_000 });

      // The same top-up delivered three times at once is credited exactly once.
      const topup = { event_id: 'e5', event_type: 'transaction.completed', data: { id: 'txn_9', customer_id: 'ctm_9', custom_data: { ownerId: person.id }, items: [{ price: { id: 'pri_t10' }, quantity: 1 }] } };
      const outcomes = await Promise.all([post(topup), post(topup), post(topup)].map(async (r) => ((await (await r).json()) as { outcome: string }).outcome));
      expect(outcomes.filter((o) => o === 'done')).toHaveLength(1);
      expect((await hub.llm.limits(person.id)).extraMicros).toBe(10_000_000);
    } finally {
      server.close();
    }
  });

  it('a stale subscription event delivered after a newer one is ignored', async () => {
    const { app, hub } = createApp({ db: testDb(), config: testConfig({ paddle: PADDLE, cloudAgents: CLOUD, llmMonthlyAllowanceUsd: 2 }) });
    const server = app.listen(0);
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/billing/paddle`;
    const post = (event: object) => {
      const body = JSON.stringify(event);
      return fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'paddle-signature': sign(body) }, body });
    };
    try {
      const person = await testPerson(hub.registry, 'Reorderer');
      const data = (status: string) => ({ id: 'sub_r', status, customer_id: 'ctm_r', custom_data: { ownerId: person.id } });
      await post({ event_id: 'r2', event_type: 'subscription.updated', occurred_at: '2026-11-02T00:00:00.000000Z', data: data('active') });
      // The earlier cancel, retried by Paddle, arrives after the newer `active`: they stay Pro.
      expect(await (await post({ event_id: 'r1', event_type: 'subscription.updated', occurred_at: '2026-11-01T00:00:00.000000Z', data: data('canceled') })).json()).toMatchObject({ outcome: 'ignored' });
      expect((await hub.llm.limits(person.id)).plan).toBe('pro');
    } finally {
      server.close();
    }
  });

  it('a Pro plan cancelled at period end is Free once the period is over, even without the final webhook', () => {
    const rec = { ownerId: 'p', plan: 'pro' as const, cancelAtPeriodEnd: true, periodEnd: '2026-01-01T00:00:00Z', allowanceUsd: 100 };
    expect(limitsOf(rec, 2_000_000, Date.parse('2025-12-31T00:00:00Z'))).toMatchObject({ plan: 'pro', monthlyMicros: 100_000_000 });
    expect(limitsOf(rec, 2_000_000, Date.parse('2026-01-02T00:00:00Z'))).toMatchObject({ plan: 'free', monthlyMicros: 2_000_000 });
    expect(limitsOf({ ...rec, cancelAtPeriodEnd: false }, 2_000_000, Date.parse('2026-01-02T00:00:00Z')).plan).toBe('pro');
  });

  it('claws back top-up extraMicros on approved Paddle refund/chargeback adjustments and restores debitIfEnough charges via refund(key) once', async () => {
    const { app, hub } = createApp({ db: testDb(), config: testConfig({ paddle: PADDLE, cloudAgents: CLOUD, llmMonthlyAllowanceUsd: 1 }) });
    const server = app.listen(0);
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/billing/paddle`;
    const post = (event: object) => {
      const body = JSON.stringify(event);
      return fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'paddle-signature': sign(body) }, body });
    };
    try {
      const person = await testPerson(hub.registry, 'Refunder');

      // Credit a $10 top-up (10_000_000 micros = 1,000 credits) on top of $1 monthly allowance (100 credits).
      await post({
        event_id: 'adj_topup_1',
        event_type: 'transaction.completed',
        data: { id: 'txn_adj_1', customer_id: 'ctm_adj', custom_data: { ownerId: person.id }, items: [{ price: { id: 'pri_t10' }, quantity: 1 }] },
      });
      expect((await hub.llm.limits(person.id)).extraMicros).toBe(10_000_000);

      // debitIfEnough spends monthly allowance first (100 credits), then top-ups (200 credits), idempotently per key.
      expect(await hub.llm.debitIfEnough(person.id, 300, 'debit_1')).toBe(true);
      expect(await hub.llm.debitIfEnough(person.id, 300, 'debit_1')).toBe(true); // repeat key is free
      expect((await hub.llm.limits(person.id)).extraMicros).toBe(8_000_000);
      expect(await hub.llm.balance(person.id)).toEqual({ spentMicros: 3_000_000, capMicros: 11_000_000 });

      // Insufficient balance returns false without spending anything.
      expect(await hub.llm.debitIfEnough(person.id, 900, 'debit_too_much')).toBe(false);
      expect((await hub.llm.limits(person.id)).extraMicros).toBe(8_000_000);

      // refund(key) restores both monthly usage and extraMicros once (idempotent on repeat).
      await hub.llm.refund('debit_1');
      await hub.llm.refund('debit_1');
      expect((await hub.llm.limits(person.id)).extraMicros).toBe(10_000_000);
      expect(await hub.llm.balance(person.id)).toEqual({ spentMicros: 0, capMicros: 11_000_000 });

      // Spend 400 credits (100 monthly + 300 extra -> 7_000_000 extraMicros remaining) before a Paddle refund adjustment.
      expect(await hub.llm.debitIfEnough(person.id, 400, 'debit_2')).toBe(true);
      expect((await hub.llm.limits(person.id)).extraMicros).toBe(7_000_000);

      // Pending adjustment is ignored; approved adjustment resolves owner via customer_id (when custom_data and subscription_id are absent) and claws back once per adjustment ID.
      const paddleAdjustmentItem = {
        id: 'adjitm_1',
        item_id: 'txnitm_1',
        type: 'full',
        amount: '1000',
        proration: null,
        totals: { subtotal: '1000', tax: '0', total: '1000' },
      };
      expect(
        await (
          await post({
            event_id: 'adj_pending',
            event_type: 'adjustment.created',
            data: {
              id: 'adj_1',
              transaction_id: 'txn_adj_1',
              customer_id: 'ctm_adj',
              status: 'pending_approval',
              action: 'refund',
              items: [paddleAdjustmentItem],
              totals: { subtotal: '1000', tax: '0', total: '1000', currency_code: 'USD' },
            },
          })
        ).json(),
      ).toMatchObject({ outcome: 'ignored' });
      expect((await hub.llm.limits(person.id)).extraMicros).toBe(7_000_000);

      // Add a second $10 top-up so balance is 17_000_000 before the $10 refund adjustment.
      await post({
        event_id: 'adj_topup_2',
        event_type: 'transaction.completed',
        data: { id: 'txn_adj_2', customer_id: 'ctm_adj', custom_data: { ownerId: person.id }, items: [{ price: { id: 'pri_t10' }, quantity: 1 }] },
      });
      expect((await hub.llm.limits(person.id)).extraMicros).toBe(17_000_000);

      expect(
        await (
          await post({
            event_id: 'adj_approved_1',
            event_type: 'adjustment.created',
            data: {
              id: 'adj_1',
              transaction_id: 'txn_adj_1',
              customer_id: 'ctm_adj',
              status: 'approved',
              action: 'refund',
              items: [paddleAdjustmentItem],
              totals: { subtotal: '1000', tax: '0', total: '1000', currency_code: 'USD' },
            },
          })
        ).json(),
      ).toMatchObject({ outcome: 'done' });
      expect((await hub.llm.limits(person.id)).extraMicros).toBe(7_000_000);

      // A subsequent adjustment.updated event for the same adjustment ID does not claw back a second time.
      expect(
        await (
          await post({
            event_id: 'adj_approved_2',
            event_type: 'adjustment.updated',
            data: {
              id: 'adj_1',
              transaction_id: 'txn_adj_1',
              customer_id: 'ctm_adj',
              status: 'approved',
              action: 'refund',
              items: [paddleAdjustmentItem],
              totals: { subtotal: '1000', tax: '0', total: '1000', currency_code: 'USD' },
            },
          })
        ).json(),
      ).toMatchObject({ outcome: 'ignored' });
      expect((await hub.llm.limits(person.id)).extraMicros).toBe(7_000_000);

      // An approved refund on a transaction that isn't a top-up (e.g. a Pro subscription invoice) is ignored and leaves extraMicros untouched.
      expect(
        await (
          await post({
            event_id: 'adj_sub_refund',
            event_type: 'adjustment.updated',
            data: {
              id: 'adj_sub_1',
              transaction_id: 'txn_sub_pro_1',
              customer_id: 'ctm_adj',
              status: 'approved',
              action: 'refund',
              items: [{ id: 'adjitm_sub', item_id: 'txnitm_sub', type: 'full', amount: '2000', proration: null, totals: { subtotal: '2000', tax: '0', total: '2000' } }],
              totals: { subtotal: '2000', tax: '0', total: '2000', currency_code: 'USD' },
            },
          })
        ).json(),
      ).toMatchObject({ outcome: 'ignored' });
      expect((await hub.llm.limits(person.id)).extraMicros).toBe(7_000_000);

      // A partial refund adjustment ($4.00 = 400 cents via items[].amount) claws back 4_000_000 micros.
      expect(
        await (
          await post({
            event_id: 'adj_approved_partial',
            event_type: 'adjustment.updated',
            data: {
              id: 'adj_partial',
              transaction_id: 'txn_adj_2',
              customer_id: 'ctm_adj',
              status: 'approved',
              action: 'refund',
              items: [{ id: 'adjitm_2', item_id: 'txnitm_2', type: 'partial', amount: '400', proration: null, totals: { subtotal: '400', tax: '0', total: '400' } }],
            },
          })
        ).json(),
      ).toMatchObject({ outcome: 'done' });
      expect((await hub.llm.limits(person.id)).extraMicros).toBe(3_000_000);

      // A subsequent distinct chargeback adjustment claws back remaining extraMicros (capped at currentExtra).
      expect(
        await (
          await post({
            event_id: 'adj_approved_3',
            event_type: 'adjustment.updated',
            data: {
              id: 'adj_2',
              transaction_id: 'txn_adj_2',
              customer_id: 'ctm_adj',
              status: 'approved',
              action: 'chargeback',
              items: [paddleAdjustmentItem],
              totals: { subtotal: '1000', tax: '0', total: '1000', currency_code: 'USD' },
            },
          })
        ).json(),
      ).toMatchObject({ outcome: 'done' });
      expect((await hub.llm.limits(person.id)).extraMicros).toBe(0);
    } finally {
      server.close();
    }
  });

  it('two partial refunds on one transaction claw back only the amount that transaction credited', async () => {
    const { app, hub } = createApp({ db: testDb(), config: testConfig({ paddle: PADDLE, cloudAgents: CLOUD, llmMonthlyAllowanceUsd: 1 }) });
    const server = app.listen(0);
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/billing/paddle`;
    const post = (event: object) => {
      const body = JSON.stringify(event);
      return fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'paddle-signature': sign(body) }, body });
    };
    const refund = (adjId: string, txn: string, cents: string) =>
      post({
        event_id: `evt_${adjId}`,
        event_type: 'adjustment.created',
        data: {
          id: adjId,
          transaction_id: txn,
          customer_id: 'ctm_two',
          status: 'approved',
          action: 'refund',
          items: [{ id: `adjitm_${adjId}`, item_id: 'txnitm', type: 'partial', amount: cents, proration: null, totals: { subtotal: cents, tax: '0', total: cents } }],
        },
      });
    try {
      const person = await testPerson(hub.registry, 'TwoRefunds');
      // Two $10 top-ups on distinct transactions -> 20_000_000 extraMicros. The second keeps the
      // live balance well above the per-refund clawback, so currentExtra never becomes the cap —
      // the per-transaction recorded top-up is what must bound the clawback.
      for (const txn of ['txn_two_a', 'txn_two_b']) {
        await post({
          event_id: `evt_topup_${txn}`,
          event_type: 'transaction.completed',
          data: { id: txn, customer_id: 'ctm_two', custom_data: { ownerId: person.id }, items: [{ price: { id: 'pri_t10' }, quantity: 1 }] },
        });
      }
      expect((await hub.llm.limits(person.id)).extraMicros).toBe(20_000_000);

      // Two distinct $6 refund adjustments both against txn_two_a (a $10 top-up). Together they must
      // claw back at most the $10 that transaction credited, not $6 twice against the full top-up.
      expect(await (await refund('adj_two_1', 'txn_two_a', '600')).json()).toMatchObject({ outcome: 'done' });
      expect((await hub.llm.limits(person.id)).extraMicros).toBe(14_000_000);
      expect(await (await refund('adj_two_2', 'txn_two_a', '600')).json()).toMatchObject({ outcome: 'done' });
      // Fix: second refund claws only the remaining $4 of txn_two_a -> 10_000_000. Bug clawed $6 again -> 8_000_000.
      expect((await hub.llm.limits(person.id)).extraMicros).toBe(10_000_000);
    } finally {
      server.close();
    }
  });

  it('a full refund of a discounted pack claws back every credit it granted', async () => {
    const { app, hub } = createApp({ db: testDb(), config: testConfig({ paddle: PADDLE, cloudAgents: CLOUD }) });
    const server = app.listen(0);
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/billing/paddle`;
    const post = (event: object) => {
      const body = JSON.stringify(event);
      return fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'paddle-signature': sign(body) }, body });
    };
    try {
      const person = await testPerson(hub.registry, 'PackRefund');
      // 2,500 credits ($25 of credit) sold for $22.50.
      await post({
        event_id: 'evt_pack',
        event_type: 'transaction.completed',
        data: { id: 'txn_pack', customer_id: 'ctm_pack', custom_data: { ownerId: person.id }, items: [{ price: { id: 'pri_t25' }, quantity: 1 }], details: { totals: { subtotal: '2250' } } },
      });
      expect((await hub.llm.limits(person.id)).extraMicros).toBe(25_000_000);
      await post({
        event_id: 'evt_pack_refund',
        event_type: 'adjustment.created',
        data: { id: 'adj_pack', transaction_id: 'txn_pack', customer_id: 'ctm_pack', status: 'approved', action: 'refund', totals: { subtotal: '2250', tax: '0', total: '2250', currency_code: 'USD' } },
      });
      // Unscaled, this clawed back only $22.50 and left 250 credits behind.
      expect((await hub.llm.limits(person.id)).extraMicros).toBe(0);
    } finally {
      server.close();
    }
  });
});

describe('Pro waitlist leads', () => {
  it('are kept for Admin and emailed to the super admins', async () => {
    const { Admin } = await import('../src/admin/admin.js');
    const db = testDb();
    const { hub } = createApp({ db, config: testConfig() });
    const sent: { to: string[]; subject: string; text: string }[] = [];
    const admin = new Admin(db, hub, async (to, subject, text) => void sent.push({ to, subject, text }));
    const before = process.env.SUPER_ADMIN_EMAILS;
    process.env.SUPER_ADMIN_EMAILS = 'boss@admin.test, ops@admin.test';
    try {
      const person = await testPerson(hub.registry, 'Buyer');
      await expect(admin.addLead(person, {})).rejects.toThrow(/pro-monthly or pro-yearly/);
      await expect(admin.addLead(person, { plan: 'enterprise' })).rejects.toThrow(/pro-monthly or pro-yearly/);
      await admin.addLead(person, { plan: 'pro-yearly' });
      expect((await admin.leads())[0]).toMatchObject({ plan: 'pro-yearly', email: person.email });
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ to: ['boss@admin.test', 'ops@admin.test'] });
      expect(sent[0]).toMatchObject({ subject: `Parly Pro yearly ($200/year) request: ${person.name}`, text: expect.stringContaining(person.email!) });
    } finally {
      process.env.SUPER_ADMIN_EMAILS = before;
    }
  });
});

describe('agent usage per payer', () => {
  it('splits a month between a personal and a workspace payer, and still sums a legacy row', async () => {
    const db = testDb();
    const { hub } = createApp({ db, config: testConfig() });
    const store = hub.billing.store;
    const at = new Date().toISOString();
    await store.recordAgentUsage('bot', 'person', '2026-11', 3, 3, {}, at);
    await store.recordAgentUsage('bot', 'ws', '2026-11', 5, 5, {}, at);
    // The workspace's report shows only what it paid; the person keeps theirs.
    expect(await store.agentUsageBilledTo('ws', '2026-11')).toMatchObject([{ agentId: 'bot', micros: 5 }]);
    expect(await store.agentUsageBilledTo('person', '2026-11')).toMatchObject([{ agentId: 'bot', micros: 3 }]);
    // A pre-split row (`${agentId}_${period}`) still counts toward the agent's month.
    await db.collection('agentUsage').doc('bot_2026-11').set({ agentId: 'bot', ownerId: 'person', period: '2026-11', calls: 2, input: 0, output: 0, micros: 7 });
    expect(await store.getAgentUsage('bot', '2026-11')).toMatchObject({ calls: 4, micros: 15 });
  });
});
