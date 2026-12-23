import { createHmac } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { verifyPaddleSignature, limitsOf } from '../src/billing/billing.js';
import type { WorkspaceBilling } from '../src/billing/store.js';
import { testConfig, testDb, testPerson } from './helpers.js';

const SECRET = 'pdl_ntfset_test';
const PADDLE = { apiKey: 'pdl_sdbx_key', webhookSecret: SECRET, clientToken: 'test_tok', environment: 'sandbox' as const, prices: { topups: { '10': 'pri_t10', '25': 'pri_t25' } } };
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
  it('person subscriptions are ignored, top-ups are spent after the month, and the plan sets workspace limits', async () => {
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

      // A person's (legacy Pro) subscription event is marked seen and ignored: the plan stays Free.
      expect(await (await post(sub)).json()).toMatchObject({ outcome: 'ignored' });
      expect(await (await post(sub)).json()).toMatchObject({ outcome: 'seen' });
      expect((await hub.llm.limits(person.id)).plan).toBe('free');

      // Pro now comes only from an admin.
      await hub.billing.setPlan(person.id, { plan: 'pro' });
      expect(await hub.llm.limits(person.id)).toMatchObject({ plan: 'pro', monthlyMicros: 15_000_000, maxWorkspaces: 10, maxParticipants: 50 });
      await hub.createCloudAgent(person, { name: 'D' });

      // A top-up without a workspace goes to the payer's oldest owned workspace, never their personal balance.
      const home = await hub.registry.createWorkspace(person, 'home');
      expect((await hub.registry.homeWorkspace(person.id))?.id).toBe(home.id);
      await post({ event_id: 'evt_2', event_type: 'transaction.completed', data: { id: 'txn_1', customer_id: 'ctm_1', custom_data: { ownerId: person.id }, items: [{ price: { id: 'pri_t10' }, quantity: 1 }] } });
      expect(await hub.billing.get(home.id)).toMatchObject({ kind: 'workspace', topupMicros: 10_000_000 });
      expect((await hub.llm.limits(person.id)).extraMicros ?? 0).toBe(0);
      // A workspace top-up (its owner buys with billingAccountId) credits that workspace, not the home one.
      const pool = await hub.registry.createWorkspace(person, 'pool-co');
      await post({ event_id: 'evt_pool', event_type: 'transaction.completed', data: { id: 'txn_pool', customer_id: 'ctm_1', custom_data: { billingAccountId: pool.id, ownerId: person.id }, items: [{ price: { id: 'pri_t10' }, quantity: 1 }] } });
      expect(await hub.billing.get(pool.id)).toMatchObject({ topupMicros: 10_000_000 });
      expect((await hub.billing.get(pool.id))?.paddleCustomerId).toBeUndefined();
      expect(((await hub.billing.get(home.id)) as WorkspaceBilling | undefined)?.topupMicros).toBe(10_000_000);
      expect((await hub.llm.limits(person.id)).extraMicros ?? 0).toBe(0);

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
  it('a retried top-up is credited once', async () => {
    const { app, hub } = createApp({ db: testDb(), config: testConfig({ paddle: PADDLE, cloudAgents: CLOUD, llmMonthlyAllowanceUsd: 2 }) });
    const server = app.listen(0);
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/billing/paddle`;
    const post = (event: object) => {
      const body = JSON.stringify(event);
      return fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'paddle-signature': sign(body) }, body });
    };
    try {
      const person = await testPerson(hub.registry, 'Resubscriber');
      const home = await hub.registry.createWorkspace(person, 'home');
      // The same top-up delivered three times at once is credited exactly once.
      const topup = { event_id: 'e5', event_type: 'transaction.completed', data: { id: 'txn_9', customer_id: 'ctm_9', custom_data: { ownerId: person.id }, items: [{ price: { id: 'pri_t10' }, quantity: 1 }] } };
      const outcomes = await Promise.all([post(topup), post(topup), post(topup)].map(async (r) => ((await (await r).json()) as { outcome: string }).outcome));
      expect(outcomes.filter((o) => o === 'done')).toHaveLength(1);
      expect(((await hub.billing.get(home.id)) as WorkspaceBilling | undefined)?.topupMicros).toBe(10_000_000);
    } finally {
      server.close();
    }
  });

  it('a top-up from someone who owns no workspace credits nothing', async () => {
    const { app, hub } = createApp({ db: testDb(), config: testConfig({ paddle: PADDLE, cloudAgents: CLOUD }) });
    const server = app.listen(0);
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/billing/paddle`;
    const post = (event: object) => {
      const body = JSON.stringify(event);
      return fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'paddle-signature': sign(body) }, body });
    };
    try {
      const person = await testPerson(hub.registry, 'Homeless');
      const other = await testPerson(hub.registry, 'Other');
      const theirs = await hub.registry.createWorkspace(other, 'theirs');
      await hub.registry.agentStore.update(person.id, { workspaces: [...(person.workspaces ?? []), theirs.id] });
      expect(await hub.registry.homeWorkspace(person.id)).toBeNull();
      const res = await post({ event_id: 'evt_nohome', event_type: 'transaction.completed', data: { id: 'txn_nohome', customer_id: 'ctm_x', custom_data: { ownerId: person.id }, items: [{ price: { id: 'pri_t10' }, quantity: 1 }] } });
      expect(await res.json()).toMatchObject({ outcome: 'ignored' });
      expect((await hub.llm.limits(person.id)).extraMicros ?? 0).toBe(0);
      expect(((await hub.billing.get(theirs.id)) as WorkspaceBilling | undefined)?.topupMicros ?? 0).toBe(0);
      expect(await hub.billing.get(person.id)).toBeFalsy();
    } finally {
      server.close();
    }
  });

  it('homeWorkspace is the oldest active, non-room workspace the person owns', async () => {
    const { hub } = createApp({ db: testDb(), config: testConfig({}) });
    const person = await testPerson(hub.registry, 'Owner');
    await hub.billing.setPlan(person.id, { plan: 'pro' });
    const first = await hub.registry.createWorkspace(person, 'first');
    const second = await hub.registry.createWorkspace(person, 'second');
    expect((await hub.registry.homeWorkspace(person.id))?.id).toBe(first.id);
    await hub.registry.workspaceStore.updateRoom(first.id, () => ({ goal: 'g', shared: 'c', sides: [] }));
    expect((await hub.registry.homeWorkspace(person.id))?.id).toBe(second.id);
    await hub.registry.workspaceStore.setWorkspaceArchived(second.id, true);
    expect(await hub.registry.homeWorkspace(person.id)).toBeNull();
  });

  it('a Pro plan cancelled at period end is Free once the period is over, even without the final webhook', () => {
    const rec = { ownerId: 'p', plan: 'pro' as const, cancelAtPeriodEnd: true, periodEnd: '2026-01-01T00:00:00Z', allowanceUsd: 100 };
    expect(limitsOf(rec, 2_000_000, Date.parse('2025-12-31T00:00:00Z'))).toMatchObject({ plan: 'pro', monthlyMicros: 100_000_000 });
    expect(limitsOf(rec, 2_000_000, Date.parse('2026-01-02T00:00:00Z'))).toMatchObject({ plan: 'free', monthlyMicros: 2_000_000 });
    expect(limitsOf({ ...rec, cancelAtPeriodEnd: false }, 2_000_000, Date.parse('2026-01-02T00:00:00Z')).plan).toBe('pro');
  });

  it('claws back the home workspace top-up on approved Paddle refund/chargeback adjustments', async () => {
    const { app, hub } = createApp({ db: testDb(), config: testConfig({ paddle: PADDLE, cloudAgents: CLOUD, llmMonthlyAllowanceUsd: 1 }) });
    const server = app.listen(0);
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/billing/paddle`;
    const post = (event: object) => {
      const body = JSON.stringify(event);
      return fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'paddle-signature': sign(body) }, body });
    };
    try {
      const person = await testPerson(hub.registry, 'Refunder');
      const home = await hub.registry.createWorkspace(person, 'home');
      const topup = async () => ((await hub.billing.get(home.id)) as WorkspaceBilling | undefined)?.topupMicros;

      // A $10 top-up (1,000 credits) lands on the payer's home workspace.
      await post({
        event_id: 'adj_topup_1',
        event_type: 'transaction.completed',
        data: { id: 'txn_adj_1', customer_id: 'ctm_adj', custom_data: { ownerId: person.id }, items: [{ price: { id: 'pri_t10' }, quantity: 1 }] },
      });
      expect(await topup()).toBe(10_000_000);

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
      expect(await topup()).toBe(10_000_000);

      // Add a second $10 top-up so balance is 20_000_000 before the $10 refund adjustment.
      await post({
        event_id: 'adj_topup_2',
        event_type: 'transaction.completed',
        data: { id: 'txn_adj_2', customer_id: 'ctm_adj', custom_data: { ownerId: person.id }, items: [{ price: { id: 'pri_t10' }, quantity: 1 }] },
      });
      expect(await topup()).toBe(20_000_000);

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
      expect(await topup()).toBe(10_000_000);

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
      expect(await topup()).toBe(10_000_000);

      // An approved refund on a transaction that isn't a top-up (e.g. a Pro subscription invoice) is ignored and leaves the balance untouched.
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
      expect(await topup()).toBe(10_000_000);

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
      expect(await topup()).toBe(6_000_000);

      // A subsequent distinct chargeback adjustment claws back only what txn_adj_2 still has recorded (6_000_000).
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
      expect(await topup()).toBe(0);
      expect((await hub.llm.limits(person.id)).extraMicros ?? 0).toBe(0);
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
      const home = await hub.registry.createWorkspace(person, 'home');
      const topup = async () => ((await hub.billing.get(home.id)) as WorkspaceBilling | undefined)?.topupMicros;
      // Two $10 top-ups on distinct transactions -> 20_000_000 topupMicros. The second keeps the
      // live balance well above the per-refund clawback, so currentExtra never becomes the cap —
      // the per-transaction recorded top-up is what must bound the clawback.
      for (const txn of ['txn_two_a', 'txn_two_b']) {
        await post({
          event_id: `evt_topup_${txn}`,
          event_type: 'transaction.completed',
          data: { id: txn, customer_id: 'ctm_two', custom_data: { ownerId: person.id }, items: [{ price: { id: 'pri_t10' }, quantity: 1 }] },
        });
      }
      expect(await topup()).toBe(20_000_000);

      // Two distinct $6 refund adjustments both against txn_two_a (a $10 top-up). Together they must
      // claw back at most the $10 that transaction credited, not $6 twice against the full top-up.
      expect(await (await refund('adj_two_1', 'txn_two_a', '600')).json()).toMatchObject({ outcome: 'done' });
      expect(await topup()).toBe(14_000_000);
      expect(await (await refund('adj_two_2', 'txn_two_a', '600')).json()).toMatchObject({ outcome: 'done' });
      // Fix: second refund claws only the remaining $4 of txn_two_a -> 10_000_000. Bug clawed $6 again -> 8_000_000.
      expect(await topup()).toBe(10_000_000);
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
      const home = await hub.registry.createWorkspace(person, 'home');
      const topup = async () => ((await hub.billing.get(home.id)) as WorkspaceBilling | undefined)?.topupMicros;
      // 2,500 credits ($25 of credit) sold for $22.50.
      await post({
        event_id: 'evt_pack',
        event_type: 'transaction.completed',
        data: { id: 'txn_pack', customer_id: 'ctm_pack', custom_data: { ownerId: person.id }, items: [{ price: { id: 'pri_t25' }, quantity: 1 }], details: { totals: { subtotal: '2250' } } },
      });
      expect(await topup()).toBe(25_000_000);
      await post({
        event_id: 'evt_pack_refund',
        event_type: 'adjustment.created',
        data: { id: 'adj_pack', transaction_id: 'txn_pack', customer_id: 'ctm_pack', status: 'approved', action: 'refund', totals: { subtotal: '2250', tax: '0', total: '2250', currency_code: 'USD' } },
      });
      // Unscaled, this clawed back only $22.50 and left 250 credits behind.
      expect(await topup()).toBe(0);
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
    const billedTo = async (ownerId: string) => (await db.collection('agentUsage').where('ownerId', '==', ownerId).where('period', '==', '2026-11').get()).docs.map((d) => d.data());
    expect(await billedTo('ws')).toMatchObject([{ agentId: 'bot', micros: 5 }]);
    expect(await billedTo('person')).toMatchObject([{ agentId: 'bot', micros: 3 }]);
    // A pre-split row (`${agentId}_${period}`) still counts toward the agent's month.
    await db.collection('agentUsage').doc('bot_2026-11').set({ agentId: 'bot', ownerId: 'person', period: '2026-11', calls: 2, input: 0, output: 0, micros: 7 });
    expect(await store.getAgentUsage('bot', '2026-11')).toMatchObject({ calls: 4, micros: 15 });
  });
});
