import { CREDIT_MICROS } from '../src/lib/plans.js';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { dmKey } from '../src/chat/chat.js';
import { createApp } from '../src/app.js';
import { testConfig, testDb, testPerson } from './helpers.js';

describe('your apps, from the apps side', () => {
  it('shows each connected app with your agents: who may use it, and how they have (count, last tool)', async () => {
    const composioFetch = (async (url: string) => {
      const u = new URL(url);
      if (u.pathname.endsWith('/connected_accounts')) return Response.json({ items: [{ id: 'ca_lin', status: 'ACTIVE', toolkit: { slug: 'linear' } }, { id: 'ca_sl', status: 'INITIATED', toolkit: { slug: 'slack' } }] });
      if (u.pathname.endsWith('/toolkits')) return Response.json({ items: [{ slug: 'linear', name: 'Linear', meta: { logo: 'https://logo.test/lin.png' }, composio_managed_auth_schemes: ['OAUTH2'] }] });
      if (u.pathname.endsWith('/tools/LINEAR_LIST_ISSUES')) return Response.json({ slug: 'LINEAR_LIST_ISSUES', description: 'List issues' });
      if (u.pathname.endsWith('/tools/execute/LINEAR_LIST_ISSUES')) return Response.json({ successful: true, data: { items: [] } });
      return Response.json({ items: [] });
    }) as typeof fetch;
    const { hub } = createApp({ db: testDb(), config: testConfig({ composioApiKey: 'ak_test', cloudAgents: { model: 'm', project: 'p', location: 'global', prices: { input: 2, output: 12 } } }), composioFetch, cloudToken: async () => 't' });
    // Legacy (no seat plans): the owner pays. cloudAgents in the config turns plans on.
    (hub.registry as { plans: boolean }).plans = false;
    const person = await testPerson(hub.registry, 'Yael');
    const { agent: tool } = await hub.registry.createBot(person, { name: 'MyCodex' });
    const { agent: idle } = await hub.registry.createBot(person, { name: 'Idle' });
    await hub.setAgentTools(person, tool.id, { toolkits: ['linear'], write: [] });

    const out = await hub.appTool((await hub.registry.get(tool.id))!, 'run_tool', { tool: 'LINEAR_LIST_ISSUES', arguments: {} });
    expect(out).toMatchObject({ ok: true });
    await hub.appTool((await hub.registry.get(tool.id))!, 'run_tool', { tool: 'LINEAR_LIST_ISSUES', arguments: {} });

    const [linear] = await hub.myApps(person);
    expect(linear).toMatchObject({ toolkit: 'linear', name: 'Linear', logo: 'https://logo.test/lin.png', account: { id: 'ca_lin', status: 'ACTIVE' } });
    const byName = Object.fromEntries(linear!.agents.map((a) => [a.name, a]));
    expect(byName.MyCodex).toMatchObject({ enabled: true, write: false, use: { uses: 2, lastTool: 'LINEAR_LIST_ISSUES' } });
    expect(byName.Idle).toMatchObject({ enabled: false });
    expect(byName.Idle!.use).toBeUndefined();
    // Its history: each run, newest first (tool, time, outcome; no arguments or results).
    const history = await hub.appHistory(person, tool.id, 'linear');
    expect(history.map((h) => [h.tool, h.ok])).toEqual([
      ['LINEAR_LIST_ISSUES', true],
      ['LINEAR_LIST_ISSUES', true],
    ]);
    expect(Object.keys(history[0]!).sort()).toEqual(['at', 'ok', 'tool']);
    await expect(hub.appHistory(await testPerson(hub.registry, 'Other'), tool.id, 'linear')).rejects.toThrow(/No bot/);
    expect(idle.id).toBeTruthy();
    // An app that isn't connected isn't listed, even if an agent may use it.
    await hub.setAgentTools(person, idle.id, { toolkits: ['gmail'], write: [] });
    expect((await hub.myApps(person)).map((a) => a.toolkit)).toEqual(['linear']);
    // Each app action that works costs its owner 0.1 credit; with none left, apps pause.
    expect((await hub.llm.balance(person.id)).spentMicros).toBe(2 * CREDIT_MICROS / 10);
    await hub.llm.charge(person.id, 1_000_000);
    expect(await hub.appTool((await hub.registry.get(tool.id))!, 'run_tool', { tool: 'LINEAR_LIST_ISSUES', arguments: {} })).toMatchObject({ ok: false, error: expect.stringMatching(/credits .* used up/) });
  });
});

