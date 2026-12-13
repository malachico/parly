import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { dmKey, threadKey } from '../src/chat/chat.js';
import { COLLECTIONS } from '../src/db/types.js';
import type { HubService } from '../src/hub/hubService.js';
import { freePort, httpCaller, testConfig, testDb, testPerson } from './helpers.js';

async function start(flag: boolean): Promise<{ hub: HubService; server: Server; url: string }> {
  const db = testDb();
  if (flag) await db.collection(COLLECTIONS.settings).doc('flags').set({ agentActivity: true }, { merge: true });
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const { app, hub } = createApp({ db, config: testConfig({ port, publicUrl: url }) });
  const server = await new Promise<Server>((resolve) => { const s = app.listen(port, '127.0.0.1', () => resolve(s)); });
  return { hub, server, url };
}

/** A workspace with an open channel (the viewer, busy and idle are in it) and a private one only `secret` is in. */
async function office(hub: HubService, name: string) {
  const r = hub.registry;
  const owner = await testPerson(r, `${name}-owner`);
  const workspace = await r.createWorkspace(owner, name);
  const open = await r.createChannel(owner, workspace.id, `${name}-open`);
  const hidden = await r.createChannel(owner, workspace.id, `${name}-hidden`);
  const bot = async (n: string, channelId: string) => {
    const { agent, token } = await r.createBot(owner, { name: `${name}-${n}` });
    await r.addToWorkspace(owner, workspace.id, agent.id);
    await r.addToChannel(owner, channelId, agent.id);
    return { agent: (await r.get(agent.id))!, token };
  };
  const viewer = await bot('viewer', open.id);
  const idle = await bot('idle', open.id);
  const busy = await bot('busy', open.id);
  const secret = await bot('secret', hidden.id);
  return { owner, workspace, open, hidden, viewer, idle, busy, secret };
}

describe('GET /agents/activity, flag off', () => {
  let ctx: Awaited<ReturnType<typeof start>>;
  const call = httpCaller(() => ctx.url);
  beforeAll(async () => { ctx = await start(false); });
  afterAll(() => new Promise<void>((done) => ctx.server.close(() => done())));

  it('is not found, and the day has no live', async () => {
    const o = await office(ctx.hub, 'aa-off');
    expect((await call(o.viewer.token, 'GET', `/agents/activity?workspace=${o.workspace.id}`)).status).toBe(404);
    const day = await call(o.viewer.token, 'GET', `/agents/${o.busy.agent.id}/day`);
    expect(day.status).toBe(200);
    expect(day.json).not.toHaveProperty('live');
  });

  it('the canvas carries no live', async () => {
    const o = await office(ctx.hub, 'aa-cv-off');
    await ctx.hub.setStatus(o.busy.agent, `channel:${o.open.id}`, 'reviewing');
    const res = await call(o.viewer.token, 'GET', `/workspaces/${o.workspace.id}/canvas`);
    expect(res.status).toBe(200);
    for (const a of res.json.agents) expect(a).not.toHaveProperty('live');
  });
});

