import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { Server } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createApp, createHub } from '../src/app.js';
import { buildServer } from '../src/mcp/server.js';
import { MemoryFileStore } from '../src/files/store.js';
import { Billing } from '../src/billing/billing.js';
import type { Database } from '../src/db/types.js';
import type { AgentRecord } from '../src/registry/types.js';
import type { HubService } from '../src/hub/hubService.js';
import { crew, freePort, newAgentOverHttp, testConfig, testDb, testPerson } from './helpers.js';
import { dmKey } from '../src/chat/chat.js';
import { periodOf, periodOfWs } from '../src/billing/store.js';
import { LlmMeter } from '../src/llm/llm.js';

// Pricing PR 5: cancel, lapse to free, read-only past FREE_MEMBERS (8).

const ANCHOR = '2027-01-15T00:00:00.000Z';
const P2 = '2027-02-15';
const IN_P2 = new Date('2027-02-20T00:00:00Z');
const END = new Date('2027-03-15T00:00:00Z');
const DAY = 86_400_000;
const CLOUD = { model: 'gemini-4-argon', project: 'proj', location: 'global', prices: { input: 2, output: 12 } };

const paid = (db: Database, wsId: string, extra: Record<string, unknown> = {}) =>
  db.collection('billing').doc(wsId).set({ kind: 'workspace', plan: 'paid', anchorAt: ANCHOR, status: 'active', goodStanding: true, paddleSubscriptionId: 'sub_1', ...extra });
const lapsed = (db: Database, wsId: string) => db.collection('billing').doc(wsId).set({ kind: 'workspace', plan: 'free', anchorAt: ANCHOR, lapsedAt: ANCHOR });
/** Owner + 4 bots on Free, then 5 more while paid: 10 members. */
async function six(hub: HubService, db: Database) {
  const c = await crew(hub.registry, 'team', ['b1', 'b2', 'b3', 'b4']);
  await paid(db, c.workspace.id);
  for (const name of ['b5', 'b6', 'b7', 'b8', 'b9']) {
    const { agent } = await hub.registry.createBot(c.owner, { name });
    await hub.registry.addToWorkspace(c.owner, c.workspace.id, agent.id);
    c.members.push(agent);
  }
  return c;
}
const fakeClock = (now: Date) => {
  vi.useFakeTimers({ toFake: ['Date'], now });
  onTestFinished(() => {
    vi.useRealTimers();
  });
};

