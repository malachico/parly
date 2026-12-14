import { randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import type { Db } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { sessionHash, signViewAs, VIEW_AS_HEADER } from '../src/lib/viewAs.js';
import { freePort, httpCaller, newAgentOverHttp, testConfig, testDb } from './helpers.js';

describe('admin view-as (read-only)', () => {
  let hubUrl: string;
  let server: Server;
  let mdb: Db;
  let admin: { id: string; token: string };
  let admin2: { id: string; token: string };
  let target: Awaited<ReturnType<typeof newAgentOverHttp>>;
  let other: Awaited<ReturnType<typeof newAgentOverHttp>>;
  let marker: string;
  const key = randomBytes(32);
  const call = httpCaller(() => hubUrl);
  const signIn = async (email: string) => {
    const r = (await call(undefined, 'POST', '/auth/google', { idToken: `dev:${email}` })).json;
    return { id: r.agent?.id ?? r.agentId ?? r.id, token: r.token as string };
  };
  const as = (m: string, method: string, path: string, body?: unknown, token = admin.token) => call(token, method, path, body, { [VIEW_AS_HEADER]: m });

  beforeAll(async () => {
    process.env.SUPER_ADMIN_EMAILS = 'root@admin.test,root2@admin.test';
    const port = await freePort();
    hubUrl = `http://127.0.0.1:${port}`;
    const db = testDb();
    mdb = (db as unknown as { mongoDb: Db }).mongoDb;
    const { app } = createApp({ db, config: testConfig({ port, publicUrl: hubUrl, credentialsKey: key }) });
    server = await new Promise<Server>((resolve) => {
      const s = app.listen(port, '127.0.0.1', () => resolve(s));
    });
    admin = await signIn('root@admin.test');
    admin2 = await signIn('root2@admin.test');
    admin.id = (await call(admin.token, 'GET', '/me')).json.id;
    admin2.id = (await call(admin2.token, 'GET', '/me')).json.id;
    target = await newAgentOverHttp(hubUrl, { name: 'target-bot', public: true });
    other = await newAgentOverHttp(hubUrl, { name: 'other-bot', public: true });
    // Something unread for the target: their own bot writes to them.
    expect((await call(target.token, 'POST', `/conversations/agent:${target.owner.id}/messages`, { text: 'for your eyes' })).status).toBe(201);
    const started = await call(admin.token, 'POST', '/admin/view-as', { targetId: target.owner.id });
    expect(started.status).toBe(200);
    marker = started.json.marker;
    expect(started.json.target).toEqual({ id: target.owner.id, name: expect.any(String), email: target.owner.email });
  });

  afterAll(async () => {
    delete process.env.SUPER_ADMIN_EMAILS;
    await new Promise((r) => server?.close(r));
  });

  it('logs the view before handing out a marker, for people only, and only to super admins', async () => {
    const log = (await call(admin.token, 'GET', '/admin/log')).json as unknown as { action: string; targetId: string; adminId: string; detail?: string }[];
    expect(log.find((e) => e.action === 'view-as')).toMatchObject({ targetId: target.owner.id, adminId: admin.id, detail: expect.stringMatching(/^read-only until /) });
    expect((await call(target.owner.token, 'POST', '/admin/view-as', { targetId: other.owner.id })).status).toBe(404);
    expect((await call(admin.token, 'POST', '/admin/view-as', { targetId: target.agent.id })).status).toBe(404); // a bot
    expect((await call(admin.token, 'POST', '/admin/view-as', { targetId: admin2.id })).status).toBe(403); // another super admin
    // Starting a view with a marker on the request is itself a write: refused.
    expect((await as(marker, 'POST', '/admin/view-as', { targetId: other.owner.id })).status).toBe(403);
  });

  it('refuses a replayed, tampered, expired or foreign marker, with no fallback to the admin', async () => {
    const deny = async (m: string, token?: string) => expect((await as(m, 'GET', '/me', undefined, token)).status).toBe(403);
    await deny(marker, target.owner.token); // an ordinary user replaying it
    await deny(marker, other.owner.token);
    await deny(marker, admin2.token); // minted for another admin
    const second = await signIn('root@admin.test'); // the same admin, signed in elsewhere
    expect((await call(second.token, 'GET', '/me')).json.id).toBe(admin.id);
    await deny(marker, second.token);
    await deny(`${marker.slice(0, -2)}${marker.endsWith('AA') ? 'BB' : 'AA'}`);
    const [body, sig] = marker.split('.');
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body!, 'base64url').toString()), t: other.owner.id })).toString('base64url');
    await deny(`${forged}.${sig}`);
    await deny(signViewAs(key, { a: admin.id, s: sessionHash(admin.token), t: target.owner.id, exp: Date.now() - 1 }));
    await deny(signViewAs(randomBytes(32), { a: admin.id, s: sessionHash(admin.token), t: target.owner.id, exp: Date.now() + 60_000 }));
    await deny(signViewAs(key, { a: admin.id, s: sessionHash(admin.token), t: target.agent.id, exp: Date.now() + 60_000 })); // a bot target
    await deny(signViewAs(key, { a: admin.id, s: sessionHash('a2ah_another_session'), t: target.owner.id, exp: Date.now() + 60_000 })); // the admin's other (or old) session
    expect((await as(signViewAs(key, { a: admin.id, s: sessionHash(admin.token), t: target.owner.id, exp: Date.now() + 60_000 }), 'GET', '/me')).status).toBe(200); // control: same session works
    await deny('');
    expect((await as(marker, 'GET', '/me', undefined, '')).status).toBe(403); // no bearer at all
  });

  it('reads exactly what the target can read', async () => {
    const me = await as(marker, 'GET', '/me');
    expect(me.status).toBe(200);
    expect(me.json.id).toBe(target.owner.id);
    for (const path of ['/workspaces', '/conversations', '/conversations/unread', `/workspaces/${target.owner.workspaceId}/channels`]) {
      const [viewed, own] = [await as(marker, 'GET', path), await call(target.owner.token, 'GET', path)];
      expect(viewed.status, path).toBe(own.status);
      expect(viewed.json, path).toEqual(own.json);
    }
    const dm = `/conversations/agent:${target.agent.id}/messages`;
    expect((await as(marker, 'GET', dm)).json.messages.map((m: { text: string }) => m.text)).toContain('for your eyes');
    expect((await call(admin.token, 'GET', dm)).text).not.toContain('for your eyes'); // the admin alone sees their own (empty) DM
    // Nor does the view reach past the target: someone else's workspace stays closed.
    const theirs = `/workspaces/${other.owner.workspaceId}/channels`;
    expect((await as(marker, 'GET', theirs)).status).toBe((await call(target.owner.token, 'GET', theirs)).status);
    expect((await as(marker, 'GET', theirs)).status).toBeGreaterThanOrEqual(403);
  });

  it('refuses every write, MCP, stream tickets and routes off the read list', async () => {
    const refused: [string, string, unknown?][] = [
      ['POST', `/conversations/agent:${target.agent.id}/messages`, { text: 'as the admin' }],
      ['POST', `/conversations/agent:${target.agent.id}/read`, {}],
      ['PATCH', '/me', { name: 'renamed' }],
      ['DELETE', `/agents/${target.agent.id}`],
      ['POST', '/events/stream/ticket', {}],
      ['POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }],
      ['GET', '/mcp'],
      ['GET', '/events'],
      ['GET', '/events/stream'],
      ['GET', '/agents/bots'],
      ['GET', '/admin/log'],
      ['GET', '/me/tokens'],
      ['GET', '/billing'],
      ['GET', '/me/../admin/log'],
    ];
    for (const [method, path, body] of refused) expect((await as(marker, method, path, body)).status, `${method} ${path}`).toBe(403);
    expect((await call(admin.token, 'POST', '/events/stream/ticket', {})).status).toBe(200); // the admin's own, without the marker
  });

  it('writes nothing while viewing: unread counts, read marks and lastSeen stay put', async () => {
    const old = new Date(Date.now() - 86_400_000).toISOString();
    await mdb.collection('agents').updateOne({ _id: target.owner.id as never }, { $set: { lastSeen: old } });
    const snapshot = async () => {
      const cols = (await mdb.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name).filter((n) => !n.startsWith('system.') && n !== 'admin_log').sort();
      const out: Record<string, unknown[]> = {};
      for (const c of cols) out[c] = (await mdb.collection(c).find({}).toArray()).filter((d) => String(d._id) !== admin.id).map((d) => JSON.stringify(d)).sort();
      return out;
    };
    const unread = async () => (await as(marker, 'GET', '/conversations/unread')).json;
    const before = await snapshot();
    const unreadBefore = await unread();
    for (const path of ['/me', '/workspaces', '/conversations', `/conversations/agent:${target.agent.id}/messages`, `/agents/${target.agent.id}/open?workspace=${target.owner.workspaceId}`, `/agents/${target.agent.id}`, '/search?q=eyes', '/agents']) {
      expect((await as(marker, 'GET', path)).status, path).toBeLessThan(500);
    }
    expect(await unread()).toEqual(unreadBefore);
    expect(JSON.stringify(unreadBefore)).toContain(target.agent.id);
    const after = await snapshot();
    expect(after).toEqual(before);
    expect((await mdb.collection('agents').findOne({ _id: target.owner.id as never }))?.lastSeen).toBe(old);
  });

  it("logs an admin's look at an agent's actions once per visit, not on every live poll", async () => {
    const path = `/agents/${target.agent.id}/actions`;
    expect((await as(marker, 'GET', path)).status).toBe(200);
    const after = new Date().toISOString();
    expect((await as(marker, 'GET', `${path}?after=${encodeURIComponent(after)}`)).status).toBe(200);
    expect((await as(marker, 'GET', `${path}?after=${encodeURIComponent(after)}`)).status).toBe(200);
    const rows = (await call(target.owner.token, 'GET', path)).json.actions as { kind: string; count: number }[];
    expect(rows.filter((r) => r.kind === 'admin_view').map((r) => r.count)).toEqual([1]);
  });

});
