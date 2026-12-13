import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createHub } from '../src/app.js';
import { buildServer } from '../src/mcp/server.js';
import { MemoryFileStore } from '../src/files/store.js';
import { LlmMeter } from '../src/llm/llm.js';
import { Billing } from '../src/billing/billing.js';
import { paygBilledMicros, SEAT_CREDIT_MICROS } from '../src/billing/store.js';
import type { Database } from '../src/db/types.js';
import type { AgentRecord } from '../src/registry/types.js';
import { chargeSeats } from '../src/rest/companies.js';
import { crew, testConfig, testDb, testPerson } from './helpers.js';

// Seats (pricing PR 3, §15): one seat per active member per paid period, charged in arrears.

const ANCHOR = '2027-01-15T00:00:00.000Z';
const P1 = '2027-01-15';
const P2 = '2027-02-15';
const IN_P2 = new Date('2027-02-20T00:00:00Z');
const DAY = 86_400_000;

const paid = (db: Database, wsId: string, extra: Record<string, unknown> = {}) =>
  db.collection('billing').doc(wsId).set({ kind: 'workspace', plan: 'paid', anchorAt: ANCHOR, status: 'active', goodStanding: true, paddleSubscriptionId: 'sub_1', ...extra });
const seat = async (db: Database, wsId: string, period: string, memberId: string) => (await db.collection('seats').doc(`${wsId}|${period}|${memberId}`).get()).data();
const grants = async (db: Database, wsId: string, period: string) => (await db.collection('wsGrants').doc(`${wsId}|${period}`).get()).data() ?? {};
/** Last period: `members` were charged as people, for that much seat credit. */
async function chargedLastPeriod(db: Database, wsId: string, members: string[]) {
  for (const m of members) await db.collection('seats').doc(`${wsId}|${P1}|${m}`).set({ wsId, period: P1, memberId: m, kind: 'person', status: 'charged', provisional: 0 });
  await db.collection('wsGrants').doc(`${wsId}|${P1}`).set({ seatMicros: members.length * SEAT_CREDIT_MICROS.person });
}