describe('cancel and lapse', () => {
  /** A fake Paddle: /charge answers `net.charge`, /cancel answers `net.cancel`. */
  async function setup(extra: Record<string, unknown> = {}) {
    const db = testDb();
    const posts: { url: string; body: any }[] = [];
    const net = { charge: 201, cancel: 200 };
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        posts.push({ url, body });
        return new Response('{}', { status: url.endsWith('/charge') ? net.charge : url.endsWith('/cancel') ? net.cancel : 200 });
      }
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    }) as typeof fetch;
    const billing = new Billing(db, { apiKey: 'pdl_sdbx_key', webhookSecret: 'whsec', environment: 'sandbox', prices: {}, fetchImpl } as any);
    await paid(db, 'ws', extra);
    for (const m of ['p1', 'p2']) await db.collection('seats').doc(`ws|${P2}|${m}`).set({ wsId: 'ws', period: P2, memberId: m, kind: 'person', status: 'pending', provisional: 0 });
    const ws = async () => (await db.collection('billing').doc('ws').get()).data()!;
    const urls = () => posts.map((p) => p.url.replace('https://sandbox-api.paddle.com', ''));
    return { db, billing, net, posts, ws, urls };
  }
  const paddleCancel = { event_id: 'evt_cancel', event_type: 'subscription.canceled', data: { id: 'sub_1', status: 'canceled', current_billing_period: null } };

  it.each([
    [201, 'goes through'],
    [422, 'is refused'],
  ])('Paddle-side cancel: the final period is charged once at cancelAt and the workspace goes free whether the charge %s', async (status) => {
    const { billing, net, ws, urls } = await setup();
    fakeClock(IN_P2);
    await billing.handle(paddleCancel);
    net.charge = status;
    await billing.chargeSeats(END);
    // pending decision (b): one final in-arrears charge; Paddle already cancelled, so no cancel POST.
    expect(urls()).toEqual(['/subscriptions/sub_1/charge']);
    expect(await ws()).toMatchObject({ plan: 'free', lapsedAt: END.toISOString() });
    await billing.chargeSeats(new Date(END.getTime() + DAY));
    expect(urls()).toHaveLength(1);
  });

  it('hub-side cancel: runs to period end, a failed final charge holds the lapse, a paid one lapses', async () => {
    const { billing, net, posts, ws, urls } = await setup();
    expect(await billing.store.cancelWorkspace('ws', IN_P2)).toBe(END.toISOString());
    expect(await billing.store.cancelWorkspace('ws', IN_P2)).toBeUndefined();
    expect(await ws()).toMatchObject({ plan: 'paid', status: 'cancelling', goodStanding: true, cancelAt: END.toISOString() });
    net.charge = 500;
    await billing.chargeSeats(END);
    expect((await ws()).plan).toBe('paid');
    expect(urls()).toEqual(['/subscriptions/sub_1/charge']);
    net.charge = 201;
    fakeClock(new Date(END.getTime() + 2 * 60 * 60_000));
    await billing.chargeSeats(new Date(END.getTime() + 2 * 60 * 60_000));
    expect(posts.filter((p) => p.url.endsWith('/charge')).length).toBeGreaterThanOrEqual(1);
    // The sent batch lets the next sweep lapse it.
    await billing.chargeSeats(new Date(END.getTime() + 3 * 60 * 60_000));
    expect(await ws()).toMatchObject({ plan: 'free' });
    expect(urls().at(-1)).toBe('/subscriptions/sub_1/cancel');
  });

  it('hub-side cancel then a failed payment still cancels at Paddle', async () => {
    const { billing, ws, urls } = await setup();
    await billing.store.cancelWorkspace('ws', IN_P2);
    fakeClock(IN_P2);
    await billing.handle({ event_id: 'evt_pd', event_type: 'subscription.past_due', data: { id: 'sub_1', status: 'past_due', current_billing_period: null } });
    const late = new Date(IN_P2.getTime() + 8 * DAY);
    fakeClock(late);
    await billing.chargeSeats(late);
    expect(await ws()).toMatchObject({ plan: 'free' });
    expect(urls()).toContain('/subscriptions/sub_1/cancel');
    expect((await ws()).cancelSubId).toBeUndefined();
  });

  it('hub-side cancel, then a failed payment that goes through: unblocked, still ending at cancelAt', async () => {
    const { db, billing, net, ws, urls } = await setup();
    await billing.store.cancelWorkspace('ws', IN_P2);
    fakeClock(IN_P2);
    const sub = (id: string, status: string) => billing.handle({ event_id: id, event_type: 'subscription.updated', data: { id: 'sub_1', status, current_billing_period: null } });
    const recovered = { plan: 'paid', status: 'cancelling', goodStanding: true, cancelAt: END.toISOString() };
    await sub('evt_pd', 'past_due');
    expect(await ws()).toMatchObject({ status: 'past_due', goodStanding: false });
    await sub('evt_ok', 'active');
    expect(await ws()).toMatchObject(recovered);
    expect((await ws()).failedAt).toBeUndefined();
    // The same through a seat charge's outcome.
    await db.collection('seatBatches').doc(`ws|${P2}`).set({ batchId: 'b1' });
    const seatOutcome = (o: 'failed' | 'completed') => billing.store.handleSeatEvent(`evt_${o}`, o, 'ws', P2, 'b1', o, 'txn_1', IN_P2.toISOString());
    await seatOutcome('failed');
    expect((await ws()).status).toBe('past_due');
    await seatOutcome('completed');
    expect(await ws()).toMatchObject(recovered);
    await db.collection('seatBatches').doc(`ws|${P2}`).delete();
    // So it isn't lapsed early, and its final period is charged.
    net.charge = 201;
    await billing.chargeSeats(new Date(IN_P2.getTime() + 8 * DAY));
    expect((await ws()).plan).toBe('paid');
    await billing.chargeSeats(END);
    expect(urls()).toEqual(['/subscriptions/sub_1/charge', '/subscriptions/sub_1/cancel']);
    expect((await ws()).plan).toBe('free');
  });

  it('a cancelled plan whose payment goes through mid-sweep is not lapsed before cancelAt', async () => {
    const { db, billing, ws } = await setup({ status: 'past_due', goodStanding: false, failedAt: '2027-02-16T00:00:00.000Z', cancelAt: END.toISOString() });
    const now = new Date('2027-02-24T00:00:00Z');
    const run = db.runTransaction.bind(db);
    // The payment lands after the sweep's scan, before its transaction.
    const spy = vi.spyOn(db, 'runTransaction').mockImplementationOnce(async (fn) => {
      await billing.handle({ event_id: 'evt_ok', event_type: 'subscription.updated', data: { id: 'sub_1', status: 'active', current_billing_period: null } });
      return run(fn);
    });
    expect(await billing.store.lapseWorkspaces(now)).toEqual([]);
    expect(spy).toHaveBeenCalled();
    expect(await ws()).toMatchObject({ plan: 'paid', status: 'cancelling', goodStanding: true, cancelAt: END.toISOString() });
  });

  it.each([
    [404, 'is final'],
    [500, 'is retried next sweep'],
  ])('a failed Paddle cancel: %i %s', async (status) => {
    const { billing, net, ws, urls } = await setup();
    await billing.store.cancelWorkspace('ws', IN_P2);
    const sweep = (h: number) => billing.chargeSeats(new Date(END.getTime() + h * 60 * 60_000));
    // The final batch goes out and the workspace lapses in the same sweep at cancelAt.
    net.cancel = status;
    await sweep(0);
    const cancels = () => urls().filter((u) => u.endsWith('/cancel')).length;
    expect(await ws()).toMatchObject({ plan: 'free' });
    expect(cancels()).toBe(1);
    expect((await ws()).cancelSubId).toBe(status === 500 ? 'sub_1' : undefined);
    net.cancel = 200;
    await sweep(1);
    expect(cancels()).toBe(status === 500 ? 2 : 1);
    expect((await ws()).cancelSubId).toBeUndefined();
  });

  it('a seat event after a lapse or a Paddle-side cancel leaves plan and standing alone', async () => {
    const { billing, ws } = await setup();
    fakeClock(IN_P2);
    await billing.handle(paddleCancel);
    const ev = (id: string, type: string) => ({
      event_id: id,
      event_type: type,
      data: { id: `txn_${id}`, subscription_id: 'sub_1', status: type.split('.')[1], items: [{ quantity: 1, price: { custom_data: { kind: 'seats', wsId: 'ws', period: P2, batchId: 'b' } } }] },
    });
    await billing.handle(ev('e1', 'transaction.completed'));
    expect(await ws()).toMatchObject({ plan: 'paid', goodStanding: false });
    await billing.chargeSeats(END);
    const before = await ws();
    await billing.handle(ev('e2', 'transaction.payment_failed'));
    expect(await ws()).toEqual(before);
  });
});

