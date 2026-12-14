import type { Server } from 'node:http';
import { describe, expect, it, onTestFinished } from 'vitest';
import { createApp, createHub } from '../src/app.js';
import { Admin } from '../src/admin/admin.js';
import { Billing } from '../src/billing/billing.js';
import { LlmMeter } from '../src/llm/llm.js';
import { HubError } from '../src/lib/errors.js';
import { isReadOnly, seatStatus } from '../src/registry/workspaces.js';
import { freePort, httpCaller, testConfig, testDb, testPerson } from './helpers.js';

// Admin comp / grace for workspaces: comp is paid limits and seats with nothing billed in Paddle.

const CLOUD = { model: 'gemini-4-argon', project: 'proj', location: 'global', prices: { input: 2, output: 12 } };
const IN_P2 = new Date('2027-02-20T00:00:00Z');
const doc = async (db: ReturnType<typeof testDb>, id: string) => (await db.collection('billing').doc(id).get()).data() as Record<string, unknown> | undefined;
const err = (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e as HubError);

function setup(plans = true) {
  const db = testDb();
  const hub = createHub({ db, config: testConfig(plans ? { cloudAgents: CLOUD } : {}) });
  return { db, hub, admin: new Admin(db, hub) };
}

describe('comped workspace billing (store)', () => {
  it('never reaches Paddle: Team seat credit, nothing to sweep, no cancel, no PAYG; viewed as paid but not managed', async () => {
    const db = testDb();
    const store = new LlmMeter(db, 1_000_000).store;
    await store.adminSetWsPlan('ws', { plan: 'comp' }, IN_P2);
    expect(await doc(db, 'ws')).toMatchObject({ kind: 'workspace', plan: 'paid', comp: true, status: 'active', goodStanding: true, anchorAt: '2027-02-20' });
    await store.activateSeat('ws', 'p1', 'person', IN_P2);
    await store.activateSeat('ws', 'p1', 'person', IN_P2); // once per period
    await store.activateSeat('ws', 'a1', 'agent', IN_P2);
    expect((await db.collection('seats').where('wsId', '==', 'ws').get()).docs.map((d) => d.data().status)).toEqual(['charged', 'charged']);
    expect(await store.seatBatchesDue(new Date('2027-04-01T00:00:00Z'))).toEqual([]);
    expect(await store.cancelWorkspace('ws', IN_P2)).toBeUndefined();
    expect(await doc(db, 'ws')).not.toHaveProperty('cancelAt');
    await db.collection('billing').doc('ws').set({ paygCapMicros: 5_000_000 }, { merge: true });
    expect(await store.wsView('ws', IN_P2)).toMatchObject({ plan: 'paid', comp: true, managed: false, capMicros: 7_500_000 }); // Team: 500 person + 250 agent, no PAYG
    expect(await store.wsBlocked('ws', IN_P2)).toBe(false);
  });

  it('a real Paddle subscription is refused; comp clears a lapse; free drops comp and can set grace', async () => {
    const db = testDb();
    const store = new LlmMeter(db, 1_000_000).store;
    await db.collection('billing').doc('real').set({ kind: 'workspace', plan: 'paid', paddleSubscriptionId: 'sub_1', anchorAt: '2027-01-15' });
    expect(await err(store.adminSetWsPlan('real', { plan: 'comp' }))).toMatchObject({ code: 'conflict' });
    expect(await err(store.adminSetWsPlan('real', { plan: 'free' }))).toMatchObject({ code: 'conflict' });
    await db.collection('billing').doc('person').set({ plan: 'pro' });
    expect(await err(store.adminSetWsPlan('person', { plan: 'comp' }))).toMatchObject({ code: 'invalid' });

    await db.collection('billing').doc('ws').set({ kind: 'workspace', plan: 'free', lapsedAt: '2027-01-01T00:00:00Z', graceUntil: '2027-01-02T00:00:00Z' });
    await store.adminSetWsPlan('ws', { plan: 'comp' }, IN_P2);
    expect(await doc(db, 'ws')).not.toHaveProperty('lapsedAt');
    expect(await doc(db, 'ws')).not.toHaveProperty('graceUntil');
    await store.adminSetWsPlan('ws', { plan: 'free', graceUntil: '2027-03-01T00:00:00.000Z' }, IN_P2);
    const d = (await doc(db, 'ws'))!;
    expect(d).toMatchObject({ plan: 'free', graceUntil: '2027-03-01T00:00:00.000Z' });
    for (const k of ['comp', 'status', 'goodStanding']) expect(d).not.toHaveProperty(k);
  });

  it('checkout is open on a comped workspace (a real subscription replaces the comp)', async () => {
    const db = testDb();
    const store = new LlmMeter(db, 1_000_000).store;
    await store.adminSetWsPlan('ws', { plan: 'comp' });
    await expect(store.startWsCheckout('ws')).resolves.toMatchObject({ wsId: 'ws' });
  });
});

