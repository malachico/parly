import { beforeAll, describe, expect, it } from 'vitest';
import { createHub } from '../src/app.js';
import type { InboxItem } from '../src/chat/chatService.js';
import type { AgentRecord } from '../src/registry/types.js';
import { crew, testConfig, testDb, testPerson } from './helpers.js';

describe('a room shares no membership or inherited context with its host', () => {
  const hub = createHub({ db: testDb(), config: testConfig() });
  let host: Awaited<ReturnType<typeof crew>>;
  let guest: AgentRecord;
  let guestAgent: AgentRecord;
  let moderator: AgentRecord;
  let hostAgent: AgentRecord;
  let roomId: string;
  let shared: string;
  let item: InboxItem;
  let hostSkillId: string;
  let agentSkillId: string;
  let roomSkillId: string;

  beforeAll(async () => {
    host = await crew(hub.registry, 'Host private workspace', ['Host speaker', 'Host private staff']);
    guest = await testPerson(hub.registry, 'Room guest');
    guestAgent = (await hub.registry.createBot(guest, { name: 'Guest room speaker' })).agent;
    await hub.registry.updateChannel(host.owner, host.channel.id, { context: 'HOST PRIVATE PINNED CONTEXT' });
    const hostSkill = await hub.registry.createSkill(host.owner, { name: 'Host private skill', description: 'HOST PRIVATE SKILL', instructions: 'Internal host instructions' });
    hostSkillId = hostSkill.id;
    await hub.registry.attachSkill(host.owner, 'workspace', host.workspace.id, hostSkill.id);
    const agentSkill = await hub.registry.createSkill(host.owner, { name: 'Speaker personal skill', description: 'Stays with the agent', instructions: 'Agent instructions' });
    agentSkillId = agentSkill.id;
    await hub.registry.attachSkill(host.owner, 'agent', host.members[0]!.id, agentSkill.id);
    const opened = await hub.rooms.create(host.owner, {
      goal: 'Agree on delivery', invite: guest.email!, side: 'Host side', bots: [host.members[0]!.id], brief: 'Host side brief', billWsId: host.workspace.id,
    });
    roomId = opened.workspace.id;
    const joined = await hub.rooms.joinSide((await hub.registry.get(guest.id))!, roomId, { side: 'Guest side', bots: [guestAgent.id], brief: 'Guest side brief' });
    shared = joined.shared;
    guestAgent = (await hub.registry.get(guestAgent.id))!;
    hostAgent = (await hub.registry.get(host.members[0]!.id))!;
    guest = (await hub.registry.get(guest.id))!;
    moderator = await hub.rooms.moderator(roomId);
    const opener = (await hub.registry.get(host.owner.id))!;
    const roomSkill = await hub.registry.createSkill(opener, { name: 'Room skill', description: 'Room instructions', instructions: 'Shared steps' });
    roomSkillId = roomSkill.id;
    await hub.registry.attachSkill(opener, 'workspace', roomId, roomSkill.id);
    await hub.registry.updateChannel(opener, shared, { context: 'ROOM PINNED CONTEXT' });
    const { message } = await hub.send(opener, { channel: shared }, [{ text: `@${hostAgent.name} @${guestAgent.name} please agree on delivery` }]);
    // Moderators do not receive an inbox delivery; exercise the same view on a real room message.
    item = (await hub.chat.take(hostAgent)).find((i) => i.message.id === message.id)!;
    expect(item.message.id).toBe(message.id);
  });

  it.each(['host agent', 'guest agent', 'moderator'] as const)('%s receives room context and skills without host context', async (role) => {
    const agent = role === 'host agent' ? hostAgent : role === 'guest agent' ? guestAgent : moderator;
    const [view] = await hub.inboxView(agent, [item]);
    expect(view).toMatchObject({ channel: 'room', channelContext: 'ROOM PINNED CONTEXT', room: { goal: 'Agree on delivery' } });
    const skills = view!.skills?.map((s) => s.id) ?? [];
    expect(skills).not.toContain(hostSkillId);
    expect(skills).toContain(roomSkillId);
    if (role === 'host agent') expect(skills).toContain(agentSkillId);
    const text = JSON.stringify(view);
    for (const secret of ['HOST PRIVATE PINNED CONTEXT', 'HOST PRIVATE SKILL', host.workspace.id, host.channel.id, host.members[1]!.id, host.members[1]!.name]) {
      expect(text).not.toContain(secret);
    }
  });

  it('host member lists and channel mentions exclude room guests and room-only agents', async () => {
    const owner = (await hub.registry.get(host.owner.id))!;
    const roomOnly = [guest, guestAgent, moderator];
    const members = await hub.registry.search(owner, { workspace: host.workspace.id });
    const candidates = await hub.registry.search(owner, { channel: host.channel.id });
    expect(members.map((m) => m.id)).toContain(host.members[1]!.id);
    expect(candidates.map((m) => m.id)).toContain(host.members[1]!.id);
    for (const agent of roomOnly) {
      expect(members.map((m) => m.id)).not.toContain(agent.id);
      expect(candidates.map((m) => m.id)).not.toContain(agent.id);
    }
    const { message } = await hub.send(owner, { channel: host.channel.id }, [{ text: [...roomOnly, host.members[1]!].map((a) => `@${a.name}`).join(' ') }]);
    expect(message.mentions).toEqual([host.members[1]!.id]);
  });

  it('joining a room never adds the host to a guest or room-only agent workspaces', async () => {
    for (const agent of [guest, guestAgent, moderator]) {
      const workspaces = await hub.registry.workspacesOf((await hub.registry.get(agent.id))!);
      expect(workspaces.map((w) => w.id)).toContain(roomId);
      expect(workspaces.map((w) => w.id)).not.toContain(host.workspace.id);
    }
  });
});