describe('read-only after a lapse with more than 8 members', () => {
  async function setup() {
    const db = testDb();
    const hub = createHub({ db, config: testConfig({ cloudAgents: CLOUD }), fileStore: new MemoryFileStore() });
    const c = await six(hub, db);
    await lapsed(db, c.workspace.id);
    return { db, hub, ...c };
  }
  const mcp = async (hub: HubService, agent: AgentRecord) => {
    const server = buildServer(hub, agent);
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: 'test', version: '0' });
    await client.connect(clientSide);
    return async (name: string, args: Record<string, unknown>) => {
      const r = await client.callTool({ name, arguments: args });
      return { error: !!r.isError, text: JSON.stringify(r.content) };
    };
  };

  it('blocks channel edits, posts and spend; leaving and removals pass; at 8 members it writes again', async () => {
    const { hub, owner, workspace, channel, members } = await setup();
    const call = await mcp(hub, owner);
    for (const [name, args] of [
      ['update_channel', { channel: channel.id, context: 'v2' }],
      ['create_channel', { workspace: workspace.id, name: 'new' }],
    ] as const) {
      const r = await call(name, args);
      expect(r.error, name).toBe(true);
      expect(r.text).toMatch(/read-only/);
    }
    await expect(hub.send(owner, { channel: channel.id }, [{ text: 'hi' }])).rejects.toThrow(/read-only/);
    expect(await hub.llm.store.readOnly!(workspace.id)).toBe(true);

    expect((await (await mcp(hub, members[0]!))('leave_workspace', { workspace: workspace.id })).error).toBe(false);
    // 9 members now (owner + 8 bots): still read-only until one more goes.
    await expect(hub.send(owner, { channel: channel.id }, [{ text: 'hi' }])).rejects.toThrow(/read-only/);
    await hub.registry.removeFromWorkspace(owner, workspace.id, members[1]!.id);
    await hub.send(owner, { channel: channel.id }, [{ text: 'hi' }]);
    expect((await call('update_channel', { channel: channel.id, context: 'v2' })).error).toBe(false);
    expect(await hub.llm.store.readOnly!(workspace.id)).toBe(false);
  });

  it('the owner can still hand it over; other workspace edits stay blocked', async () => {
    const { hub, owner, workspace, members } = await setup();
    const call = await mcp(hub, owner);
    // A bot can't take it, but the refusal comes from transfer itself, past the read-only gate.
    const t = await call('manage_workspace', { workspace: workspace.id, transferTo: members[0]!.id });
    expect(t.text).not.toMatch(/read-only/);
    expect(t.text).toMatch(/not another person/);
    const r = await call('manage_workspace', { workspace: workspace.id, transferTo: members[0]!.id, name: 'x' });
    expect(r.text).toMatch(/read-only/);
  });

  it('a system post still lands', async () => {
    const { hub, owner, channel } = await setup();
    await hub.chat.post(owner, { channelId: channel.id }, { parts: [{ text: 'reminder' }], meta: { system: true } } as any);
  });
});

