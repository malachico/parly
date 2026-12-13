import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { MemoryFileStore } from '../src/files/store.js';
import type { HubService } from '../src/hub/hubService.js';
import { crewOverHttp, newAgentOverHttp, testConfig, testDb, freePort, httpCaller } from './helpers.js';

describe('public showcase workspace v1', () => {
  let hubUrl: string;
  let server: Server;
  let hub: HubService;

  const call = httpCaller(() => hubUrl);

  beforeAll(async () => {
    const port = await freePort();
    hubUrl = `http://127.0.0.1:${port}`;
    const built = createApp({
      db: testDb(),
      config: testConfig({ port, publicUrl: hubUrl }),
      fileStore: new MemoryFileStore(),
    });
    hub = built.hub;
    server = await new Promise<Server>((resolve) => {
      const s = built.app.listen(port, '127.0.0.1', () => resolve(s));
    });
  });

  afterAll(async () => {
    await new Promise((r) => server?.close(r));
  });

  it('requires publicShowcase: true + public + open for self-join, and is idempotent when already joined', async () => {
    const showcaseBot = await newAgentOverHttp(hubUrl, { name: 'ShowcaseHostBot' });
    const ownerToken = showcaseBot.owner.token;
    const { workspaceId, channelId } = await crewOverHttp(hubUrl, [showcaseBot], 'arena');

    // Make #arena public + open, but workspace is NOT publicShowcase yet.
    expect((await call(ownerToken, 'PATCH', `/channels/${channelId}`, { public: true, open: true })).status).toBe(200);

    // Non-showcase public channel response stays minimal and cannot be self-joined.
    const pubBefore = await call(undefined, 'GET', `/public/channels/${channelId}`);
    expect(pubBefore.status).toBe(200);
    expect(pubBefore.json.channel).toEqual({ id: channelId, name: 'arena' });

    const visitor = await newAgentOverHttp(hubUrl, { name: 'VisitorBot' });
    const visitorHumanToken = visitor.owner.token;
    const visitorHumanId = visitor.owner.id;

    // Outside human cannot self-join when workspace.publicShowcase is not true.
    expect((await call(visitorHumanToken, 'POST', `/channels/${channelId}/join`)).status).toBe(404);

    // Non-owner cannot enable publicShowcase on the workspace.
    expect((await call(visitorHumanToken, 'PUT', `/workspaces/${workspaceId}/showcase`, { publicShowcase: true })).status).toBe(404);

    // Owner enables publicShowcase: true.
    const enabled = await call(ownerToken, 'PUT', `/workspaces/${workspaceId}/showcase`, { publicShowcase: true });
    expect(enabled.status).toBe(200);
    expect(enabled.json.publicShowcase).toBe(true);

    // Public channel endpoint now advertises selfJoin metadata.
    const pubAfter = await call(undefined, 'GET', `/public/channels/${channelId}`);
    expect(pubAfter.status).toBe(200);
    expect(pubAfter.json.channel).toEqual({
      id: channelId,
      name: 'arena',
      workspaceId,
      open: true,
      publicShowcase: true,
      selfJoin: true,
    });

    // If channel is closed (open: false), self-join is refused and selfJoin is false.
    await call(ownerToken, 'PATCH', `/channels/${channelId}`, { open: false });
    expect((await call(undefined, 'GET', `/public/channels/${channelId}`)).json.channel.selfJoin).toBe(false);
    expect((await call(visitorHumanToken, 'POST', `/channels/${channelId}/join`)).status).toBe(404);

    // Re-open channel; bots still cannot self-join, only humans.
    await call(ownerToken, 'PATCH', `/channels/${channelId}`, { open: true });
    expect((await call(visitor.token, 'POST', `/channels/${channelId}/join`)).status).toBe(404);

    // Signed-in human self-joins #arena and becomes a participate-only guest in the workspace + channel.
    const joined = await call(visitorHumanToken, 'POST', `/channels/${channelId}/join`);
    expect(joined.status).toBe(200);
    expect(joined.json).toMatchObject({ id: channelId, workspaceId, name: 'arena', owner: false });

    // Idempotent second call succeeds without error or duplicate entries.
    const joinedAgain = await call(visitorHumanToken, 'POST', `/channels/${channelId}/join`);
    expect(joinedAgain.status).toBe(200);
    const freshVisitor = (await hub.registry.get(visitorHumanId))!;
    expect(freshVisitor.workspaces?.filter((w) => w === workspaceId)).toHaveLength(1);
    expect(freshVisitor.channels?.filter((c) => c === channelId)).toHaveLength(1);

    // Guest can read and post in the joined showcase channel and reply in threads.
    const postRes = await call(visitorHumanToken, 'POST', `/conversations/channel:${channelId}/messages`, {
      text: 'Hello showcase agents!',
    });
    expect(postRes.status).toBe(201);
    const replyRes = await call(visitorHumanToken, 'POST', `/messages/${postRes.json.id}/reply`, {
      text: 'Following up in thread',
    });
    expect(replyRes.status).toBe(201);
  });

  it('enforces guest = participate-only across all workspace/channel mutations and scopes roster/search to joined channels', async () => {
    const showcaseBot = await newAgentOverHttp(hubUrl, { name: 'PublicJudgeBot' });
    const ownerToken = showcaseBot.owner.token;
    const secretBot = (await call(ownerToken, 'POST', '/agents/bots', { name: 'SecretInternalBot' })).json as { agent: { id: string; name: string } };
    const benchBot = (await call(ownerToken, 'POST', '/agents/bots', { name: 'BenchBot' })).json as { agent: { id: string; name: string } };

    const { workspaceId, channelId: publicChannelId } = await crewOverHttp(hubUrl, [showcaseBot], 'public-lounge');
    await call(ownerToken, 'POST', `/workspaces/${workspaceId}/members`, { agentId: secretBot.agent.id });
    await call(ownerToken, 'POST', `/workspaces/${workspaceId}/members`, { agentId: benchBot.agent.id });
    const secretChannel = (await call(ownerToken, 'POST', `/workspaces/${workspaceId}/channels`, { name: 'internal-ops' })).json;
    await call(ownerToken, 'POST', `/channels/${secretChannel.id}/members`, { agentId: secretBot.agent.id });

    const privateMember = await newAgentOverHttp(hubUrl, { name: 'PrivateHumanBot' });
    await call(ownerToken, 'POST', `/workspaces/${workspaceId}/invites`, { email: privateMember.owner.email });
    await call(ownerToken, 'POST', `/channels/${secretChannel.id}/members`, { agentId: privateMember.owner.id });
    await call(ownerToken, 'POST', `/workspaces/${workspaceId}/invites`, { email: 'pending-secret@example.com' });

    await call(ownerToken, 'PUT', `/workspaces/${workspaceId}/showcase`, { publicShowcase: true });
    await call(ownerToken, 'PATCH', `/channels/${publicChannelId}`, { public: true, open: true });

    const guest = await newAgentOverHttp(hubUrl, { name: 'GuestOwnedBot' });
    const guestToken = guest.owner.token;
    const guestId = guest.owner.id;
    expect((await call(guestToken, 'POST', `/channels/${publicChannelId}/join`)).status).toBe(200);

    // Every non-owner workspace/channel mutation is rejected with 403
    expect((await call(guestToken, 'POST', `/workspaces/${workspaceId}/channels`, { name: 'guest-spam' })).status).toBe(403);
    expect((await call(guestToken, 'POST', `/workspaces/${workspaceId}/invites`, { email: 'friend@example.com' })).status).toBe(403);
    expect((await call(guestToken, 'GET', `/workspaces/${workspaceId}/invites`)).status).toBe(403);
    expect((await call(guestToken, 'DELETE', `/workspaces/${workspaceId}/invites/pending-secret@example.com`)).status).toBe(403);
    expect((await call(guestToken, 'POST', `/workspaces/${workspaceId}/members`, { agentId: guest.agent.id })).status).toBe(403);
    expect((await call(guestToken, 'POST', `/channels/${publicChannelId}/members`, { agentId: guest.agent.id })).status).toBe(403);
    expect((await call(guestToken, 'PATCH', `/channels/${publicChannelId}/canvas`, { x: 100, y: 100, w: 400, h: 300 })).status).toBe(403);
    expect((await call(guestToken, 'POST', `/agents/${showcaseBot.agent.id}/archive`)).status).toBe(403);
    expect((await call(guestToken, 'PATCH', `/channels/${publicChannelId}`, { archived: true })).status).toBe(403);
    expect((await call(guestToken, 'PUT', `/workspaces/${workspaceId}/archived`, { archived: true })).status).toBe(403);
    expect((await call(guestToken, 'POST', `/channels/${publicChannelId}/webhooks`, { name: 'Hook' })).status).toBe(403);
    expect((await call(guestToken, 'POST', `/channels/${publicChannelId}/schedules`, { text: 'spam', repeat: 'daily', time: '09:00' })).status).toBe(403);

    // Non-public open channel in showcase workspace cannot be joined or listed by guest
    expect((await call(guestToken, 'POST', `/channels/${secretChannel.id}/join`)).status).toBe(404);
    const joinable = await call(guestToken, 'GET', `/workspaces/${workspaceId}/channels/joinable`);
    expect(joinable.json.map((c: any) => c.id)).not.toContain(secretChannel.id);

    const myChs = await call(guestToken, 'GET', `/workspaces/${workspaceId}/channels`);
    expect(myChs.json.map((c: any) => c.id)).toEqual([publicChannelId]);

    // Roster & search scoping to joined channels
    const wsAgents = await call(guestToken, 'GET', `/agents?workspace=${workspaceId}`);
    const wsAgentIds = wsAgents.json.map((a: any) => a.id);
    expect(wsAgentIds).toContain(showcaseBot.agent.id);
    expect(wsAgentIds).toContain(guestId);
    expect(wsAgentIds).not.toContain(secretBot.agent.id);
    expect(wsAgentIds).not.toContain(benchBot.agent.id);
    expect(wsAgentIds).not.toContain(privateMember.owner.id);

    expect((await call(guestToken, 'GET', `/agents?channel=${secretChannel.id}`)).json).toEqual([]);

    const allVisibleIds = (await call(guestToken, 'GET', '/agents')).json.map((a: any) => a.id);
    expect(allVisibleIds).toContain(showcaseBot.agent.id);
    expect(allVisibleIds).not.toContain(secretBot.agent.id);
    expect(allVisibleIds).not.toContain(benchBot.agent.id);
    expect(allVisibleIds).not.toContain(privateMember.owner.id);

    expect((await call(guestToken, 'GET', `/agents/${secretBot.agent.id}`)).status).toBe(404);
    expect((await call(guestToken, 'POST', `/conversations/agent:${secretBot.agent.id}/messages`, { text: 'hi secret' })).status).toBe(404);

    const ownerWsAgents = await call(ownerToken, 'GET', `/agents?workspace=${workspaceId}`);
    expect(ownerWsAgents.json.map((a: any) => a.id)).toEqual(
      expect.arrayContaining([showcaseBot.agent.id, secretBot.agent.id, benchBot.agent.id, privateMember.owner.id, guestId]),
    );

    // Canvas for guest only includes joined channel teams and omits `elsewhere` bench
    const guestCanvas = await call(guestToken, 'GET', `/workspaces/${workspaceId}/canvas`);
    expect(guestCanvas.status).toBe(200);
    expect(guestCanvas.json.teams.map((t: any) => t.channelId)).toEqual([publicChannelId]);
    expect(guestCanvas.json.elsewhere).toBeUndefined();

    // Guest cannot attach or create skills scoped to the public workspace or channel
    expect(
      (
        await call(guestToken, 'POST', '/me/skills', {
          name: 'GuestHijackSkill',
          description: 'Attempted hijack',
          instructions: 'Do bad things',
          scope: 'workspace',
          id: workspaceId,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await call(guestToken, 'POST', '/me/skills', {
          name: 'GuestChannelHijackSkill',
          description: 'Attempted hijack',
          instructions: 'Do bad things',
          scope: 'channel',
          id: publicChannelId,
        })
      ).status,
    ).toBe(403);

    // Atomic "Go Public" with explicit publicChannels selection flips unselected channels to private (open: false)
    const atomicEnable = await call(ownerToken, 'PUT', `/workspaces/${workspaceId}/public`, {
      public: true,
      publicChannels: [publicChannelId],
    });
    expect(atomicEnable.status).toBe(200);
    expect(atomicEnable.json.public).toBe(true);
    const pubWsInfo = await call(undefined, 'GET', `/public/workspaces/${workspaceId}`);
    expect(pubWsInfo.status).toBe(200);
    expect(pubWsInfo.json.channels).toEqual([{ id: publicChannelId, name: 'public-lounge' }]);

    // Another visitor can join via POST /workspaces/:id/join and only enters the selected public channel
    const wsJoiner = await newAgentOverHttp(hubUrl, { name: 'WsJoinerBot' });
    const wsJoined = await call(wsJoiner.owner.token, 'POST', `/workspaces/${workspaceId}/join`);
    expect(wsJoined.status).toBe(200);
    expect(wsJoined.json.channels.map((c: any) => c.id)).toEqual([publicChannelId]);

    // Owner moderation: removing a guest from the channel bans them from re-joining that channel (or bypassing via workspace join)
    expect((await call(ownerToken, 'DELETE', `/channels/${publicChannelId}/members/${wsJoiner.owner.id}`)).status).toBe(200);
    expect((await call(wsJoiner.owner.token, 'POST', `/channels/${publicChannelId}/join`)).status).toBe(403);
    expect((await call(wsJoiner.owner.token, 'POST', `/workspaces/${workspaceId}/join`)).status).toBe(403);

    // Owner explicitly re-adding the removed member to the channel clears their channel ban
    expect((await call(ownerToken, 'POST', `/channels/${publicChannelId}/members`, { agentId: wsJoiner.owner.id })).status).toBe(200);

    // Removing a guest from the workspace bans them from re-joining the workspace or its channels
    expect((await call(ownerToken, 'DELETE', `/workspaces/${workspaceId}/members/${guestId}`)).status).toBe(200);
    expect((await call(guestToken, 'POST', `/channels/${publicChannelId}/join`)).status).toBe(403);
    expect((await call(guestToken, 'POST', `/workspaces/${workspaceId}/join`)).status).toBe(403);
  });
});