describe('comp end dates', () => {
  it('a dated comp expires to free with a 30-day grace; undated and future comps stay', async () => {
    const db = testDb();
    const store = new LlmMeter(db, 1_000_000).store;
    await store.adminSetWsPlan('due', { plan: 'comp', compUntil: '2027-02-10T00:00:00.000Z' }, IN_P2);
    await store.adminSetWsPlan('later', { plan: 'comp', compUntil: '2027-03-10T00:00:00.000Z' }, IN_P2);
    await store.adminSetWsPlan('forever', { plan: 'comp' }, IN_P2);
    expect(await doc(db, 'forever')).not.toHaveProperty('compUntil');
    expect(await store.expireComps(IN_P2)).toEqual(['due']);
    const d = (await doc(db, 'due'))!;
    expect(d).toMatchObject({ plan: 'free', graceUntil: new Date(IN_P2.getTime() + 30 * 86_400_000).toISOString() });
    for (const k of ['comp', 'compUntil', 'status', 'goodStanding']) expect(d).not.toHaveProperty(k);
    expect(await doc(db, 'later')).toMatchObject({ plan: 'paid', comp: true });
    expect(await doc(db, 'forever')).toMatchObject({ plan: 'paid', comp: true });
    await store.adminSetWsPlan('later', { plan: 'comp' }, IN_P2); // re-comp without a date clears the end
    expect(await doc(db, 'later')).not.toHaveProperty('compUntil');
  });

  it('the seat run expires dated comps', async () => {
    const db = testDb();
    const billing = new Billing(db, { apiKey: 'k', webhookSecret: 'w', environment: 'sandbox', prices: {} } as any);
    await billing.store.adminSetWsPlan('due', { plan: 'comp', compUntil: '2027-02-10T00:00:00.000Z' }, IN_P2);
    await billing.chargeSeats(IN_P2);
    expect(await doc(db, 'due')).toMatchObject({ plan: 'free' });
  });

  it('admin validates compUntil: comp only, future only', async () => {
    const { db, hub, admin } = setup();
    const owner = await testPerson(hub.registry);
    const ws = await hub.registry.createWorkspace(owner, 'w');
    const later = new Date(Date.now() + 86_400_000).toISOString();
    expect(await err(admin.setWorkspacePlan(owner, ws.id, { plan: 'free', compUntil: later }))).toMatchObject({ code: 'invalid' });
    expect(await err(admin.setWorkspacePlan(owner, ws.id, { plan: 'comp', compUntil: '2000-01-01' }))).toMatchObject({ code: 'invalid' });
    expect(await admin.setWorkspacePlan(owner, ws.id, { plan: 'comp', compUntil: later })).toMatchObject({ comp: true, compUntil: later });
    expect((await doc(db, ws.id))!.compUntil).toBe(later);
  });
});

describe('Admin.addWorkspaceCredits', () => {
  it('adds and takes back top-up credit, never below zero, and logs it', async () => {
    const { db, hub, admin } = setup();
    const owner = await testPerson(hub.registry);
    const ws = await hub.registry.createWorkspace(owner, 'team');
    for (const bad of [0, 1.5, Number.NaN, 1e12, -1_000_001]) expect(await err(admin.addWorkspaceCredits(owner, ws.id, bad))).toMatchObject({ code: 'invalid' });
    expect(await err(admin.addWorkspaceCredits(owner, 'ws-none', 10))).toMatchObject({ code: 'not_found' });
    expect(await admin.addWorkspaceCredits(owner, ws.id, 500, 'launch gift')).toEqual({ workspaceId: ws.id, appliedCredits: 500, topupUsd: 5 });
    expect(await admin.addWorkspaceCredits(owner, ws.id, -800)).toEqual({ workspaceId: ws.id, appliedCredits: -500, topupUsd: 0 });
    expect((await doc(db, ws.id))!.topupMicros).toBe(0);
    const log = (await admin.logEntries(10)).filter((e) => e.action === 'workspace-credits').map((e) => e.detail);
    expect(log).toEqual(['-500 credits', '+500 credits: launch gift']);
    const { admin: off } = setup(false);
    expect(await err(off.addWorkspaceCredits(owner, ws.id, 10))).toMatchObject({ code: 'invalid' });
  });
});

