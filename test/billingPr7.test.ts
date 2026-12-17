import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { Server } from 'node:http';
import { createApp } from '../src/app.js';
import { MemoryFileStore } from '../src/files/store.js';
import { freePort, newAgentOverHttp, testConfig, testDb } from './helpers.js';

// Pricing PR 7: the workspace billing view every owner reads.

const CLOUD = { model: 'gemini-4-argon', project: 'proj', location: 'global', prices: { input: 2, output: 12 } };

describe('workspace billing view', () => {
  it('shows plan, top-up and cancel date to every owner, and 403s a member', async () => {
    const port = await freePort();
    const hubUrl = `http://127.0.0.1:${port}`;
    const db = testDb();
    const { app, hub } = createApp({ db, config: testConfig({ port, publicUrl: hubUrl, cloudAgents: CLOUD }), fileStore: new MemoryFileStore() });
    const server = await new Promise<Server>((resolve) => {
      const s = app.listen(port, '127.0.0.1', () => resolve(s));
    });
    onTestFinished(() => new Promise<void>((r) => server.close(() => r())));
    const a = await newAgentOverHttp(hubUrl, { name: 'bot-a' });
    const co = await newAgentOverHttp(hubUrl, { name: 'bot-co' });
    const wsId = a.owner.workspaceId;
    const owner = (await hub.registry.get(a.owner.id))!;
    await hub.registry.addToWorkspace(owner, wsId, a.agent.id).catch(() => undefined);
    await db.collection('billing').doc(wsId).set({ kind: 'workspace', plan: 'paid', anchorAt: new Date().toISOString(), status: 'active', goodStanding: true, paddleSubscriptionId: 'sub_1', topupMicros: 4_000_000 });
    const call = async (token: string, method: string, path: string, body?: unknown) => {
      const res = await fetch(`${hubUrl}${path}`, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, any> };
    };

    expect((await call(a.owner.token, 'POST', `/workspaces/${wsId}/invites`, { email: co.owner.email })).status).toBe(200);
    await hub.registry.addWorkspaceOwner(owner, wsId, co.owner.id);
    const view = await call(co.owner.token, 'GET', `/workspaces/${wsId}/billing`);
    expect(view.status, JSON.stringify(view.json)).toBe(200);
    expect(view.json).toMatchObject({ workspaceId: wsId, plan: 'paid', status: 'active', managed: true, cancelAt: null, topupMicros: 4_000_000, usedMicros: 0 });

    const cancel = await call(a.owner.token, 'POST', `/workspaces/${wsId}/cancel`);
    expect(cancel.status, JSON.stringify(cancel.json)).toBe(200);
    expect((await call(co.owner.token, 'GET', `/workspaces/${wsId}/billing`)).json).toMatchObject({ plan: 'paid', cancelAt: cancel.json.cancelAt, canceledBy: null });

    const cap = await call(co.owner.token, 'PUT', `/workspaces/${wsId}/billing/payg-cap`, { dollars: 20 });
    expect(cap.status, JSON.stringify(cap.json)).toBe(200);
    // Cancelling stops PAYG, so the view reports the effective cap, not the stored one.
    expect((await call(a.owner.token, 'GET', `/workspaces/${wsId}/billing`)).json.paygCapMicros).toBe(0);
    const stored = (await db.collection('billing').doc(wsId).get()).data()!;
    await db.collection('billing').doc(wsId).set({ ...stored, cancelAt: null });
    expect((await call(a.owner.token, 'GET', `/workspaces/${wsId}/billing`)).json.paygCapMicros).toBe(20_000_000);
    expect((await call(co.owner.token, 'PUT', `/companies/${wsId}/payg-cap`, { dollars: 30 })).status).toBe(200);
    expect((await call(a.owner.token, 'GET', `/workspaces/${wsId}/billing`)).json.paygCapMicros).toBe(30_000_000);
    await db.collection('billing').doc(wsId).set({ ...stored, cancelAt: null, status: 'past_due' });
    expect((await call(a.owner.token, 'GET', `/workspaces/${wsId}/billing`)).json.paygCapMicros).toBe(0);

    expect((await call(a.token, 'GET', `/workspaces/${wsId}/billing`)).status).toBe(403);

    // The portal opens only for a `kind: 'workspace'` record; a legacy pool record keyed by the workspace id is refused.
    await db.collection('billing').doc(wsId).set({ kind: 'company', plan: 'team', seats: 3 });
    expect((await call(co.owner.token, 'POST', `/workspaces/${wsId}/billing/portal`)).status).toBe(403);
    expect((await call(co.owner.token, 'POST', `/companies/${wsId}/billing/portal`)).status).toBe(403);

    const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push((await call(a.owner.token, 'POST', `/workspaces/${wsId}/voucher`, { code: `NOPE${i}` })).status);
    expect(codes.slice(0, 5)).not.toContain(429);
    expect(codes[5]).toBe(429);
  });

  it('lets the owner of a read-only workspace re-subscribe, and billing calls take no seat', async () => {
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
    const billing = db.collection('billing').doc(wsId);
    await billing.set({ kind: 'workspace', plan: 'paid', status: 'active', goodStanding: true });
    for (let i = 0; i < 9; i++) {
      const { agent } = await hub.registry.createBot(owner, { name: `b${i}` });
      await hub.registry.addToWorkspace(owner, wsId, agent.id);
    }
    await billing.set({ kind: 'workspace', plan: 'free', lapsedAt: new Date().toISOString() });
    const activeIn = vi.spyOn(hub, 'activeIn');
    const call = async (method: string, path: string, body: unknown = {}) => {
      const res = await fetch(`${hubUrl}${path}`, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${a.owner.token}` }, body: JSON.stringify(body) });
      return { status: res.status, text: await res.text() };
    };

    // Control: the workspace really is read-only.
    expect((await call('POST', `/workspaces/${wsId}/channels`, { name: 'x' })).text).toContain('is read-only');
    const checkout = await call('POST', `/workspaces/${wsId}/billing/checkout`);
    expect(checkout.status, checkout.text).toBe(200);
    expect(JSON.parse(checkout.text).customData).toBeTruthy();
    for (const [method, path] of [['POST', 'portal'], ['PUT', 'payg-cap']] as const) expect((await call(method, `/workspaces/${wsId}/billing/${path}`, { dollars: 0 })).text).not.toContain('is read-only');
    expect(activeIn).not.toHaveBeenCalled();
  });

  it('404s cancel on a hub without plans', async () => {
    const port = await freePort();
    const hubUrl = `http://127.0.0.1:${port}`;
    const { app } = createApp({ db: testDb(), config: testConfig({ port, publicUrl: hubUrl }), fileStore: new MemoryFileStore() });
    const server = await new Promise<Server>((resolve) => {
      const s = app.listen(port, '127.0.0.1', () => resolve(s));
    });
    onTestFinished(() => new Promise<void>((r) => server.close(() => r())));
    const a = await newAgentOverHttp(hubUrl, { name: 'bot-a' });
    const res = await fetch(`${hubUrl}/workspaces/${a.owner.workspaceId}/cancel`, { method: 'POST', headers: { authorization: `Bearer ${a.owner.token}` } });
    expect(res.status).toBe(404);
  });
});