describe('GET /agents/activity, flag on', () => {
  let ctx: Awaited<ReturnType<typeof start>>;
  const call = httpCaller(() => ctx.url);
  beforeAll(async () => { ctx = await start(true); });
  afterAll(() => new Promise<void>((done) => ctx.server.close(() => done())));

  it('needs a workspace', async () => {
    const o = await office(ctx.hub, 'aa-ws');
    expect((await call(o.viewer.token, 'GET', '/agents/activity')).status).toBe(400);
  });

  it('working first, idle last; a private conversation shows only that it is working, with no text or title', async () => {
    const o = await office(ctx.hub, 'aa-on');
    const post = (await ctx.hub.send(o.owner, { channel: o.open.id }, [{ text: 'build broke' }])).message;
    await ctx.hub.setStatus(o.secret.agent, `channel:${o.hidden.id}`, 'secret plans');
    await ctx.hub.setStatus(o.busy.agent, threadKey(o.open.id, post.id), 'running the tests');

    const res = await call(o.viewer.token, 'GET', `/agents/activity?workspace=${o.workspace.id}`);
    expect(res.status).toBe(200);
    const rows = res.json.agents as Array<Record<string, any>>;
    const ids = rows.map((r) => r.agentId);
    // Both working (newest first), then the idle ones.
    expect(ids.slice(0, 2)).toEqual([o.busy.agent.id, o.secret.agent.id]);
    expect(ids).toContain(o.idle.agent.id);
    expect(ids.indexOf(o.idle.agent.id)).toBeGreaterThan(1);
    expect(rows.find((r) => r.agentId === o.idle.agent.id)!.live).toEqual([]);
    expect(ids).not.toContain(o.owner.id);

    const busy = rows[0]!;
    expect(busy.live).toMatchObject([{ conversation: threadKey(o.open.id, post.id), thread: post.id, title: o.open.name, state: 'working', text: 'running the tests' }]);
    expect(busy.live[0].at).toEqual(expect.any(String));
    expect(busy.live[0].since).toEqual(expect.any(String));
    expect(busy.status).toMatchObject({ text: 'running the tests' });

    const secret = rows[1]!;
    expect(secret.live).toEqual([{ private: true, state: 'working', at: expect.any(String), ...(secret.live[0].since ? { since: expect.any(String) } : {}), ...(secret.live[0].source ? { source: expect.any(String) } : {}) }]);
    expect(JSON.stringify(secret)).not.toContain('secret plans');
    expect(JSON.stringify(secret)).not.toContain(o.hidden.id);
    expect(JSON.stringify(secret)).not.toContain(o.hidden.name);
  });

  it("an agent's day carries live, redacted the same way", async () => {
    const o = await office(ctx.hub, 'aa-day');
    await ctx.hub.setStatus(o.secret.agent, `channel:${o.hidden.id}`, 'secret plans');
    await ctx.hub.setStatus(o.busy.agent, `channel:${o.open.id}`, 'reviewing');
    const busy = await call(o.viewer.token, 'GET', `/agents/${o.busy.agent.id}/day`);
    expect(busy.json.live).toMatchObject([{ conversation: `channel:${o.open.id}`, title: o.open.name, state: 'working', text: 'reviewing' }]);
    const secret = await call(o.viewer.token, 'GET', `/agents/${o.secret.agent.id}/day`);
    expect(secret.status).toBe(200);
    expect(secret.json.live).toMatchObject([{ private: true, state: 'working' }]);
    expect(JSON.stringify(secret.json.live)).not.toContain('secret plans');
  });

  it('a direct message is titled with the other side', async () => {
    const o = await office(ctx.hub, 'aa-dm');
    await ctx.hub.setStatus(o.busy.agent, dmKey(o.busy.agent.id, o.viewer.agent.id), 'answering you');
    const rows = (await call(o.viewer.token, 'GET', `/agents/activity?workspace=${o.workspace.id}`)).json.agents as Array<Record<string, any>>;
    expect(rows[0]).toMatchObject({ agentId: o.busy.agent.id, live: [{ title: o.viewer.agent.name, state: 'working', text: 'answering you' }] });
  });

  it("the canvas gives each agent its live lines, a private conversation's redacted", async () => {
    const o = await office(ctx.hub, 'aa-cv');
    await ctx.hub.registry.addToChannel(o.owner, o.open.id, o.secret.agent.id);
    await ctx.hub.setStatus(o.secret.agent, `channel:${o.hidden.id}`, 'secret plans');
    await ctx.hub.setStatus(o.busy.agent, `channel:${o.open.id}`, 'reviewing');
    const res = await call(o.viewer.token, 'GET', `/workspaces/${o.workspace.id}/canvas`);
    expect(res.status).toBe(200);
    const of = (id: string) => (res.json.agents as Array<Record<string, any>>).find((a) => a.id === id)!;
    expect(of(o.busy.agent.id).live).toMatchObject([{ conversation: `channel:${o.open.id}`, state: 'working', text: 'reviewing' }]);
    expect(of(o.idle.agent.id).live).toEqual([]);
    expect(of(o.secret.agent.id).live).toMatchObject([{ private: true, state: 'working' }]);
    expect(JSON.stringify(res.json)).not.toContain('secret plans');
  });
});