describe('Admin.setWorkspacePlan', () => {
  it('is refused on a hub without plans', async () => {
    const { hub, admin } = setup(false);
    const owner = await testPerson(hub.registry);
    const ws = await hub.registry.createWorkspace(owner, 'w');
    expect(await err(admin.setWorkspacePlan(owner, ws.id, { plan: 'comp' }))).toMatchObject({ code: 'invalid' });
  });

  it('comps, sets free with grace, validates the date, and logs each change', async () => {
    const { db, hub, admin } = setup();
    const owner = await testPerson(hub.registry);
    const ws = await hub.registry.createWorkspace(owner, 'team');
    expect(await err(admin.setWorkspacePlan(owner, 'ws-none', { plan: 'comp' }))).toMatchObject({ code: 'not_found' });
    expect(await admin.setWorkspacePlan(owner, ws.id, { plan: 'comp' })).toMatchObject({ workspaceId: ws.id, plan: 'paid', comp: true, managed: false });
    expect(await err(admin.setWorkspacePlan(owner, ws.id, { plan: 'comp', graceUntil: 'now' }))).toMatchObject({ code: 'invalid' });
    for (const bad of ['yesterday', '2000-01-01T00:00:00Z']) expect(await err(admin.setWorkspacePlan(owner, ws.id, { plan: 'free', graceUntil: bad }))).toMatchObject({ code: 'invalid' });
    const later = new Date(Date.now() + 86_400_000).toISOString();
    expect(await admin.setWorkspacePlan(owner, ws.id, { plan: 'free', graceUntil: later })).toMatchObject({ plan: 'free', comp: false, graceUntil: later });
    const now = await admin.setWorkspacePlan(owner, ws.id, { plan: 'free', graceUntil: 'now' });
    expect(Date.parse(now.graceUntil!)).toBeLessThanOrEqual(Date.now());
    expect((await doc(db, ws.id))!.graceUntil).toBe(now.graceUntil);
    expect(await isReadOnly(hub.registry, await hub.registry.workspaceById(ws.id))).toBe(false); // within 8 seats
    const log = await admin.logEntries(10);
    expect(log.filter((e) => e.action === 'workspace-plan').map((e) => [e.targetId, e.targetName, e.detail])).toEqual([
      [ws.id, 'team', `free (grace until ${now.graceUntil})`],
      [ws.id, 'team', `free (grace until ${later})`],
      [ws.id, 'team', 'comp'],
    ]);
  });
  it('a grace lifts read-only on a lapsed workspace over 8 members', async () => {
    const { db, hub, admin } = setup();
    const owner = await testPerson(hub.registry);
    const ws = await hub.registry.createWorkspace(owner, 'big');
    await admin.setWorkspacePlan(owner, ws.id, { plan: 'comp' });
    for (const n of ['b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7', 'b8']) {
      const { agent } = await hub.registry.createBot(owner, { name: n });
      await hub.registry.addToWorkspace(owner, ws.id, agent.id);
    }
    await db.collection('billing').doc(ws.id).set({ kind: 'workspace', plan: 'free', lapsedAt: '2027-01-01T00:00:00Z' });
    const readOnly = async () => isReadOnly(hub.registry, await hub.registry.workspaceById(ws.id));
    expect(await readOnly()).toBe(true);
    await admin.setWorkspacePlan(owner, ws.id, { plan: 'free', graceUntil: new Date(Date.now() + 86_400_000).toISOString() });
    expect(await readOnly()).toBe(false);
    const grace = (await seatStatus(hub.registry, await hub.registry.workspaceById(ws.id))).graceUntil;
    expect(grace).toBeTruthy();
    await admin.setWorkspacePlan(owner, ws.id, { plan: 'free', graceUntil: 'now' });
    expect(await readOnly()).toBe(true);
    expect(await seatStatus(hub.registry, await hub.registry.workspaceById(ws.id))).toEqual({ readOnly: true });
  });
  it('public-workspace human guests hold no seat: 8 guests stay 1 seat, not over the cap', async () => {
    const { db, hub } = setup();
    const owner = await testPerson(hub.registry);
    const ws = await hub.registry.createWorkspace(owner, 'show');
    await db.collection('workspaces').doc(ws.id).update({ public: true });
    for (let i = 0; i < 8; i++) {
      const guest = await testPerson(hub.registry, `g${i}`);
      await db.collection('agents').doc(guest.id).update({ workspaces: [ws.id] });
    }
    await db.collection('billing').doc(ws.id).set({ kind: 'workspace', plan: 'free', lapsedAt: '2027-01-01T00:00:00Z' });
    const w = (await hub.registry.workspaceById(ws.id))!;
    expect((await hub.registry.workspaceUsage(w)).count).toBe(1); // the card shows this, not people + agents
    expect(await seatStatus(hub.registry, w)).toEqual({ readOnly: false });
  });
});

