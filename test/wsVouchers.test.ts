import type { Server } from 'node:http';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { Admin } from '../src/admin/admin.js';
import { freePort, httpCaller, testConfig, testDb, testPerson } from './helpers.js';

// Workspace vouchers: admin-made codes an owner redeems for credits or free months.

const CLOUD = { model: 'gemini-4-argon', project: 'proj', location: 'global', prices: { input: 2, output: 12 } };

async function setup() {
  process.env.SUPER_ADMIN_EMAILS = 'root@admin.test';
  onTestFinished(() => void delete process.env.SUPER_ADMIN_EMAILS);
  const db = testDb();
  const port = await freePort();
  const hubUrl = `http://127.0.0.1:${port}`;
  const { app, hub } = createApp({ db, config: testConfig({ port, publicUrl: hubUrl, cloudAgents: CLOUD }) });
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(port, '127.0.0.1', () => resolve(s));
  });
  onTestFinished(() => new Promise<void>((r) => server.close(() => r())));
  const call = httpCaller(() => hubUrl);
  const adminToken = (await call(undefined, 'POST', '/auth/google', { idToken: 'dev:root@admin.test' })).json.token as string;
  const signIn = await call(undefined, 'POST', '/auth/google', { idToken: 'dev:owner@ws.test' });
  const ownerToken = signIn.json.token as string;
  const owner = (await hub.registry.personFor({ sub: 'x', email: 'owner@ws.test', name: 'Owner' })).agent;
  expect(owner.id).toBe(signIn.json.agent.id);
  const ws = await hub.registry.createWorkspace(owner, 'team');
  const billing = (id = ws.id) => db.collection('billing').doc(id).get().then((d) => d.data() as Record<string, unknown> | undefined);
  const make = async (body: Record<string, unknown>) => {
    const res = await call(adminToken, 'POST', '/admin/vouchers', body);
    expect(res.status).toBe(200);
    return res.json.code as string;
  };
  const redeem = (code: string, wsId = ws.id, token = ownerToken) => call(token, 'POST', `/workspaces/${wsId}/voucher`, { code });
  return { db, hub, hubUrl, call, adminToken, ownerToken, ws, billing, make, redeem };
}