describe('seats', () => {
  it('concurrent first activity makes one seat; a free workspace gets none', async () => {
    const db = testDb();
    const store = new LlmMeter(db, 1_000_000).store;
    await store.activateSeat('ws-free', 'p1', 'person', IN_P2);
    expect((await db.collection('seats').where('wsId', '==', 'ws-free').get()).docs).toHaveLength(0);
    await paid(db, 'ws');
    await Promise.all(Array.from({ length: 8 }, () => store.activateSeat('ws', 'p1', 'person', IN_P2)));
    expect((await db.collection('seats').where('wsId', '==', 'ws').get()).docs).toHaveLength(1);
    expect(await seat(db, 'ws', P2, 'p1')).toMatchObject({ status: 'pending', kind: 'person', provisional: 0 });
  });

  it('provisional credit only for members charged last period, never past last period’s seat credit', async () => {
    const db = testDb();
    const store = new LlmMeter(db, 1_000_000).store;
    await paid(db, 'ws');
    await chargedLastPeriod(db, 'ws', ['p1', 'p2']);
    // Last period's seat for p2 is charged too, but the cap (2 person seats) is shared by concurrent grants.
    await db.collection('wsGrants').doc(`ws|${P1}`).set({ seatMicros: SEAT_CREDIT_MICROS.person });
    await Promise.all([store.activateSeat('ws', 'p1', 'person', IN_P2), store.activateSeat('ws', 'p2', 'person', IN_P2)]);
    expect((await grants(db, 'ws', P2)).provisionalMicros).toBe(SEAT_CREDIT_MICROS.person);
    const given = [(await seat(db, 'ws', P2, 'p1'))?.provisional, (await seat(db, 'ws', P2, 'p2'))?.provisional].sort();
    expect(given).toEqual([0, SEAT_CREDIT_MICROS.person]);
  });

  it('a cloud agent takes no seat', async () => {
    const db = testDb();
    const store = new LlmMeter(db, 1_000_000).store;
    store.seatExempt = async (id) => id === 'c1';
    await paid(db, 'ws');
    await store.activateSeat('ws', 'c1', 'agent', IN_P2);
    await store.activateSeat('ws', 'b1', 'agent', IN_P2);
    expect(await seat(db, 'ws', P2, 'c1')).toBeUndefined();
    expect(await seat(db, 'ws', P2, 'b1')).toMatchObject({ status: 'pending', kind: 'agent' });
  });

  it('20 new members get no provisional credit', async () => {
    const db = testDb();
    const store = new LlmMeter(db, 1_000_000).store;
    await paid(db, 'ws');
    await chargedLastPeriod(db, 'ws', ['p1']);
    await Promise.all(Array.from({ length: 20 }, (_, i) => store.activateSeat('ws', `new${i}`, 'person', IN_P2)));
    expect((await grants(db, 'ws', P2)).provisionalMicros ?? 0).toBe(0);
    expect((await db.collection('seats').where('wsId', '==', 'ws').where('period', '==', P2).get()).docs).toHaveLength(20);
  });

  it('no provisional credit out of good standing', async () => {
    const db = testDb();
    const store = new LlmMeter(db, 1_000_000).store;
    await paid(db, 'ws', { goodStanding: false });
    await chargedLastPeriod(db, 'ws', ['p1']);
    await store.activateSeat('ws', 'p1', 'person', IN_P2);
    expect((await seat(db, 'ws', P2, 'p1'))?.provisional).toBe(0);
  });

  describe('activity hooks', () => {
    const CLOUD = { model: 'gemini-4-argon', project: 'proj', location: 'global', prices: { input: 2, output: 12 } };
    async function setup() {
      const db = testDb();
      const hub = createHub({ db, config: testConfig({ collabGate: true, cloudAgents: CLOUD }), fileStore: new MemoryFileStore() });
      const c = await crew(hub.registry, 'team', ['bot']);
      // Real clock: an anniversary in the past, so "now" is inside some paid period.
      await paid(db, c.workspace.id, { anchorAt: '2026-01-01T00:00:00.000Z' });
      const seats = async (memberId: string) => (await db.collection('seats').where('wsId', '==', c.workspace.id).where('memberId', '==', memberId).get()).docs.map((d) => d.data());
      const mcp = async (agent: AgentRecord) => {
        const server = buildServer(hub, agent);
        const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
        await server.connect(serverSide);
        const client = new Client({ name: 'test', version: '0' });
        await client.connect(clientSide);
        return async (name: string, args: Record<string, unknown>) => {
          const r = await client.callTool({ name, arguments: args });
          expect(r.isError, JSON.stringify(r.content)).toBeFalsy();
        };
      };
      return { db, hub, ...c, bot: c.members[0]!, seats, mcp };
    }

    it('with the gate off, activity takes no seat and the sweep neither charges nor lapses', async () => {
      const db = testDb();
      const hub = createHub({ db, config: testConfig({ cloudAgents: CLOUD }), fileStore: new MemoryFileStore() });
      const { owner, workspace, channel } = await crew(hub.registry, 'team', ['bot']);
      await paid(db, workspace.id, { anchorAt: '2026-01-01T00:00:00.000Z', failedAt: '2026-01-02T00:00:00.000Z' });
      await hub.send(owner, { channel: channel.id }, [{ text: 'hi' }]);
      expect((await db.collection('seats').where('wsId', '==', workspace.id).get()).docs).toHaveLength(0);
      expect(await chargeSeats(hub)).toBe(0);
      expect((await db.collection('billing').doc(workspace.id).get()).data()?.plan).toBe('paid');
    });

    it('a post takes a seat; a public workspace guest takes none', async () => {
      const { hub, owner, workspace, channel, seats } = await setup();
      await hub.send(owner, { channel: channel.id }, [{ text: 'hi' }]);
      expect(await seats(owner.id)).toEqual([expect.objectContaining({ kind: 'person', status: 'pending' })]);
      const guest = await testPerson(hub.registry, 'Guest');
      await hub.seatActive({ ...guest, workspaces: [workspace.id] }, { ...workspace, public: true });
      expect(await seats(guest.id)).toEqual([]);
    });

    it('an agent that spends but never posts takes a seat', async () => {
      const { hub, workspace, bot, seats } = await setup();
      await hub.llm.store.spendWs(workspace.id, 1, new Date(), undefined, bot.id);
      expect(await seats(bot.id)).toEqual([expect.objectContaining({ kind: 'agent' })]);
    });

    type Who = 'owner' | 'bot';
    it.each([
      ['channel context', 'owner', (ch: string) => ['update_channel', { channel: ch, context: 'v1' }]],
      ['skill', 'bot', () => ['create_skill', { name: 'Runbook', description: 'Triage', instructions: '# Runbook' }]],
      ['schedule', 'bot', (ch: string) => ['schedule_message', { channel: ch, text: 'standup', repeat: 'weekdays', time: '09:00', tz: 'UTC' }]],
      ['agent settings', 'owner', (_ch: string, bot: string) => ['manage_agent', { action: 'update', agent: bot, description: 'triage bot' }]],
      ['upload', 'bot', () => ['upload_file', { name: 'a.txt', contentBase64: Buffer.from('hi').toString('base64') }]],
    ] as [string, Who, (ch: string, bot: string) => [string, Record<string, unknown>]][])('%s edit takes a seat', async (_, who, call) => {
      const s = await setup();
      const actor = s[who];
      await (await s.mcp(actor))(...call(s.channel.id, s.bot.id));
      expect(await s.seats(actor.id)).toHaveLength(1);
    });
  });

  describe('chargeSeats', () => {
    /** A fake Paddle: POST /charge records a transaction (then drops the response while `net.drop`), GET /transactions lists them. */
    function paddle() {
      const posts: any[] = [];
      const net = { drop: false, calls: 0 };
      const txns: any[] = [];
      const fetchImpl = (async (url: string, init?: RequestInit) => {
        net.calls++;
        if (init?.method === 'POST') {
          const body = JSON.parse(String(init.body));
          posts.push({ url, body });
          txns.unshift({ id: `txn_${posts.length}`, items: body.items });
          if (net.drop) throw new Error('socket hang up');
          return new Response('{}', { status: 201 });
        }
        return new Response(JSON.stringify({ data: txns }), { status: 200 });
      }) as typeof fetch;
      return { posts, net, fetchImpl };
    }
    async function setup(extra: Record<string, unknown> = {}) {
      const db = testDb();
      const p = paddle();
      const billing = new Billing(db, { apiKey: 'pdl_sdbx_key', webhookSecret: 'whsec', environment: 'sandbox', prices: { wsYearly: { person: 'pri_yp', agent: 'pri_ya' } }, fetchImpl: p.fetchImpl } as any);
      await paid(db, 'ws', extra);
      for (const [m, kind] of [['p1', 'person'], ['p2', 'person'], ['b1', 'agent']] as const)
        await db.collection('seats').doc(`ws|${P1}|${m}`).set({ wsId: 'ws', period: P1, memberId: m, kind, status: 'pending', provisional: 0 });
      return { db, billing, ...p };
    }
    const LATER = new Date(IN_P2.getTime() + 60 * 60_000);

    it('charges last period’s seats once, with the batch only on the inline prices', async () => {
      const { db, billing, posts } = await setup();
      expect(await billing.chargeSeats(IN_P2)).toBe(1);
      expect(await billing.chargeSeats(LATER)).toBe(0);
      expect(posts).toHaveLength(1);
      expect(posts[0].url).toBe('https://sandbox-api.paddle.com/subscriptions/sub_1/charge');
      const { body } = posts[0];
      expect(body.effective_from).toBe('immediately');
      expect(body.custom_data).toBeUndefined();
      expect(body.items.map((i: any) => [i.quantity, i.price.unit_price.amount])).toEqual([[2, '1000'], [1, '500']]);
      expect(body.items[0].price.custom_data).toMatchObject({ kind: 'seats', wsId: 'ws', period: P1, batchId: expect.any(String) });
      expect(await seat(db, 'ws', P1, 'p1')).toMatchObject({ status: 'charging', batchId: body.items[0].price.custom_data.batchId });
    });

    it('a pending seat of an agent that went cloud is dropped, not charged', async () => {
      const { db, billing, posts } = await setup();
      billing.store.seatExempt = async (id) => id === 'b1';
      expect(await billing.chargeSeats(IN_P2)).toBe(1);
      expect(posts[0].body.items.map((i: any) => [i.quantity, i.price.unit_price.amount])).toEqual([[2, '1000']]);
      expect(await seat(db, 'ws', P1, 'b1')).toBeUndefined();
    });

    it('a sweep that crashed after claiming charges once, after its lease', async () => {
      const { billing, posts } = await setup();
      await billing.store.claimSeatBatch('ws', P1, IN_P2);
      expect(await billing.chargeSeats(IN_P2)).toBe(0);
      expect(await billing.chargeSeats(LATER)).toBe(1);
      expect(posts).toHaveLength(1);
      expect(posts[0].body.items.map((i: any) => i.quantity)).toEqual([2, 1]);
    });

    it('a sweep that crashed after Paddle took the charge doesn’t charge again', async () => {
      const { db, billing, posts, net } = await setup();
      net.drop = true;
      expect(await billing.chargeSeats(IN_P2)).toBe(0);
      expect(posts).toHaveLength(1);
      net.drop = false;
      expect(await billing.chargeSeats(LATER)).toBe(1);
      expect(posts).toHaveLength(1);
      expect((await db.collection('seatBatches').doc(`ws|${P1}`).get()).data()).toMatchObject({ state: 'sent' });
    });

    it('a past_due workspace makes no Paddle calls', async () => {
      const { billing, net } = await setup({ status: 'past_due' });
      expect(await billing.chargeSeats(LATER)).toBe(0);
      expect(net.calls).toBe(0);
    });

    let n = 0;
    /** Paddle's webhook for the charge `posts[i]` made. */
    const txnEvent = (event_type: string, posts: any[], i = 0) => ({
      event_id: `evt_${++n}`,
      event_type,
      data: { id: `txn_${i + 1}`, subscription_id: 'sub_1', status: event_type.split('.')[1], items: posts[i].body.items },
    });
    const ws = async (db: Database) => (await db.collection('billing').doc('ws').get()).data()!;

    it('a completed charge is credited once, and swaps up-front credit for seat credit', async () => {
      const { db, billing, posts } = await setup();
      await db.collection('seats').doc(`ws|${P1}|p1`).update({ provisional: SEAT_CREDIT_MICROS.person });
      await db.collection('wsGrants').doc(`ws|${P1}`).set({ provisionalMicros: SEAT_CREDIT_MICROS.person });
      await billing.chargeSeats(IN_P2);
      const ev = txnEvent('transaction.completed', posts);
      expect(await billing.handle(ev)).toBe('done');
      expect(await billing.handle(ev)).toBe('seen');
      expect(await billing.handle({ ...ev, event_id: 'evt_redelivered_other_id' })).toBe('ignored');
      expect(await grants(db, 'ws', P1)).toMatchObject({ seatMicros: 2 * SEAT_CREDIT_MICROS.person + SEAT_CREDIT_MICROS.agent, provisionalMicros: 0 });
      expect(await seat(db, 'ws', P1, 'b1')).toMatchObject({ status: 'charged', txnId: 'txn_1' });
    });

    it('PAYG rides the seat charge as a Usage line: frozen at first claim, credits nothing', async () => {
      const { db, billing, posts } = await setup();
      const X = 7_000_001;
      await db.collection('usage').doc(`ws_${P1}`).set({ paygMicros: X });
      await billing.store.claimSeatBatch('ws', P1, IN_P2); // the sweep crashes here
      await db.collection('usage').doc(`ws_${P1}`).set({ paygMicros: 2 * X });
      expect(await billing.chargeSeats(LATER)).toBe(1);
      const { items } = posts[0].body;
      expect(items.map((i: any) => [i.quantity, i.price.unit_price.amount])).toEqual([[2, '1000'], [1, '500'], [1, String(Math.ceil(paygBilledMicros(X) / 10_000))]]);
      expect(items[2].price.custom_data).toEqual(items[0].price.custom_data);
      expect(await billing.handle(txnEvent('transaction.completed', posts))).toBe('done');
      expect(await grants(db, 'ws', P1)).toMatchObject({ seatMicros: 2 * SEAT_CREDIT_MICROS.person + SEAT_CREDIT_MICROS.agent });
    });

    it('PAYG with no seats still charges', async () => {
      const { db, billing, posts } = await setup();
      for (const m of ['p1', 'p2', 'b1']) await db.collection('seats').doc(`ws|${P1}|${m}`).update({ status: 'charged' });
      await db.collection('usage').doc(`ws_${P1}`).set({ paygMicros: 2_000_000 });
      expect(await billing.chargeSeats(IN_P2)).toBe(1);
      expect(posts[0].body.items.map((i: any) => [i.quantity, i.price.unit_price.amount])).toEqual([[1, String(Math.ceil(paygBilledMicros(2_000_000) / 10_000))]]);
    });

    it('a charge naming another workspace’s batch is ignored', async () => {
      const { db, billing, posts } = await setup();
      await billing.chargeSeats(IN_P2);
      expect(await billing.handle({ ...txnEvent('transaction.completed', posts), data: { ...txnEvent('transaction.completed', posts).data, subscription_id: 'sub_other' } })).toBe('ignored');
      expect(await seat(db, 'ws', P1, 'p1')).toMatchObject({ status: 'charging' });
    });

    it('a subscription event for a company pool never takes the workspace path', async () => {
      const { db, billing } = await setup();
      await db.collection('billing').doc('co').set({ kind: 'company', paddleSubscriptionId: 'sub_co' });
      await billing.handle({ event_id: 'evt_co', event_type: 'subscription.canceled', data: { id: 'sub_co', status: 'canceled', current_billing_period: { ends_at: '2027-03-15T00:00:00Z' } } });
      const co = (await db.collection('billing').doc('co').get()).data()!;
      expect(co.cancelAt).toBeUndefined();
      expect(co.goodStanding).toBeUndefined();
    });

    it('a declined card: no credit, up-front credit gone, workspace past_due; dunning recovery charges the seats and the next batch', async () => {
      const { db, billing, posts, net } = await setup();
      // The card fails the day before the next anniversary, so the sweep then is inside the 7 days before the workspace lapses.
      vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-03-14T00:00:00Z') });
      onTestFinished(() => {
        vi.useRealTimers();
      });
      await db.collection('wsGrants').doc(`ws|${P2}`).set({ provisionalMicros: SEAT_CREDIT_MICROS.person });
      await billing.chargeSeats(IN_P2);
      expect(await billing.handle(txnEvent('transaction.payment_failed', posts))).toBe('done');
      expect(await seat(db, 'ws', P1, 'p1')).toMatchObject({ status: 'failed' });
      expect((await grants(db, 'ws', P1)).seatMicros).toBeUndefined();
      expect((await grants(db, 'ws', P2)).provisionalMicros).toBe(0);
      expect(await ws(db)).toMatchObject({ status: 'past_due', goodStanding: false, failedAt: expect.any(String) });
      // The subscription itself turning active doesn't clear a failed seat charge.
      await billing.handle({ event_id: 'evt_sub_active', event_type: 'subscription.updated', data: { id: 'sub_1', status: 'active' } });
      expect((await ws(db)).status).toBe('past_due');
      const calls = net.calls;
      await db.collection('seats').doc(`ws|${P2}|p1`).set({ wsId: 'ws', period: P2, memberId: 'p1', kind: 'person', status: 'pending', provisional: 0 });
      expect(await billing.chargeSeats(new Date('2027-03-16T00:00:00Z'))).toBe(0);
      expect(net.calls).toBe(calls);
      // Paddle's dunning retry of the same transaction goes through.
      expect(await billing.handle(txnEvent('transaction.completed', posts))).toBe('done');
      expect(await seat(db, 'ws', P1, 'p1')).toMatchObject({ status: 'charged' });
      expect(await ws(db)).toMatchObject({ status: 'active', goodStanding: true });
      expect((await ws(db)).failedAt).toBeUndefined();
      expect(await billing.chargeSeats(new Date('2027-03-16T00:00:00Z'))).toBe(1);
    });

    it('a refund takes the seat credit back', async () => {
      const { db, billing, posts } = await setup();
      await billing.chargeSeats(IN_P2);
      await billing.handle(txnEvent('transaction.completed', posts));
      const refund = { event_id: 'evt_adj', event_type: 'adjustment.created', data: { id: 'adj_1', transaction_id: 'txn_1', status: 'approved', action: 'refund', totals: { subtotal: '2500' } } };
      expect(await billing.handle(refund)).toBe('done');
      expect(await billing.handle({ ...refund, event_id: 'evt_adj_updated', event_type: 'adjustment.updated' })).toBe('ignored');
      expect((await grants(db, 'ws', P1)).seatMicros).toBe(0);
      expect(await seat(db, 'ws', P1, 'p2')).toMatchObject({ status: 'refunded' });
    });

    it('annual seats charge and refund at the annual rate', async () => {
      const { db, billing, posts } = await setup({ interval: 'year' });
      expect(await billing.chargeSeats(IN_P2)).toBe(1);
      expect(posts[0].body.items.map((i: any) => [i.quantity, i.price.unit_price.amount])).toEqual([[2, '800'], [1, '400']]);
      await billing.handle(txnEvent('transaction.completed', posts));
      const refund = { event_id: 'evt_adj', event_type: 'adjustment.created', data: { id: 'adj_1', transaction_id: 'txn_1', status: 'approved', action: 'refund', totals: { subtotal: '2000' } } };
      expect(await billing.handle(refund)).toBe('done');
      expect((await grants(db, 'ws', P1)).seatMicros).toBe(0);
      expect(await seat(db, 'ws', P1, 'p2')).toMatchObject({ status: 'refunded' });
    });

    const sub = (id: string, data: Record<string, unknown>, event_type = 'subscription.updated') =>
      ({ event_id: id, event_type, data: { id: 'sub_1', status: 'active', ...data } });
    const yearly = (person: number, agent: number, extra: Record<string, unknown> = {}) =>
      sub(`evt_y_${person}_${agent}_${JSON.stringify(extra)}`, { billing_cycle: { interval: 'year', frequency: 1 }, items: [{ price: { id: 'pri_yp' }, quantity: person }, { price: { id: 'pri_ya' }, quantity: agent }], ...extra });

    it('the webhook sets interval and prepaid from item quantities only', async () => {
      const { db, billing } = await setup();
      expect(await billing.handle(yearly(1, 0, { custom_data: { prepaid: { person: 99, agent: 99 } } }))).toBe('done');
      expect(await ws(db)).toMatchObject({ interval: 'year', prepaid: { person: 1, agent: 0 } });
      await billing.handle(sub('evt_m', { billing_cycle: { interval: 'month', frequency: 1 } }));
      expect((await ws(db)).interval).toBe('month');
      expect((await ws(db)).prepaid).toBeUndefined();
    });

    it('prepaid seats are not billed but get credit every month; extra seats bill at 800/400', async () => {
      const { db, billing, posts } = await setup();
      await billing.handle(yearly(1, 0));
      expect(await billing.chargeSeats(IN_P2)).toBe(1);
      expect(posts[0].body.items.map((i: any) => [i.quantity, i.price.unit_price.amount])).toEqual([[1, '800'], [1, '400']]);
      await billing.handle(txnEvent('transaction.completed', posts));
      expect((await grants(db, 'ws', P1)).seatMicros).toBe(2 * SEAT_CREDIT_MICROS.person + SEAT_CREDIT_MICROS.agent);
      // Next month only the prepaid seat is active: no charge, credit still granted.
      await db.collection('seats').doc(`ws|${P2}|p1`).set({ wsId: 'ws', period: P2, memberId: 'p1', kind: 'person', status: 'pending', provisional: 0 });
      expect(await billing.chargeSeats(new Date('2027-03-20T00:00:00Z'))).toBe(1);
      expect(posts).toHaveLength(1);
      expect(await seat(db, 'ws', P2, 'p1')).toMatchObject({ status: 'charged' });
      expect((await grants(db, 'ws', P2)).seatMicros).toBe(SEAT_CREDIT_MICROS.person);
    });

    it('an all-prepaid batch settles with no Paddle call', async () => {
      const { db, billing, net } = await setup();
      await billing.handle(yearly(5, 5));
      expect(await billing.chargeSeats(IN_P2)).toBe(1);
      expect(net.calls).toBe(0);
      expect(await seat(db, 'ws', P1, 'b1')).toMatchObject({ status: 'charged' });
      expect((await grants(db, 'ws', P1)).seatMicros).toBe(2 * SEAT_CREDIT_MICROS.person + SEAT_CREDIT_MICROS.agent);
    });

    it('past_due drops prepaid; cancel drops prepaid and interval', async () => {
      const { db, billing } = await setup();
      await billing.handle(yearly(5, 5));
      await billing.handle(sub('evt_pd', { status: 'past_due' }));
      expect((await ws(db)).prepaid).toBeUndefined();
      expect((await ws(db)).interval).toBe('year');
      await billing.handle(sub('evt_cx', { status: 'canceled', current_billing_period: null }, 'subscription.canceled'));
      const b = await ws(db);
      expect([b.prepaid, b.interval]).toEqual([undefined, undefined]);
    });

    it('a refund of the Usage line leaves seat credit; seats go after it', async () => {
      const { db, billing, posts } = await setup();
      await db.collection('usage').doc(`ws_${P1}`).set({ paygMicros: 2_000_000 });
      await billing.chargeSeats(IN_P2);
      await billing.handle(txnEvent('transaction.completed', posts));
      const usageCents = Math.ceil(paygBilledMicros(2_000_000) / 10_000);
      const refund = (id: string, subtotal: number) => ({ event_id: `evt_${id}`, event_type: 'adjustment.created', data: { id, transaction_id: 'txn_1', status: 'approved', action: 'refund', totals: { subtotal: String(subtotal) } } });
      expect(await billing.handle(refund('adj_u', usageCents))).toBe('done');
      expect((await grants(db, 'ws', P1)).seatMicros).toBe(2 * SEAT_CREDIT_MICROS.person + SEAT_CREDIT_MICROS.agent);
      expect(await seat(db, 'ws', P1, 'p2')).toMatchObject({ status: 'charged' });
      expect(await billing.handle(refund('adj_s', 2500))).toBe('done');
      expect((await grants(db, 'ws', P1)).seatMicros).toBe(0);
    });

    it('7 days after a failed charge nothing fixed, the workspace goes free and its top-up freezes, once', async () => {
      const { db, billing, posts, net } = await setup({ topupMicros: 5, frozenTopupMicros: 2 });
      vi.useFakeTimers({ toFake: ['Date'], now: LATER });
      onTestFinished(() => {
        vi.useRealTimers();
      });
      await billing.chargeSeats(IN_P2);
      await billing.handle(txnEvent('transaction.payment_failed', posts));
      const failedAt = Date.parse((await ws(db)).failedAt);
      await billing.chargeSeats(new Date(failedAt + 7 * DAY - 1));
      expect((await ws(db)).plan).toBe('paid');
      await billing.chargeSeats(new Date(failedAt + 7 * DAY));
      const b = await ws(db);
      expect(b).toMatchObject({ plan: 'free', topupMicros: 0, frozenTopupMicros: 7 });
      expect([b.status, b.failedAt, b.goodStanding]).toEqual([undefined, undefined, undefined]);
      expect(await seat(db, 'ws', P1, 'p1')).toMatchObject({ status: 'failed' });
      // pending decision (a): the lapse cancels the Paddle subscription.
      expect(posts.at(-1).url).toMatch(/\/subscriptions\/sub_1\/cancel$/);
      const calls = net.calls;
      await billing.chargeSeats(new Date(failedAt + 40 * DAY));
      expect(await ws(db)).toEqual(b);
      expect(net.calls).toBe(calls);
    });

    it('a charge that goes through within the 7 days keeps the workspace paid', async () => {
      const { db, billing, posts } = await setup();
      vi.useFakeTimers({ toFake: ['Date'], now: LATER });
      onTestFinished(() => {
        vi.useRealTimers();
      });
      await billing.chargeSeats(IN_P2);
      await billing.handle(txnEvent('transaction.payment_failed', posts));
      vi.setSystemTime(LATER.getTime() + 6 * DAY);
      await billing.handle(txnEvent('transaction.completed', posts));
      await billing.chargeSeats(new Date(LATER.getTime() + 8 * DAY));
      expect(await ws(db)).toMatchObject({ plan: 'paid', status: 'active', goodStanding: true });
    });

    it('a Paddle-side cancel blocks spend now, charges nothing before period end, and goes free then', async () => {
      const { db, billing, net, posts } = await setup({ topupMicros: 5 });
      vi.useFakeTimers({ toFake: ['Date'], now: IN_P2 });
      onTestFinished(() => {
        vi.useRealTimers();
      });
      expect(await billing.store.wsBlocked('ws', IN_P2)).toBe(false);
      const cancel = { event_id: 'evt_cancel', event_type: 'subscription.canceled', data: { id: 'sub_1', status: 'canceled', current_billing_period: null } };
      expect(await billing.handle(cancel)).toBe('done');
      expect(await ws(db)).toMatchObject({ plan: 'paid', status: 'active', goodStanding: false, cancelAt: '2027-03-15T00:00:00.000Z' });
      expect(await billing.store.wsBlocked('ws', IN_P2)).toBe(true);
      expect(await billing.chargeSeats(IN_P2)).toBe(0);
      expect(net.calls).toBe(0);
      await billing.chargeSeats(new Date(Date.parse('2027-03-15T00:00:00Z') - 1));
      expect((await ws(db)).plan).toBe('paid');
      await billing.chargeSeats(new Date('2027-03-15T00:00:00Z'));
      expect(await ws(db)).toMatchObject({ plan: 'free', topupMicros: 0, frozenTopupMicros: 5 });
      // No seats this period, so no final charge; Paddle already cancelled it, so no cancel POST.
      expect(posts).toEqual([]);
    });
  });
});