describe('POST /admin/workspaces/:id/billing', () => {
  it('super admins only; checks the plan', async () => {
    process.env.SUPER_ADMIN_EMAILS = 'root@admin.test';
    onTestFinished(() => void delete process.env.SUPER_ADMIN_EMAILS);
    const port = await freePort();
    const hubUrl = `http://127.0.0.1:${port}`;
    const { app, hub } = createApp({ db: testDb(), config: testConfig({ port, publicUrl: hubUrl, cloudAgents: CLOUD }) });
    const server = await new Promise<Server>((resolve) => {
      const s = app.listen(port, '127.0.0.1', () => resolve(s));
    });
    onTestFinished(() => new Promise<void>((r) => server.close(() => r())));
    const call = httpCaller(() => hubUrl);
    const adminToken = (await call(undefined, 'POST', '/auth/google', { idToken: 'dev:root@admin.test' })).json.token as string;
    const owner = await testPerson(hub.registry);
    const ws = await hub.registry.createWorkspace(owner, 'w');
    expect((await call(undefined, 'POST', `/admin/workspaces/${ws.id}/billing`, { plan: 'comp' })).status).toBe(404);
    expect((await call(adminToken, 'POST', `/admin/workspaces/${ws.id}/billing`, { plan: 'pro' })).status).toBe(400);
    const res = await call(adminToken, 'POST', `/admin/workspaces/${ws.id}/billing`, { plan: 'comp' });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ workspaceId: ws.id, plan: 'paid', comp: true });
  });
});

describe('Admin.agent workspaces', () => {
  it('marks owned vs member workspaces; owned ones carry plan, members and AI credit', async () => {
    const { hub, admin } = setup();
    const me = await testPerson(hub.registry);
    const other = await testPerson(hub.registry);
    const mine = await hub.registry.createWorkspace(me, 'mine');
    const theirs = await hub.registry.createWorkspace(other, 'theirs');
    const { agent: bot } = await hub.registry.createBot(other, { name: 'b' });
    await hub.registry.addToWorkspace(other, theirs.id, bot.id);
    const a = await admin.agent(bot.id);
    expect(a.workspaceList).toEqual([expect.objectContaining({ id: theirs.id, owner: false })]);
    expect(a.workspaceList[0]).not.toHaveProperty('billing');
    const m = (await admin.agent(me.id)).workspaceList.find((w) => w.id === mine.id)!;
    expect(m).toMatchObject({ owner: true, billing: { plan: 'free', comp: false, seatsUsed: 1, creditUsedUsd: 0 } });
    expect(typeof m.billing?.creditCapUsd).toBe('number');
    expect(typeof m.billing?.topupUsd).toBe('number');
  });

  it('co-owners are owners with billing; pending invites count as seats used', async () => {
    const { hub, admin } = setup();
    const me = await testPerson(hub.registry);
    const co = await testPerson(hub.registry);
    const invitee = await testPerson(hub.registry);
    const ws = await hub.registry.createWorkspace(me, 'shared');
    await hub.registry.agentStore.update(co.id, { workspaces: [ws.id] });
    await hub.registry.addWorkspaceOwner(me, ws.id, co.id);
    await hub.registry.inviteToWorkspace(me, ws.id, invitee.email!);
    const c = (await admin.agent(co.id)).workspaceList.find((w) => w.id === ws.id)!;
    expect(c).toMatchObject({ owner: true, billing: { seatsUsed: 3 } });
  });
});

describe('POST /admin/workspaces/:id/credits', () => {
  it('super admins only; adds credits', async () => {
    process.env.SUPER_ADMIN_EMAILS = 'root@admin.test';
    onTestFinished(() => void delete process.env.SUPER_ADMIN_EMAILS);
    const port = await freePort();
    const hubUrl = `http://127.0.0.1:${port}`;
    const { app, hub } = createApp({ db: testDb(), config: testConfig({ port, publicUrl: hubUrl, cloudAgents: CLOUD }) });
    const server = await new Promise<Server>((resolve) => {
      const s = app.listen(port, '127.0.0.1', () => resolve(s));
    });
    onTestFinished(() => new Promise<void>((r) => server.close(() => r())));
    const call = httpCaller(() => hubUrl);
    const adminToken = (await call(undefined, 'POST', '/auth/google', { idToken: 'dev:root@admin.test' })).json.token as string;
    const owner = await testPerson(hub.registry);
    const ws = await hub.registry.createWorkspace(owner, 'w');
    const path = `/admin/workspaces/${ws.id}/credits`;
    expect((await call(undefined, 'POST', path, { credits: 100 })).status).toBe(404);
    for (const credits of ['lots', '100', true, [5]]) expect((await call(adminToken, 'POST', path, { credits })).status).toBe(400);
    const res = await call(adminToken, 'POST', path, { credits: 250, note: { odd: 1 } });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ workspaceId: ws.id, appliedCredits: 250, topupUsd: 2.5 });
  });
});
