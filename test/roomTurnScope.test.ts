import { beforeAll, describe, expect, it } from 'vitest';
import { createHub } from '../src/app.js';
import { channelKey } from '../src/chat/chat.js';
import { MemoryFileStore } from '../src/files/store.js';
import type { GraphStore } from '../src/graph/store.js';
import type { HubService } from '../src/hub/hubService.js';
import { callMcpTool } from '../src/mcp/inProcess.js';
import type { Turn } from '../src/mcp/server.js';
import type { AgentRecord } from '../src/registry/types.js';
import { crew, testConfig, testDb, testPerson } from './helpers.js';

/** A bot in workspace A and in room R: an MCP read from a turn in R sees R alone; writes and other turns see everything. */
describe('room turn scope', () => {
  let hub: HubService;
  let bot: AgentRecord;
  let roomId: string;
  let shared: string;
  let otherRoomId: string;
  let aChannel: string;
  let aPost: string;
  let fileId: string;
  let aDecision: string;
  let skills: Record<'ws' | 'wsScoped' | 'agent' | 'room', string>;
  let inRoom: Turn;
  let inA: Turn;
  let rPost: string;

  const call = async (name: string, args: Record<string, unknown>, turn?: Turn) =>
    (await callMcpTool(hub, bot, name, args, turn)) as { ok: boolean; result?: string; error?: string };
  const json = async (name: string, args: Record<string, unknown>, turn?: Turn) => {
    const r = await call(name, args, turn);
    expect(r.ok, r.error).toBe(true);
    return JSON.parse(r.result!.split('\n')[0]!); // a note about new messages may follow on the next line
  };

  beforeAll(async () => {
    hub = createHub({ db: testDb(), config: testConfig(), fileStore: new MemoryFileStore() });
    const w = await crew(hub.registry, 'rts');
    const owner = w.owner;
    bot = w.members[0]!;
    aChannel = w.channel.id;
    const guest = await testPerson(hub.registry, 'rts-guest');
    const r = await hub.rooms.create(owner, { goal: 'Room R', invite: guest.email!, side: 'Us', bots: [bot.id], brief: '' });
    roomId = r.workspace.id;
    shared = r.room.shared;
    otherRoomId = (await hub.rooms.create(owner, { goal: 'Room R2', invite: guest.email!, side: 'Us', bots: [bot.id], brief: '' })).workspace.id;
    inRoom = { conversationId: channelKey(shared) };
    inA = { conversationId: channelKey(aChannel) };

    // Everything in A comes from the owner, so the bot reaches it only as a member of A.
    const file = await hub.files.uploadInline(owner, { name: 'a.txt', mediaType: 'text/plain', contentBase64: Buffer.from('in A').toString('base64') });
    fileId = file.id;
    aPost = (await hub.send(owner, { channel: aChannel }, await hub.parts(owner, 'A post', undefined, [file.id]))).message.id;
    rPost = (await hub.send(owner, { channel: shared }, [{ text: 'R post' }])).message.id;
    await hub.send(owner, { to: bot.id }, [{ text: 'a DM' }]);

    const graph = hub.graph as GraphStore;
    aDecision = (await graph.upsertNode({ workspaceId: w.workspace.id, conversationId: channelKey(aChannel), kind: 'decision', title: 'Mongo in A', text: 'A reasoning' }))!;
    await graph.upsertNode({ workspaceId: roomId, conversationId: channelKey(shared), kind: 'decision', title: 'Mongo in R', text: 'R reasoning' });

    const ws = await hub.registry.createSkill(owner, { name: 'a-attached', description: 'd', instructions: 'A attached' });
    await hub.registry.attachSkill(owner, 'workspace', w.workspace.id, ws.id);
    const wsScoped = await hub.registry.createSkill(owner, { name: 'a-scoped', description: 'd', instructions: 'A scoped', scope: 'workspace', id: w.workspace.id });
    const agent = await hub.registry.createSkill(owner, { name: 'mine', description: 'd', instructions: 'mine' });
    await hub.registry.attachSkill(owner, 'agent', bot.id, agent.id);
    const room = await hub.registry.createSkill(owner, { name: 'r-attached', description: 'd', instructions: 'R attached' });
    await hub.registry.attachSkill(owner, 'workspace', roomId, room.id);
    skills = { ws: ws.id, wsScoped: wsScoped.id, agent: agent.id, room: room.id };
    bot = (await hub.registry.get(bot.id))!;
  });

  it('read_thread: a channel in A is refused on a room turn', async () => {
    expect((await call('read_thread', { channel: aChannel, thread: aPost }, inRoom)).ok).toBe(false);
    expect((await json('read_thread', { channel: aChannel, thread: aPost }))[0].id).toBe(aPost);
  });

  it('list_conversations: only the room, no DMs', async () => {
    const views = (await json('list_conversations', {}, inRoom)) as { kind: string; channel?: { id: string; workspaceId: string } }[];
    expect(views.map((v) => v.channel?.id)).toContain(shared);
    expect(views.every((v) => v.kind === 'channel' && v.channel!.workspaceId === roomId)).toBe(true);
    const all = (await json('list_conversations', {})) as { kind: string; channel?: { id: string } }[];
    expect(all.some((v) => v.kind === 'direct')).toBe(true);
    expect(all.some((v) => v.channel?.id === aChannel)).toBe(true);
  });

  it('find_decisions and related: nothing from A', async () => {
    const titles = (r: { decisions: { title: string }[] }) => r.decisions.map((d) => d.title).sort();
    expect(titles(await json('find_decisions', { query: 'mongo' }, inRoom))).toEqual(['Mongo in R']);
    expect(titles(await json('find_decisions', { query: 'mongo' }))).toEqual(['Mongo in A', 'Mongo in R']);
    expect(JSON.stringify(await call('related', { id: aDecision }, inRoom))).not.toContain('Mongo in A');
    expect(JSON.stringify(await call('related', { id: aDecision }))).toContain('Mongo in A');
  });

  it('get_file: a file in A is refused', async () => {
    expect((await call('get_file', { fileId }, inRoom)).ok).toBe(false);
    expect((await json('get_file', { fileId })).url).toBeTruthy();
  });

  it('room_document: another room is refused, this one is not', async () => {
    expect((await call('room_document', { room: otherRoomId }, inRoom)).ok).toBe(false);
    expect((await call('room_document', { room: otherRoomId })).ok).toBe(true);
    expect((await call('room_document', { room: roomId }, inRoom)).ok).toBe(true);
  });

  it("skills: A's are refused and hidden, the agent's own and the room's stay", async () => {
    for (const id of [skills.ws, skills.wsScoped]) {
      expect((await call('get_skill', { id }, inRoom)).ok).toBe(false);
      expect((await call('get_skill', { id })).ok).toBe(true);
    }
    expect((await json('get_skill', { id: skills.agent }, inRoom)).instructions).toBe('mine');
    expect((await json('get_skill', { id: skills.room }, inRoom)).instructions).toBe('R attached');
    const listed = ((await json('list_skills', {}, inRoom)) as { id: string }[]).map((s) => s.id);
    expect(listed).toEqual(expect.arrayContaining([skills.agent, skills.room]));
    expect(listed).not.toContain(skills.ws);
    expect(listed).not.toContain(skills.wsScoped);
    expect(((await json('list_skills', {})) as { id: string }[]).map((s) => s.id)).toEqual(expect.arrayContaining([skills.ws, skills.wsScoped]));
  });

  it('a thread turn in the room is narrowed too; whoami shows only the room; the stored record keeps A', async () => {
    const inRoomThread = { conversationId: `thread:${shared}:${rPost}` };
    expect((await call('read_thread', { channel: aChannel, thread: aPost }, inRoomThread)).ok).toBe(false);
    const me = (await json('whoami', {}, inRoom)) as { workspaces: { id: string }[] };
    expect(me.workspaces.map((w) => w.id)).toEqual([roomId]);
    const stored = (await hub.registry.get(bot.id))!;
    expect(stored.workspaces.length).toBeGreaterThan(1);
    expect(stored.channels).toContain(aChannel);
  });

  it('a turn in A is not narrowed', async () => {
    expect((await call('read_thread', { channel: aChannel, thread: aPost }, inA)).ok).toBe(true);
    expect((await call('get_file', { fileId }, inA)).ok).toBe(true);
    expect(((await json('list_conversations', {}, inA)) as { kind: string }[]).some((v) => v.kind === 'direct')).toBe(true);
  });

  it('send_message to the room still works on a room turn', async () => {
    expect((await call('send_message', { channel: shared, text: 'from the bot', wait: false }, inRoom)).ok).toBe(true);
  });
});