describe('over REST', () => {
  async function setup() {
    const port = await freePort();
    const hubUrl = `http://127.0.0.1:${port}`;
    const db = testDb();
    const { app, hub } = createApp({ db, config: testConfig({ port, publicUrl: hubUrl, cloudAgents: CLOUD }), fileStore: new MemoryFileStore() });
    const server = await new Promise<Server>((resolve) => {
      const s = app.listen(port, '127.0.0.1', () => resolve(s));
    });
    onTestFinished(() => new Promise<void>((r) => server.close(() => r())));
    const a = await newAgentOverHttp(hubUrl, { name: 'bot-a' });
    const wsId = a.owner.workspaceId;
    const owner = (await hub.registry.get(a.owner.id))!;
    await hub.registry.addToWorkspace(owner, wsId, a.agent.id).catch(() => undefined);
    await paid(db, wsId);
    const extra = [];
    for (const n of ['b2', 'b3', 'b4', 'b5', 'b6', 'b7', 'b8']) {
      const { agent } = await hub.registry.createBot(owner, { name: n });
      await hub.registry.addToWorkspace(owner, wsId, agent.id);
      extra.push(agent);
    }
    const call = async (token: string, method: string, path: string, body?: unknown) => {
      const res = await fetch(`${hubUrl}${path}`, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, any> };
    };
    return { db, hub, a, wsId, extra, call };
  }

  it('a read-only workspace refuses a note but lets an owner remove a member', async () => {
    const { db, a, wsId, extra, call } = await setup();
    const n1 = await call(a.token, 'POST', `/workspaces/${wsId}/notes`, { text: 'n1', canvas: { x: 0, y: 0, w: 200, h: 200 } });
    expect(n1.status, JSON.stringify(n1.json)).toBeLessThan(300);
    await lapsed(db, wsId);
    const r = await call(a.token, 'POST', `/workspaces/${wsId}/notes`, { text: 'n2', canvas: { x: 0, y: 0, w: 200, h: 200 } });
    expect(r.status).toBe(403);
    expect(r.json.error).toMatch(/read-only/);
    expect((await call(a.owner.token, 'DELETE', `/workspaces/${wsId}/members/${extra[0]!.id}`)).status).toBeLessThan(300);
    const t = await call(a.owner.token, 'POST', `/workspaces/${wsId}/transfer`, { agent: extra[1]!.id });
    expect(t.json.error).not.toMatch(/read-only/);
    expect(t.json.error).toMatch(/not another person/);
  });

  it('cancel: owner only, once', async () => {
    const { db, a, wsId, call } = await setup();
    await db.collection('billing').doc(wsId).set({ kind: 'workspace', plan: 'free', anchorAt: ANCHOR });
    expect((await call(a.owner.token, 'POST', `/workspaces/${wsId}/cancel`)).status).toBe(409);
    await paid(db, wsId, { anchorAt: '2026-01-01T00:00:00.000Z' });
    expect((await call(a.token, 'POST', `/workspaces/${wsId}/cancel`)).status).toBe(403);
    const ok = await call(a.owner.token, 'POST', `/workspaces/${wsId}/cancel`);
    expect(ok.json).toEqual({ ok: true, cancelAt: expect.any(String) });
    expect((await call(a.owner.token, 'POST', `/workspaces/${wsId}/cancel`)).status).toBe(409);
  });
});