describe('app runs on seat plans', () => {
  it('bill the conversation workspace, never the person; no workspace or a blocked one refuses', async () => {
    const composioFetch = (async (url: string) => {
      const u = new URL(url);
      if (u.pathname.endsWith('/connected_accounts')) return Response.json({ items: [{ id: 'ca_lin', status: 'ACTIVE', toolkit: { slug: 'linear' } }] });
      if (u.pathname.endsWith('/tools/LINEAR_LIST_ISSUES')) return Response.json({ slug: 'LINEAR_LIST_ISSUES', description: 'List issues' });
      if (u.pathname.endsWith('/tools/execute/LINEAR_LIST_ISSUES')) return Response.json({ successful: true, data: { items: [] } });
      return Response.json({ items: [] });
    }) as typeof fetch;
    const db = testDb();
    const { app, hub } = createApp({ db, config: testConfig({ composioApiKey: 'ak_test', cloudAgents: { model: 'm', project: 'p', location: 'global', prices: { input: 2, output: 12 } } }), composioFetch, cloudToken: async () => 't' });
    const person = await testPerson(hub.registry, 'Yael');
    const ws = await hub.registry.createWorkspace(person, 'team');
    const { agent, token } = await hub.registry.createBot(person, { name: 'MyCodex' });
    await hub.setAgentTools(person, agent.id, { toolkits: ['linear'], write: [] });
    const run = async () => hub.appTool((await hub.registry.get(agent.id))!, 'run_tool', { tool: 'LINEAR_LIST_ISSUES', arguments: {} });
    const spend = vi.spyOn(hub.llm.store, 'spendWs');

    // No billable workspace for its DM → refused, nothing charged.
    expect(await run()).toMatchObject({ ok: false, error: expect.stringMatching(/Apps run in a channel/) });
    expect(spend).not.toHaveBeenCalled();

    await hub.registry.addToWorkspace(person, ws.id, agent.id);
    await db.collection('conversations').doc(dmKey(person.id, agent.id)).set({ billingWsId: ws.id }, { merge: true });
    expect(await run()).toMatchObject({ ok: true });
    expect(spend).toHaveBeenCalledWith(ws.id, CREDIT_MICROS / 10, undefined, undefined, agent.id);
    expect((await hub.llm.balance(person.id)).spentMicros).toBe(0);

    // Live in a channel → that channel's workspace pays.
    const channel = await hub.registry.createChannel(person, ws.id, 'apps-here');
    const ofAgent = vi.spyOn(hub.chat.activity!, 'ofAgent').mockResolvedValue([{ conversationId: `channel:${channel.id}` } as never]);
    expect(await run()).toMatchObject({ ok: true });
    expect(spend).toHaveBeenLastCalledWith(ws.id, CREDIT_MICROS / 10, undefined, undefined, agent.id);

    // A hosted agent names its turn: that turn's conversation pays, though it is live in the first workspace too.
    const second = await hub.registry.createWorkspace(person, 'second');
    await hub.registry.addToWorkspace(person, second.id, agent.id);
    const there = `channel:${(await hub.registry.createChannel(person, second.id, 'turn-here')).id}`;
    const server: Server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    const post = async (turnId: string, name: string, args: object) => {
      const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'x-parly-turn': turnId },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      });
      expect(((await res.json()) as { result: { isError?: boolean } }).result.isError).toBeFalsy();
    };
    const viaMcp = async (turnId: string) => {
      await post(turnId, 'run_tool', { tool: 'LINEAR_LIST_ISSUES', arguments: {} });
      return spend.mock.lastCall![0];
    };
    const search = vi.fn(async (_query: string, _opts: { wsId?: string }) => ({ ok: true, data: {} }));
    Object.assign(hub, { webSearch: search });
    const searchPayer = async (turnId: string) => {
      await post(turnId, 'web_search', { query: 'parly' });
      return search.mock.lastCall![1].wsId;
    };
    try {
      const mine = await hub.llm.store.mintTurn({ agentId: agent.id, conversationId: there, wsId: second.id });
      const others = await hub.llm.store.mintTurn({ agentId: 'someone-else', conversationId: there, wsId: second.id });
      expect(await viaMcp(mine)).toBe(second.id);
      expect(await viaMcp(others)).toBe(ws.id);
      expect(await viaMcp('no-such-turn')).toBe(ws.id);
      expect(await searchPayer(mine)).toBe(second.id);
      expect(await searchPayer(others)).toBe(ws.id);
      await hub.llm.store.closeTurn(mine);
      expect(await viaMcp(mine)).toBe(ws.id);
    } finally {
      server.closeAllConnections();
      server.close();
    }
    ofAgent.mockRestore();

    vi.spyOn(hub.llm.store, 'wsBlocked').mockResolvedValue(true);
    expect(await run()).toMatchObject({ ok: false, error: expect.stringMatching(/workspace's Parly credits/) });
    expect(spend).toHaveBeenCalledTimes(6);
  });
});