describe('workspace vouchers', () => {
  it('admin creates with a random code, lists, disables; each is audit-logged', async () => {
    const { db, hub, call, adminToken, make, redeem } = await setup();
    const code = await make({ kind: 'credits', credits: 500, note: 'launch' });
    expect(code).toMatch(/^[0-9a-f]{12}$/);
    expect((await call(adminToken, 'POST', '/admin/vouchers', { kind: 'comp', months: 0 })).status).toBe(400);
    expect((await call(adminToken, 'POST', '/admin/vouchers', { kind: 'gift' })).status).toBe(400);
    const list = (await call(adminToken, 'GET', '/admin/vouchers')).json;
    expect(JSON.stringify(list)).toContain(code);
    expect((await call(adminToken, 'POST', `/admin/vouchers/${code}/disable`)).status).toBe(200);
    expect((await redeem(code)).status).toBe(409);
    const log = (await new Admin(db, hub).logEntries(10)).map((e) => [e.action, e.targetId, e.detail]);
    expect(log).toContainEqual(['voucher-create', code, '500 credits, 1 use: launch']);
    expect(log.map((e) => e[0])).toContain('voucher-disable');
  });

  it('credits voucher adds to the workspace top-up; a second redeem is refused', async () => {
    const { billing, make, redeem } = await setup();
    const code = await make({ kind: 'credits', credits: 500, maxUses: 5 });
    const res = await redeem(code);
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ kind: 'credits', creditsAdded: 500 });
    expect((await billing())!.topupMicros).toBe(5_000_000);
    const again = await redeem(code);
    expect(again.status).toBe(409);
    expect(again.json.error ?? again.json.message).toBeDefined();
  });

  it('comp voucher on a free workspace comps it for N months; on a dated comp it extends', async () => {
    const { hub, billing, make, redeem } = await setup();
    const res = await redeem(await make({ kind: 'comp', months: 3 }));
    expect(res.status).toBe(200);
    const until = new Date();
    until.setUTCMonth(until.getUTCMonth() + 3);
    expect(Math.abs(Date.parse(res.json.compUntil) - until.getTime())).toBeLessThan(60_000);
    expect(await billing()).toMatchObject({ plan: 'paid', comp: true, compUntil: res.json.compUntil });

    await hub.billing.store.adminSetWsPlan(res.json.workspaceId as string, { plan: 'comp', compUntil: '2099-01-15T00:00:00.000Z' });
    const ext = await redeem(await make({ kind: 'comp', months: 2 }));
    expect(ext.json.compUntil).toBe('2099-03-15T00:00:00.000Z');
  });

  it('comp months clamp to the last day of the target month', async () => {
    const { hub, ws, make } = await setup();
    const store = hub.billing.store;
    expect(await store.redeemWsVoucher(ws.id, await make({ kind: 'comp', months: 1 }), new Date('2099-01-31T12:00:00.000Z'))).toMatchObject({ compUntil: '2099-02-28T12:00:00.000Z' });
    const other = await hub.registry.createWorkspace(await testPerson(hub.registry), 'leap');
    expect(await store.redeemWsVoucher(other.id, await make({ kind: 'comp', months: 1 }), new Date('2096-01-31T12:00:00.000Z'))).toMatchObject({ compUntil: '2096-02-29T12:00:00.000Z' });
  });

  it('comp voucher is refused on a Paddle-paid or undated-comp workspace; personal redeem is gone', async () => {
    const { db, hub, hubUrl, ws, ownerToken, make, redeem } = await setup();
    const code = await make({ kind: 'comp', months: 1, maxUses: 5 });
    expect((await fetch(`${hubUrl}/me/vouchers/redeem`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${ownerToken}` }, body: JSON.stringify({ code }) })).status).toBe(404);
    await db.collection('billing').doc(ws.id).set({ kind: 'workspace', plan: 'paid', paddleSubscriptionId: 'sub_1' });
    const paid = await redeem(code);
    expect(paid.status).toBe(409);
    expect(JSON.stringify(paid.json)).toContain('Paddle');
    await db.collection('billing').doc(ws.id).delete();
    await hub.billing.store.adminSetWsPlan(ws.id, { plan: 'comp' });
    const undated = await redeem(code);
    expect(undated.status).toBe(409);
    expect(JSON.stringify(undated.json)).toContain('no end date');
  });

  it('an owner can redeem while the workspace is read-only, and neither voucher nor cancel takes a seat', async () => {
    const { db, hub, call, ownerToken, ws, make, redeem } = await setup();
    const owner = (await hub.registry.personFor({ sub: 'x', email: 'owner@ws.test', name: 'Owner' })).agent;
    const billing = db.collection('billing').doc(ws.id);
    await billing.set({ kind: 'workspace', plan: 'paid', status: 'active', goodStanding: true, anchorAt: '2026-12-01' });
    let botToken = '';
    for (let i = 0; i < 9; i++) {
      const bot = await hub.registry.createBot(owner, { name: `b${i}` });
      await hub.registry.addToWorkspace(owner, ws.id, bot.agent.id);
      botToken = bot.token;
    }
    const code = await make({ kind: 'comp', months: 1 });
    const activeIn = vi.spyOn(hub, 'activeIn');
    const addChannel = (name: string) => call(ownerToken, 'POST', `/workspaces/${ws.id}/channels`, { name });
    const cancel = () => call(ownerToken, 'POST', `/workspaces/${ws.id}/cancel`);

    expect((await cancel()).status).toBe(200); // while paid
    await billing.set({ kind: 'workspace', plan: 'free', lapsedAt: new Date().toISOString() });
    expect(JSON.stringify((await addChannel('x')).json)).toContain('is read-only'); // control
    expect((await redeem(code, ws.id, botToken)).status).toBe(403); // still owner only
    const nothing = await cancel();
    expect(nothing.status).toBe(409); // a lapsed workspace is on Free: the real reason, not "read-only"
    expect(JSON.stringify(nothing.json)).toContain('no paid plan');
    expect((await redeem(code)).status).toBe(200);
    expect(activeIn).not.toHaveBeenCalled();
    expect((await addChannel('y')).status).toBe(201); // the voucher made it writable, and the spy does see a seat taken
    await vi.waitFor(() => expect(activeIn).toHaveBeenCalled());
  });

  it('maxUses, expiry, unknown codes and non-owners are refused', async () => {
    const { hub, call, ws, make, redeem } = await setup();
    const code = await make({ kind: 'credits', credits: 10, validUntil: '2099-12-31' });
    const other = await hub.registry.createWorkspace(await testPerson(hub.registry), 'other');
    const stranger = await call(undefined, 'POST', '/auth/google', { idToken: 'dev:stranger@ws.test' });
    const strangerToken = stranger.json.token as string;
    expect((await redeem(code, other.id, strangerToken)).status).toBe(404); // not a member: the workspace stays hidden
    const owner = (await hub.registry.personFor({ sub: 'x', email: 'owner@ws.test', name: 'Owner' })).agent;
    const bot = await hub.registry.createBot(owner, { name: 'helper' });
    await hub.registry.addToWorkspace(owner, ws.id, bot.agent.id);
    expect((await redeem(code, ws.id, bot.token)).status).toBe(403); // member, not owner
    expect((await redeem(code)).status).toBe(200);
    // maxUses 1: a second workspace can't use it
    const strangerWs = (await call(strangerToken, 'POST', '/workspaces', { name: 'mine' })).json.id as string;
    const full = await redeem(code, strangerWs, strangerToken);
    expect(full.status).toBe(409);
    expect(JSON.stringify(full.json)).toContain('new one');
    const exp = await make({ kind: 'credits', credits: 10, validUntil: '2099-12-31' });
    expect(await hub.billing.store.redeemWsVoucher(strangerWs, exp, new Date('2100-01-02T00:00:00Z'))).toEqual({ outcome: 'expired' });
    expect((await redeem('nope-nope')).status).toBe(404);
  });
});