describe('room turn scope: a cloud agent', () => {
  it("parly_read_channel on a room turn can't read a channel in its other workspace", async () => {
    let results: string[] = [];
    let round = 0;
    const cloudFetch = (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      if (!String(body.systemInstruction?.parts?.[0]?.text).startsWith('You are Reader')) return Response.json({ candidates: [{ content: { parts: [{ text: 'PASS' }] } }] });
      if (round > 0) results.push(JSON.stringify(body.contents.at(-1)));
      const parts = round++ === 0 ? [{ functionCall: { name: 'parly_read_channel', args: { channel: aChannel } } }] : [{ text: 'Done.' }];
      return Response.json({ candidates: [{ content: { parts } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 1 } });
    }) as typeof fetch;
    const config = testConfig({ cloudAgents: { model: 'gemini-4-argon', project: 'proj', location: 'global', prices: { input: 2, output: 12 } } });
    const hub = createHub({ db: testDb(), config, cloudFetch, cloudToken: async () => 'ya29.test' });
    const { owner, workspace, channel } = await crew(hub.registry, 'rtscloud', []);
    const aChannel = channel.id;
    const reader = await hub.createCloudAgent(owner, { name: 'Reader', workspaceId: workspace.id, channelId: aChannel });
    await hub.send(owner, { channel: aChannel }, [{ text: 'secret A post' }]);
    const guest = await testPerson(hub.registry, 'rtscloud-guest');
    const { room } = await hub.rooms.create(owner, { goal: 'Room', invite: guest.email!, side: 'Us', bots: [reader.id], brief: '', billWsId: workspace.id });
    await hub.wakeService.idle();
    // Any turn the post in A started is done; count only the room turn's rounds.
    results = [];
    round = 0;

    await hub.send(owner, { channel: room.shared }, [{ text: '@Reader what is new?' }]);
    await hub.wakeService.idle();

    expect(results).toHaveLength(1);
    expect(results[0]).not.toContain('secret A post');
    expect(results[0]).toMatch(/"ok":false|error/);
  });
});