describe('workspace top-ups (§6)', () => {
  const store = (db: Database) => new Billing(db, { apiKey: 'k', webhookSecret: 'w', environment: 'sandbox', prices: {} } as any).store;
  const doc = async (db: Database, id: string) => (await db.collection('billing').doc(id).get()).data() as any;

  it('a paid workspace spends its top-up past the cap; a refund after spending claws back only what is left', async () => {
    const db = testDb();
    const s = store(db);
    await paid(db, 'ws');
    await s.handleTopupTransaction('e1', 'transaction.completed', 'ws', 'txn_1', 10_000_000, ANCHOR);
    expect(await doc(db, 'ws')).toMatchObject({ kind: 'workspace', plan: 'paid', topupMicros: 10_000_000 });
    expect((await doc(db, 'ws')).extraMicros).toBeUndefined();
    await s.spendWs('ws', 7_000_000, IN_P2); // no grants: all of it comes out of the top-up
    expect((await doc(db, 'ws')).topupMicros).toBe(3_000_000);
    await s.handleAdjustmentEvent('a1', 'adjustment.updated', 'ws', 'adj_1', 'txn_1', 'approved', 'refund', 10_000_000, ANCHOR);
    expect((await doc(db, 'ws')).topupMicros).toBe(0);
    // The same adjustment again changes nothing.
    await s.handleAdjustmentEvent('a2', 'adjustment.updated', 'ws', 'adj_1', 'txn_1', 'approved', 'refund', 10_000_000, ANCHOR);
    expect((await doc(db, 'ws')).topupMicros).toBe(0);
  });

  it('a top-up bought on Free spends past its monthly credits', async () => {
    const db = testDb();
    const s = store(db);
    await lapsed(db, 'ws');
    await s.handleTopupTransaction('e1', 'transaction.completed', 'ws', 'txn_1', 5_000_000, ANCHOR);
    expect(await doc(db, 'ws')).toMatchObject({ plan: 'free', topupMicros: 5_000_000 });
    expect((await doc(db, 'ws')).frozenTopupMicros).toBeUndefined();
    expect(await s.wsBlocked('ws', IN_P2)).toBe(false);
    await s.handleAdjustmentEvent('a1', 'adjustment.updated', 'ws', 'adj_1', 'txn_1', 'approved', 'refund', 5_000_000, ANCHOR);
    expect((await doc(db, 'ws')).topupMicros).toBe(0);
  });

  it('a refund takes from the balance its top-up is in: frozen if bought before the lapse, else live', async () => {
    const db = testDb();
    const s = store(db);
    await db.collection('billing').doc('ws').set({ kind: 'workspace', plan: 'paid', anchorAt: ANCHOR, status: 'active', goodStanding: true });
    await s.handleTopupTransaction('e1', 'transaction.completed', 'ws', 'txn_1', 10_000_000, '2027-01-20T00:00:00.000Z');
    // It lapses (as lapseWorkspaces does): the paid top-up freezes.
    await db.collection('billing').doc('ws').set({ plan: 'free', topupMicros: 0, frozenTopupMicros: 10_000_000, frozenAt: '2027-02-15T00:00:00.000Z', lapsedAt: '2027-02-15T00:00:00.000Z' }, { merge: true });
    await s.handleTopupTransaction('e2', 'transaction.completed', 'ws', 'txn_2', 5_000_000, '2027-02-20T00:00:00.000Z');
    await s.handleAdjustmentEvent('a1', 'adjustment.updated', 'ws', 'adj_1', 'txn_1', 'approved', 'refund', 10_000_000, '2027-02-21T00:00:00.000Z');
    expect(await doc(db, 'ws')).toMatchObject({ topupMicros: 5_000_000, frozenTopupMicros: 0 });
    await s.handleAdjustmentEvent('a2', 'adjustment.updated', 'ws', 'adj_2', 'txn_2', 'approved', 'refund', 5_000_000, '2027-02-21T00:00:00.000Z');
    expect(await doc(db, 'ws')).toMatchObject({ topupMicros: 0, frozenTopupMicros: 0 });
  });

  it('a workspace with no billing record yet gets its top-up as its own, and a kindless record becomes a workspace', async () => {
    const db = testDb();
    const s = store(db);
    await s.handleTopupTransaction('e1', 'transaction.completed', 'ws-new', 'txn_1', 5_000_000, ANCHOR);
    expect(await doc(db, 'ws-new')).toMatchObject({ kind: 'workspace', topupMicros: 5_000_000 });
    expect((await doc(db, 'ws-new')).extraMicros).toBeUndefined();
    await db.collection('billing').doc('ws-old').set({ plan: 'free', extraMicros: 1 });
    await s.handleTopupTransaction('e2', 'transaction.completed', 'ws-old', 'txn_2', 5_000_000, ANCHOR);
    expect(await doc(db, 'ws-old')).toMatchObject({ kind: 'workspace', topupMicros: 5_000_000, extraMicros: 1 });
  });
});

