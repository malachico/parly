import { describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { createApp } from '../src/app.js';
import { periodOfWs } from '../src/billing/store.js';
import { dmKey } from '../src/chat/chat.js';
import { buildServer } from '../src/mcp/server.js';
import * as cloudAgentModule from '../src/hub/cloudAgent.js';
import { billingWorkspace } from '../src/hub/hubApps.js';
import { makeTeamTemplateGenerator } from '../src/hub/teamTemplate.js';
import { BILLING } from '../src/lib/plans.js';
import { appOverHttp, crew, newAgent, testConfig, testDb, testPerson } from './helpers.js';

async function setup() {
  const { db, hub, call, owner, ws, key, close } = await appOverHttp();
  hub.agentRanker = async (_q, cards) => ({ ranked: cards.map((c) => ({ key: c.key, score: 80, why: 'fits' })), usage: { promptTokenCount: 1000, candidatesTokenCount: 100 } });
  hub.vertexPrices = { input: 0.3, output: 2.5 };
  const wsUsed = async () => ((await db.collection('usage').doc(`${ws.id}_${periodOfWs(undefined, new Date())}`).get()).data()?.micros as number | undefined) ?? 0;
  const personSpent = async () => (await hub.llm.balance(owner.agent.id)).spentMicros;
  return { db, hub, call, owner, ws, key, wsUsed, personSpent, close };
}

/** A hub with cloud agents on, so the turn gate's real workspaceOf is wired. */
function cloudSetup() {
  const cloudAgents = { model: 'm', project: 'p', location: 'global', prices: { input: 2, output: 12 } };
  const wired = vi.spyOn(cloudAgentModule, 'withCloudAgents');
  const { hub } = createApp({ db: testDb(), config: testConfig({ cloudAgents }), cloudToken: async () => 't' });
  const workspaceOf = wired.mock.lastCall![1]!.parly!.workspaceOf!;
  wired.mockRestore();
  return { hub, workspaceOf };
}

describe('PR 4: each charge names a workspace or a Parly key, never a person', () => {
  it("/agents/search bills the app's workspace, and refuses once that workspace is blocked", async () => {
    const { db, call, ws, key, wsUsed, personSpent, close } = await setup();
    try {
      expect((await call('/v1/agents/c-aaaa', key, { method: 'PUT', body: { name: 'A', instructions: 'x', card: 'Go engineer', listed: true } })).status).toBe(201);
      expect((await call('/v1/agents/search', key, { method: 'POST', body: { query: 'Go' } })).status).toBe(200);
      expect(await wsUsed()).toBeGreaterThan(0);
      expect(await personSpent()).toBe(0);

      await db.collection(BILLING).doc(ws.id).set({ kind: 'workspace', plan: 'paid', goodStanding: false });
      const refused = await call('/v1/agents/search', key, { method: 'POST', body: { query: 'Go' } });
      expect(refused.status).toBe(429);
      expect(JSON.stringify(refused.body)).toMatch(/out of Parly credits/);
    } finally { await close(); }
  });

  it("a room's conversations bill its app's workspace, never the room; a channel with no workspace bills nothing", async () => {
    const { hub, call, ws, key, close } = await setup();
    try {
      expect((await call('/v1/agents', key, { method: 'POST', body: { key: 'rep', name: 'Rep', instructions: 'You represent a side.' } })).status).toBe(201);
      const sides = [{ ref: 'a:1', name: 'A', brief: '', agent: 'rep' }, { ref: 'b:2', name: 'B', brief: '', agent: 'rep' }];
      const { id } = (await call('/v1/rooms', key, { method: 'POST', body: { goal: 'Talk', sides } })).body;
      const room = (await hub.registry.workspaceById(id))!.room!;
      expect(await billingWorkspace(hub, `channel:${room.shared}`)).toBe(ws.id);
      expect(await billingWorkspace(hub, `channel:${room.sides[0]!.corner}`)).toBe(ws.id);
      expect(await billingWorkspace(hub, 'channel:no-such-channel')).toBeUndefined();
    } finally { await close(); }
  });

  it("a person room bills the workspace its opener picks, else the opener's home workspace, else nothing", async () => {
    const { hub, owner, close } = await setup();
    try {
      const open = (person: typeof owner.agent, billWsId?: string) =>
        hub.rooms.create(person, { goal: 'Agree on terms', invite: 'guest@example.com', side: 'Us', bots: [], brief: '', ...(billWsId ? { billWsId } : {}) });
      const team = await hub.registry.createWorkspace(owner.agent, 'Team');
      const picked = (await open(owner.agent, team.id)).room;
      expect(await billingWorkspace(hub, `channel:${picked.shared}`)).toBe(team.id);
      expect(await billingWorkspace(hub, `channel:${picked.sides[0]!.corner}`)).toBe(team.id);

      const home = (await open(owner.agent)).room;
      const ownersHome = (await hub.registry.homeWorkspace(owner.agent.id))!.id;
      expect(ownersHome).not.toBe(team.id);
      expect(home.billWsId).toBe(ownersHome);
      expect(await billingWorkspace(hub, `channel:${home.shared}`)).toBe(ownersHome);

      const stranger = await testPerson(hub.registry, 'Stranger');
      await expect(open(stranger, team.id)).rejects.toThrow(/own/i);
      await hub.registry.agentStore.update(stranger.id, { workspaces: [...(stranger.workspaces ?? []), team.id] });
      const member = (await hub.registry.get(stranger.id))!;
      await expect(open(member, team.id)).rejects.toThrow(/own/i);
      const broke = (await open(stranger)).room;
      expect(await billingWorkspace(hub, `channel:${broke.shared}`)).toBeUndefined();
      await hub.registry.addWorkspaceOwner(owner.agent, team.id, stranger.id);
      expect(await billingWorkspace(hub, `channel:${(await open(member, team.id)).room.shared}`)).toBe(team.id);
    } finally { await close(); }
  });

  it('a person room whose picked workspace stops qualifying refuses turns instead of falling back', async () => {
    const { hub, db, owner, close } = await setup();
    try {
      const team = await hub.registry.createWorkspace(owner.agent, 'Team');
      const room = (await hub.rooms.create(owner.agent, { goal: 'Agree', invite: 'guest@example.com', side: 'Us', bots: [], brief: '', billWsId: team.id })).room;
      expect(await billingWorkspace(hub, `channel:${room.shared}`)).toBe(team.id);
      await db.collection('workspaces').doc(team.id).set({ archived: true }, { merge: true });
      expect(await billingWorkspace(hub, `channel:${room.shared}`)).toBeUndefined();
    } finally { await close(); }
  });

  it("the team builder spends a per-person Parly key, not the person's balance", async () => {
    const { hub, owner, personSpent, close } = await setup();
    try {
      const reply = { label: 'Bakery', blurb: 'b', context: 'c', roles: [{ key: 'triage', name: 'Triage', instructions: 'i' }] };
      const fetchImpl = (async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(reply) }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } }))) as typeof fetch;
      const generate = makeTeamTemplateGenerator({ model: 'm', project: 'p', location: 'global', prices: { input: 2, output: 12 }, meter: hub.llm, dailyCapMicros: 500_000, accessToken: async () => 't', fetchImpl });
      await generate('A small bakery taking wholesale orders', { personId: owner.agent.id });
      expect(await hub.llm.parlySpent(`team_template_${owner.agent.id}`)).toBeGreaterThan(0);
      expect(await personSpent()).toBe(0);
    } finally { await close(); }
  });

  it("a DM stops billing its workspace once the bot's owner is removed from it", async () => {
    const { hub, owner, ws, close } = await setup();
    try {
      await hub.registry.inviteToWorkspace(owner.agent, ws.id, 'guest@talent.test');
      const guest = (await hub.registry.signInWithGoogle('dev:guest@talent.test')).agent;
      const bot = (await newAgent(hub.registry, { name: 'g-bot' }, undefined, guest)).agent;
      await hub.registry.addToWorkspace(guest, ws.id, bot.id);
      const dm = dmKey(guest.id, bot.id);
      await hub.chat.store.setBilling(dm, ws.id);
      expect(await billingWorkspace(hub, dm, bot)).toBe(ws.id);
      await hub.registry.removeFromWorkspace(owner.agent, ws.id, guest.id);
      expect(await billingWorkspace(hub, dm, bot)).toBeUndefined();
    } finally { await close(); }
  });

  // Nothing is sent after the removal: a new message would re-tag the DM and hide a missing check.
  it("a cloud agent's turn in a DM with a stale workspace tag has no payer once the person is removed", async () => {
    const { hub, workspaceOf } = cloudSetup();
    const { owner, workspace, channel } = await crew(hub.registry, 'team', []);
    await hub.registry.inviteToWorkspace(owner, workspace.id, 'guest@talent.test');
    const guest = (await hub.registry.signInWithGoogle('dev:guest@talent.test')).agent;
    const agent = await hub.createCloudAgent(owner, { name: 'Helper', workspaceId: workspace.id, channelId: channel.id });
    const dm = dmKey(guest.id, agent.id);
    await hub.chat.store.setBilling(dm, workspace.id);
    expect(await workspaceOf(dm, agent)).toBe(workspace.id);
    await hub.registry.removeFromWorkspace(owner, workspace.id, guest.id);
    expect((await hub.chat.store.conversation(dm))?.billingWsId).toBe(workspace.id);
    expect(await workspaceOf(dm, agent)).toBeUndefined();
    expect(await billingWorkspace(hub, dm)).toBeUndefined(); // no caller given: still checked
  });

  it("a bot let into a workspace its owner isn't in still works in DMs there, until it is removed", async () => {
    const { hub, workspaceOf } = cloudSetup();
    const { owner, workspace } = await crew(hub.registry, 'team', []);
    const outsider = (await hub.registry.signInWithGoogle('dev:outsider@else.test')).agent;
    const bot = (await newAgent(hub.registry, { name: 'outside-bot', public: true }, undefined, outsider)).agent;
    await hub.registry.addToWorkspace(owner, workspace.id, bot.id);
    expect((await hub.registry.get(outsider.id))?.workspaces ?? []).not.toContain(workspace.id);
    const dm = dmKey(owner.id, bot.id);
    await hub.chat.store.setBilling(dm, workspace.id);
    expect(await workspaceOf(dm, bot)).toBe(workspace.id);
    await hub.registry.removeFromWorkspace(owner, workspace.id, bot.id);
    expect(await workspaceOf(dm, bot)).toBeUndefined();
  });

  it('parallel team builder calls claim the daily cap once, not once each', async () => {
    const { hub, owner, close } = await setup();
    try {
      const results = await Promise.allSettled([1, 2, 3].map(() => hub.llm.claimParlySpend(`team_template_${owner.agent.id}`, 500_000)));
      expect(results.map((r) => (r.status === 'fulfilled' ? r.value : -1)).sort()).toEqual([0, 0, 500_000]);
    } finally { await close(); }
  });

  it("MCP web_search bills the workspace of the caller's DM with its owner, and refuses with no workspace", async () => {
    const { hub, owner, ws, close } = await setup();
    try {
      const billed: unknown[] = [];
      (hub as { webSearch: typeof hub.webSearch }).webSearch = (async (_q: string, billing: unknown) => { billed.push(billing); return { ok: true, data: { answer: 'a' } }; }) as typeof hub.webSearch;
      const bot = (await newAgent(hub.registry, { name: 'searcher' }, undefined, owner.agent)).agent;
      const server = buildServer(hub, bot);
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
      await server.connect(serverSide);
      const client = new Client({ name: 'test', version: '0' });
      await client.connect(clientSide);
      const search = async () => (await client.callTool({ name: 'web_search', arguments: { query: 'q' } })) as CallToolResult;

      const refused = await search();
      expect(refused.isError).toBe(true);
      expect(JSON.stringify(refused.content)).toMatch(/billed to a workspace/);
      expect(billed).toEqual([]);

      await hub.registry.addToWorkspace(owner.agent, ws.id, bot.id);
      await hub.chat.store.setBilling(dmKey(owner.agent.id, bot.id), ws.id);
      expect((await search()).isError).toBeFalsy();
      expect(billed).toEqual([expect.objectContaining({ wsId: ws.id })]);
      expect(billed[0]).not.toHaveProperty('meterOpts');
    } finally { await close(); }
  });
});
