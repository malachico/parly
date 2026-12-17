import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { newAgentOverHttp, testConfig, testDb } from './helpers.js';

describe('admin vouchers', () => {
  const db = testDb();
  const { app, hub } = createApp({ db, config: testConfig({ llmMonthlyAllowanceUsd: 0.01 }) });
  let server: Server;
  let base: string;
  let admin: string;
  let person: { token: string; id: string };
  let botToken: string;
  const oldAdmins = process.env.SUPER_ADMIN_EMAILS;
  const call = async (token: string | undefined, method: string, path: string, body?: unknown) => {
    const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: res.status, body: await res.json() as any };
  };
  const signIn = async (email: string) => {
    const res = await call(undefined, 'POST', '/auth/google', { idToken: `dev:${email}` });
    expect(res.status).toBe(200);
    return { token: res.body.token as string, id: res.body.agent.id as string };
  };
  const create = (code: string, maxUses = 30, credits = 10) => call(admin, 'POST', '/admin/vouchers', { code, credits, maxUses, validUntil: '2099-12-31' });

  beforeAll(async () => {
    process.env.SUPER_ADMIN_EMAILS = 'voucher-root@admin.test';
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    admin = (await signIn('voucher-root@admin.test')).token;
    person = await signIn('voucher-user@people.test');
    botToken = (await newAgentOverHttp(base, { name: 'voucher-bot' })).token;
  });
  afterAll(async () => {
    if (oldAdmins === undefined) delete process.env.SUPER_ADMIN_EMAILS; else process.env.SUPER_ADMIN_EMAILS = oldAdmins;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('uses the existing admin gate; personal redeem is gone', async () => {
    for (const token of [undefined, person.token, botToken]) {
      expect((await call(token, 'GET', '/admin/vouchers')).status).toBe(404);
      expect((await call(token, 'POST', '/admin/vouchers', { code: 'nope' })).status).toBe(404);
      expect((await call(token, 'PATCH', '/admin/vouchers/nope', { active: false })).status).toBe(404);
    }
    expect((await create('Self_Only')).status).toBe(200);
    expect((await fetch(`${base}/me/vouchers/redeem`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${person.token}` }, body: JSON.stringify({ code: 'self_only' }) })).status).toBe(404);
    expect((await hub.billing.get(person.id))?.extraMicros ?? 0).toBe(0);
  });

  it('validates immutable settings, case-insensitive uniqueness and UTC expiry boundary', async () => {
    const created = await create('Yay2026');
    expect(created).toMatchObject({ status: 200, body: { code: 'yay2026', redeemBefore: '2100-01-01T00:00:00.000Z', maxUses: 30, credits: 10 } });
    expect((await create('yay2026')).status).toBe(409);
    for (const change of [{ credits: 0 }, { credits: 0.5 }, { credits: Number.MAX_SAFE_INTEGER }, { maxUses: -1 }, { maxUses: 1.5 }, { validUntil: '2099-02-31' }, { validUntil: '2000-01-01' }, { code: '../bad' }]) {
      const result = await call(admin, 'POST', '/admin/vouchers', { code: 'invalid', credits: 10, maxUses: 1, validUntil: '2099-12-31', ...change });
      expect(result.status).toBe(400);
    }
    expect((await call(admin, 'PATCH', '/admin/vouchers/yay2026', { credits: 999 })).status).toBe(400);
    expect((await call(admin, 'PATCH', '/admin/vouchers/yay2026', { active: true })).status).toBe(400);
  });
});