describe('DMs (§9)', () => {
  const grant = (db: Database, wsId: string, p = periodOf()) => db.collection('wsGrants').doc(`${wsId}|${p}`).set({ freeMicros: 1_000_000_000 });
  const wsUsed = async (db: Database, wsId: string, p = periodOf()) => ((await db.collection('usage').doc(`${wsId}_${p}`).get()).data()?.micros as number | undefined) ?? 0;
  const seatsOf = async (db: Database, wsId: string, memberId: string) => (await db.collection('seats').where('wsId', '==', wsId).where('memberId', '==', memberId).get()).docs;
  function hub() {
    const db = testDb();
    let calls = 0;
    const cloudFetch = (async () => {
      calls++;
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'On it.' }] } }], usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 100 } }));
    }) as unknown as typeof fetch;
    const h = createHub({ db, config: testConfig({ cloudAgents: CLOUD }), cloudFetch, cloudToken: async () => 'ya29.test', fileStore: new MemoryFileStore() });
    return { h, db, calls: () => calls };
  }
  /** A person with a workspace and a hosted agent in it. */
  async function setup(h: HubService, db: Database) {
    let person = await testPerson(h.registry, 'Dana');
    const ws = await h.registry.createWorkspace(person, 'a');
    person = (await h.registry.get(person.id))!;
    const ch = await h.registry.createChannel(person, ws.id, 'one');
    person = (await h.registry.get(person.id))!;
    const agent = await h.createCloudAgent(person, { name: 'Helper', workspaceId: ws.id, channelId: ch.id });
    await grant(db, ws.id);
    return { person: (await h.registry.get(person.id))!, ws, agent };
  }
  const conv = async (db: Database, a: string, b: string) => (await db.collection('conversations').doc(dmKey(a, b)).get()).data() as any;
  const texts = async (h: HubService, a: string, b: string) => (await h.chat.store.page(dmKey(a, b), 20)).map((m) => JSON.stringify(m.parts));

  it('a hosted agent and a seated person share a workspace → that workspace pays and seats activate there', async () => {
    const { h, db, calls } = hub();
    const { person, ws, agent } = await setup(h, db);
    await paid(db, ws.id);
    const p = periodOfWs({ plan: 'paid', anchorAt: ANCHOR });
    await grant(db, ws.id, p);
    await h.send(person, { to: agent.id }, [{ text: 'hi' }]);
    await h.wakeService.idle();
    expect((await conv(db, person.id, agent.id)).billingWsId).toBe(ws.id);
    await expect.poll(() => wsUsed(db, ws.id, p)).toBeGreaterThan(0);
    expect(calls()).toBeGreaterThan(0);
    expect(await h.llm.used(person.id)).toBe(0);
    expect(await seatsOf(db, ws.id, person.id)).toHaveLength(1);
  });

  it('no shared workspace → silent, $0, and a card asking to add the agent to one', async () => {
    const { h, db, calls } = hub();
    const person = await testPerson(h.registry, 'Eli');
    const agent = await h.createCloudAgent(person, { name: 'Quiet' });
    await h.send(person, { to: agent.id }, [{ text: 'hello?' }]);
    await h.wakeService.idle();
    expect(calls()).toBe(0);
    expect((await conv(db, person.id, agent.id)).billingWsId).toBeUndefined();
    expect((await texts(h, person.id, agent.id)).filter((t) => /add me to a workspace/i.test(t))).toHaveLength(1);
  });

  it('a public guest shares the workspace but holds no seat → silent, nothing billed', async () => {
    const { h, db, calls } = hub();
    const { ws, agent } = await setup(h, db);
    const guest = await testPerson(h.registry, 'Guest');
    await db.collection('workspaces').doc(ws.id).update({ public: true });
    await db.collection('agents').doc(agent.id).update({ public: true });
    // ponytail: joining a public workspace is off under the gate; a guest who joined before it still holds membership.
    await db.collection('agents').doc(guest.id).update({ workspaces: [ws.id] });
    await h.send((await h.registry.get(guest.id))!, { to: agent.id }, [{ text: 'free lunch?' }]);
    await h.wakeService.idle();
    expect(calls()).toBe(0);
    expect(await wsUsed(db, ws.id)).toBe(0);
    expect((await conv(db, guest.id, agent.id)).billingWsId).toBeUndefined();
  });

  it('re-validated on every message: once the agent leaves the workspace the DM stops billing it', async () => {
    const { h, db, calls } = hub();
    const { person, ws, agent } = await setup(h, db);
    await h.send(person, { to: agent.id }, [{ text: 'hi' }]);
    await h.wakeService.idle();
    await expect.poll(() => wsUsed(db, ws.id)).toBeGreaterThan(0);
    const [before, used] = [calls(), await wsUsed(db, ws.id)];
    await h.registry.removeFromWorkspace(person, ws.id, agent.id);
    await h.send((await h.registry.get(person.id))!, { to: agent.id }, [{ text: 'still there?' }]);
    await h.wakeService.idle();
    expect((await conv(db, person.id, agent.id)).billingWsId).toBeUndefined();
    expect(calls()).toBe(before);
    expect(await wsUsed(db, ws.id)).toBe(used);
  });

  it('people-only and self-hosted DMs bill nothing, even when tagged by hand', async () => {
    const { h, db } = hub();
    const { owner, workspace, members } = await crew(h.registry, 'team', ['bot']);
    await paid(db, workspace.id);
    await h.send(owner, { to: members[0]!.id }, [{ text: 'hi' }]);
    await db.collection('conversations').doc(dmKey(owner.id, members[0]!.id)).set({ billingWsId: workspace.id }, { merge: true });
    await h.send(owner, { to: members[0]!.id }, [{ text: 'again' }]);
    expect((await conv(db, owner.id, members[0]!.id)).billingWsId).toBeUndefined();
    expect(await seatsOf(db, workspace.id, owner.id)).toHaveLength(0);
  });

});

describe('closed turns', () => {
  it('a call racing the close cannot slide a closed turn back open', async () => {
    const store = new LlmMeter(testDb(), 1_000_000).store;
    const t = await store.mintTurn({ agentId: 'bot', conversationId: 'channel:A', wsId: 'ws-a' });
    await store.closeTurn(t);
    await store.slideTurn(t, Date.now() + 60_000); // the racing call passed its exp check before the close
    expect(await store.openTurn(t)).toBeUndefined();
  });
});
