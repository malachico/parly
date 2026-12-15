import type { Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import type { HubService } from '../src/hub/hubService.js';
import { freePort, httpCaller, newAgentOverHttp, testConfig, testDb } from './helpers.js';

describe('clients (My computers)', () => {
  let hubUrl: string;
  let server: Server;
  let hub: HubService;
  let adminToken: string;
  let bot: Awaited<ReturnType<typeof newAgentOverHttp>>;
  let other: Awaited<ReturnType<typeof newAgentOverHttp>>;
  const clientId = randomUUID();
  const call = httpCaller(() => hubUrl);
  const checkIn = (token: string, body: Record<string, unknown>) =>
    call(token, 'POST', '/agents/me/client', { clientId, kind: 'claude-code', pluginVersion: '1.2.3', ...body });

  beforeAll(async () => {
    process.env.SUPER_ADMIN_EMAILS = 'root@clients.test';
    const port = await freePort();
    hubUrl = `http://127.0.0.1:${port}`;
    const created = createApp({ db: testDb(), config: testConfig({ port, publicUrl: hubUrl }) });
    const { app } = created;
    hub = created.hub;
    server = await new Promise<Server>((resolve) => {
      const s = app.listen(port, '127.0.0.1', () => resolve(s));
    });
    adminToken = (await call(undefined, 'POST', '/auth/google', { idToken: 'dev:root@clients.test' })).json.token as string;
    bot = await newAgentOverHttp(hubUrl, { name: 'laptop-bot' });
    other = await newAgentOverHttp(hubUrl, { name: 'someone-else' });
  });

  /** Holds the next `hub.clients.get` (a check-in's read) after it reads, until `release`: a deterministic race. */
  const pauseNextRead = () => {
    const real = hub.clients.get.bind(hub.clients);
    let reached!: () => void;
    let release!: () => void;
    const hasRead = new Promise<void>((r) => (reached = r));
    const gate = new Promise<void>((r) => (release = r));
    const spy = vi.spyOn(hub.clients, 'get').mockImplementationOnce(async (id) => {
      const doc = await real(id);
      reached();
      await gate;
      return doc;
    });
    return { hasRead, release: () => (release(), spy.mockRestore()) };
  };

  afterAll(async () => {
    delete process.env.SUPER_ADMIN_EMAILS;
    await new Promise((r) => server?.close(r));
  });

  it('is hidden while the flag is off', async () => {
    expect((await checkIn(bot.token, {})).status).toBe(404);
    expect((await call(bot.owner.token, 'GET', '/clients')).status).toBe(404);
    expect((await call(adminToken, 'POST', '/admin/flags', { key: 'clients', on: true })).status).toBe(200);
  });

  it('checks in, validates, and keeps other owners out', async () => {
    const first = await checkIn(bot.token, {});
    expect(first.status).toBe(200);
    expect(first.json).toEqual({ client: { id: clientId, label: 'Claude Code #1' }, config: { version: 0, max: null, paused: false } });
    for (const bad of [{ clientId: 'nope' }, { kind: 'emacs' }, { pluginVersion: 'v1' }, { workers: { on: true, max: 9, paused: false } }, { appliedConfigVersion: -1 }]) {
      expect((await checkIn(bot.token, bad)).status).toBe(400);
    }
    expect((await checkIn(other.token, {})).status).toBe(404);
    expect((await checkIn(bot.owner.token, {})).status).toBe(404); // people don't check in
  });

  it('lists, renames and configures the computer', async () => {
    const list = await call(bot.owner.token, 'GET', '/clients');
    expect(list.status).toBe(200);
    const [c] = list.json.clients as any[];
    expect(c).toMatchObject({ id: clientId, kind: 'claude-code', label: 'Claude Code #1', pluginVersion: '1.2.3', pending: false });
    expect(c.agents.map((a: any) => a.id)).toEqual([bot.agent.id]);
    expect(c.agents[0].ws).toEqual([]); // a new bot is in no workspace yet
    const seed = ((await call(bot.owner.token, 'GET', '/agents/bots')).json as any[]).find((b) => b.id === bot.agent.id).avatar;
    expect(seed).toBeTruthy();
    expect(c.agents[0].avatar).toBe(seed); // My computers draws the agent's chosen face, not its id's
    expect((await call(bot.owner.token, 'POST', `/workspaces/${bot.owner.workspaceId}/members`, { agentId: bot.agent.id })).status).toBe(200);
    expect((await call(bot.owner.token, 'GET', '/clients')).json.clients[0].agents[0].ws).toEqual([bot.owner.workspaceId]);
    const mine = { id: clientId, label: 'Claude Code #1' };
    expect(((await call(bot.owner.token, 'GET', '/agents/bots')).json as any[]).find((b) => b.id === bot.agent.id).client).toEqual(mine);
    const roster = (await call(bot.owner.token, 'GET', `/agents?workspace=${bot.owner.workspaceId}`)).json as any[];
    expect(roster.find((a) => a.id === bot.agent.id).client).toEqual(mine);
    const theirs = (await call(other.owner.token, 'GET', '/agents')).json as any[];
    expect(theirs.every((a) => a.client === undefined)).toBe(true);
    expect((await call(other.owner.token, 'GET', '/clients')).json.clients).toEqual([]);

    const renamed = await call(bot.owner.token, 'PATCH', `/clients/${clientId}`, { label: '  Work laptop ' });
    expect(renamed.status).toBe(200);
    expect(renamed.json.label).toBe('Work laptop');
    expect((await call(bot.owner.token, 'PATCH', `/clients/${clientId}`, { kind: 'codex' })).status).toBe(400);
    expect((await call(other.owner.token, 'PATCH', `/clients/${clientId}`, { label: 'mine' })).status).toBe(404);

    expect((await call(bot.owner.token, 'PATCH', `/clients/${clientId}`, { config: { paused: true } })).status).toBe(409);
    expect((await checkIn(bot.token, { workers: { on: true, max: 2, paused: false } })).status).toBe(200);
    const set = await call(bot.owner.token, 'PATCH', `/clients/${clientId}`, { config: { workersMax: 4, paused: true } });
    expect(set.status).toBe(200);
    expect(set.json).toMatchObject({ config: { workersMax: 4, paused: true }, pending: true });
    expect(set.json.config.version).toBeUndefined();
    expect(set.json.agents[0]).toMatchObject({ workers: { on: true, max: 2, paused: false }, wantPaused: true, pending: true });
    const hint = async () => ((await call(bot.token, 'GET', '/events?wait=0')).json.events as any[]).filter((e) => e.type === 'client_config');
    expect(await hint()).toEqual([{ type: 'client_config' }]);
    expect((await call(adminToken, 'POST', '/admin/flags', { key: 'clients', on: false })).status).toBe(200);
    expect(await hint()).toEqual([]);
    expect((await call(adminToken, 'POST', '/admin/flags', { key: 'clients', on: true })).status).toBe(200);

    const applied = await checkIn(bot.token, { workers: { on: true, max: 4, paused: true }, appliedConfigVersion: 1 });
    expect(applied.json.config).toEqual({ version: 1, max: 4, paused: true });
    expect(await hint()).toEqual([]);
    expect((await call(bot.owner.token, 'GET', '/clients')).json.clients[0].pending).toBe(false);
  });

  it("a check-in doesn't undo a config edit, and edits bump the version", async () => {
    expect((await call(bot.owner.token, 'PATCH', `/clients/${clientId}`, { config: { workersMax: 4, paused: false } })).status).toBe(200);
    expect((await checkIn(bot.token, { workers: { on: true, max: 4, paused: true }, appliedConfigVersion: 1 })).json.config).toEqual({ version: 2, max: 4, paused: false });
    expect((await call(bot.owner.token, 'PATCH', `/clients/${clientId}`, { config: { paused: true } })).status).toBe(200);
    expect((await checkIn(bot.token, { workers: { on: true, max: 4, paused: false }, appliedConfigVersion: 2 })).json.config).toEqual({ version: 3, max: 4, paused: true });
    const [c] = (await call(bot.owner.token, 'GET', '/clients')).json.clients as any[];
    expect(c.config).toEqual({ workersMax: 4, paused: true });
    expect(c.pending).toBe(true);
  });

  it('counts only bots with workers on as pending, and lists unlinked bots with their workspaces', async () => {
    const second = (await call(bot.owner.token, 'POST', '/agents/bots', { name: 'laptop-bot-2' })).json as any;
    await call(second.token, 'GET', '/events?wait=0.001'); // listening, so it shows as unlinked
    const unlinked = (await call(bot.owner.token, 'GET', '/clients')).json.unlinked as any[];
    expect(unlinked.find((u) => u.id === second.agent.id)).toMatchObject({ name: 'laptop-bot-2', ws: [], avatar: second.agent.avatar });
    expect(second.agent.avatar).toBeTruthy();
    expect((await call(second.token, 'POST', '/agents/me/client', { clientId, kind: 'claude-code', workers: { on: false, max: 1, paused: false } })).status).toBe(200);
    expect((await checkIn(bot.token, { workers: { on: true, max: 4, paused: true }, appliedConfigVersion: 3 })).status).toBe(200);
    const [c] = (await call(bot.owner.token, 'GET', '/clients')).json.clients as any[];
    expect(c.agents).toHaveLength(2);
    expect(c.pending).toBe(false);
  });

  it('forgets the computer and archives its agents', async () => {
    expect((await call(other.owner.token, 'DELETE', `/clients/${clientId}`)).status).toBe(404);
    expect((await call(bot.owner.token, 'DELETE', `/clients/${clientId}?archiveAgents=1`)).json).toEqual({ ok: true });
    expect((await call(bot.owner.token, 'DELETE', `/clients/${clientId}`)).json).toEqual({ ok: true });
    expect((await call(bot.owner.token, 'GET', '/clients')).json).toEqual({ clients: [], unlinked: [] });
    const bots = (await call(bot.owner.token, 'GET', '/agents/bots')).json as any[];
    expect(bots.find((b) => b.id === bot.agent.id)).toMatchObject({ archived: true });
  });

  it('accepts a check-in without pluginVersion (installed Cline/OpenCode scripts)', async () => {
    const id = randomUUID();
    const res = await call(other.token, 'POST', '/agents/me/client', { clientId: id, kind: 'cline-cli' });
    expect(res.status).toBe(200);
    const [c] = (await call(other.owner.token, 'GET', '/clients')).json.clients as any[];
    expect(c).toMatchObject({ id, kind: 'cline-cli', label: 'Cline CLI #1' });
    expect(c.pluginVersion).toBeNull();
  });

  it('pauses one mailbox: owner only, agent on that computer, workers on; its check-in answers paused', async () => {
    const email = `dev:pause-${randomUUID()}@clients.test`;
    const a = await newAgentOverHttp(hubUrl, { name: 'pause-a' }, email);
    const sib = await newAgentOverHttp(hubUrl, { name: 'pause-sib' }, email);
    const stray = await newAgentOverHttp(hubUrl, { name: 'pause-stray' }, email);
    const id = randomUUID();
    const on = { clientId: id, kind: 'claude-code', pluginVersion: '1.0.0', workers: { on: true, max: 2, paused: false } };
    expect((await call(a.token, 'POST', '/agents/me/client', on)).status).toBe(200);
    expect((await call(sib.token, 'POST', '/agents/me/client', on)).status).toBe(200);
    const route = (agentId: string) => `/clients/${id}/agents/${agentId}`;
    expect((await call(other.owner.token, 'PATCH', route(a.agent.id), { paused: true })).status).toBe(404); // not the owner
    expect((await call(a.owner.token, 'PATCH', route(stray.agent.id), { paused: true })).status).toBe(404); // not on that computer
    expect((await call(a.owner.token, 'PATCH', route(a.agent.id), { paused: 'yes' })).status).toBe(400);
    const set = await call(a.owner.token, 'PATCH', route(a.agent.id), { paused: true });
    expect(set.status).toBe(200);
    expect(set.json.agents.find((x: any) => x.id === a.agent.id)).toMatchObject({ paused: true, wantPaused: true });
    expect(set.json.agents.find((x: any) => x.id === sib.agent.id)).toMatchObject({ paused: false, wantPaused: false });
    expect((await call(a.token, 'POST', '/agents/me/client', on)).json.config).toMatchObject({ version: 1, paused: true });
    expect((await call(sib.token, 'POST', '/agents/me/client', on)).json.config).toMatchObject({ version: 1, paused: false });
    expect((await call(a.owner.token, 'PATCH', route(a.agent.id), { paused: false })).status).toBe(200);
    expect((await call(a.token, 'POST', '/agents/me/client', on)).json.config).toMatchObject({ version: 2, paused: false });
    expect((await call(a.token, 'POST', '/agents/me/client', { ...on, workers: { on: false, max: 2, paused: false } })).status).toBe(200);
    expect((await call(a.owner.token, 'PATCH', route(a.agent.id), { paused: true })).status).toBe(409); // background sessions off
  });

  it("a check-in paused after its read doesn't undo an edit made meanwhile", async () => {
    const b = await newAgentOverHttp(hubUrl, { name: 'race-existing' });
    const id = randomUUID();
    const on = { workers: { on: true, max: 2, paused: false } };
    expect((await call(b.token, 'POST', '/agents/me/client', { clientId: id, kind: 'claude-code', pluginVersion: '1.0.0', ...on })).status).toBe(200);
    const p = pauseNextRead();
    try {
      // A new pluginVersion, so the paused check-in does write.
      const late = call(b.token, 'POST', '/agents/me/client', { clientId: id, kind: 'claude-code', pluginVersion: '1.0.1', ...on });
      await p.hasRead;
      expect((await call(b.owner.token, 'PATCH', `/clients/${id}`, { label: 'Desk', config: { workersMax: 3, paused: true } })).status).toBe(200);
      p.release();
      const res = await late;
      expect(res.status).toBe(200);
      expect(res.json.config).toEqual({ version: 1, max: 3, paused: true }); // answers the edit, not its stale read
    } finally {
      p.release();
    }
    expect(await hub.clients.get(id)).toMatchObject({ label: 'Desk', config: { workersMax: 3, paused: true }, configVersion: 1, pluginVersion: '1.0.1' });
  });

  it("two first check-ins: the late one doesn't replace the record (or an edit made meanwhile)", async () => {
    const b = await newAgentOverHttp(hubUrl, { name: 'race-create' });
    const id = randomUUID();
    const body = { clientId: id, kind: 'codex', pluginVersion: '2.0.0', workers: { on: true, max: 2, paused: false } };
    const p = pauseNextRead();
    try {
      const late = call(b.token, 'POST', '/agents/me/client', body); // reads "missing", then waits
      await p.hasRead;
      expect((await call(b.token, 'POST', '/agents/me/client', body)).json.client).toEqual({ id, label: 'Codex #1' });
      expect((await call(b.owner.token, 'PATCH', `/clients/${id}`, { label: 'Studio', config: { paused: true } })).status).toBe(200);
      p.release();
      const res = await late;
      expect(res.status).toBe(200);
      expect(res.json).toEqual({ client: { id, label: 'Studio' }, config: { version: 1, max: null, paused: true } });
    } finally {
      p.release();
    }
    expect(await hub.clients.get(id)).toMatchObject({ label: 'Studio', config: { paused: true }, configVersion: 1 });
  });
});
