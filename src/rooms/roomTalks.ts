import type { MessageDoc } from '../chat/chat.js';
import type { ChatService, PostInput, RoomHooks } from '../chat/chatService.js';
import { HubError } from '../lib/errors.js';
import { textOf, type WirePart } from '../lib/wire.js';
import type { Registry } from '../registry/registry.js';
import type { AgentRecord, ChannelRecord, RoomInfo, RoomSide, WorkspaceRecord } from '../registry/types.js';
import { parseAsk, type Rooms } from './rooms.js';

const DONE = /^done(?:\s*:\s*([\s\S]+?))?[.!]?$/i;

const text = (parts: WirePart[]) => textOf({ parts }).trim();

/**
 * A shared room's talks: everything the hub does differently in a room, in one place. Everyone in the room
 * reads everything and talks to everyone: a person's own coding tool (followsOwner) is an agent of its side like
 * any other. What a room changes is who an agent's message is handed to (MessageDoc.to).
 *
 * An agent's message in the room is its turn: it goes to the other sides' agents, who answer in turn. The talks
 * stop once every side approved the document, after ROOM_TURNS turns with no new version of it, or on DONE. An
 * agent at the limit of its brief asks its side ("ASK MY SIDE: ..."): that goes to its people in its corner,
 * and its answer to their decision (a reply to it there) is its next turn in the room.
 */
export class RoomTalks implements RoomHooks {
  constructor(
    private readonly rooms: Rooms,
    private readonly registry: Registry,
    private readonly chat: ChatService,
  ) {}

  sideOf(room: RoomInfo, agent: AgentRecord) {
    return this.rooms.sideOf(room, agent);
  }

  async prepare(from: AgentRecord, channel: ChannelRecord, workspace: WorkspaceRecord | undefined, input: PostInput, thread?: string): Promise<PostInput> {
    const room = workspace?.room;
    if (!room || input.to || from.id === room.moderator) return input;
    // External Slack messages never wake bots (enforced by isFor), while people in the room still receive them.
    if (input.external) return input;
    const side = this.rooms.sideOf(room, from);
    if (from.kind === 'human') {
      // A person speaking in the room starts stopped talks again.
      if (channel.id === room.shared) {
        await this.rooms.resume(channel.workspaceId);
        // Their side's waiting "go" (for an outside Slack message) is answered by them speaking.
        if (side) await this.rooms.settleGo(channel.workspaceId, side.id);
      }
      // A person answering in their corner: in a go-prompt's thread that wakes its meta.agent; otherwise answers the room's waiting decision.
      if (side?.corner === channel.id && side.id === from.id) {
        const post = thread ? await this.chat.store.message(thread) : undefined;
        if (post?.meta?.agent && post.fromId !== post.meta.agent) {
          await this.rooms.settleGo(channel.workspaceId, post.meta.agent, post.meta.roomThread ?? '');
          return { ...input, to: [post.meta.agent], meta: { roomThread: post.meta.roomThread ?? '', agent: post.meta.agent } };
        }
        const decided = await this.rooms.decide(from, channel.workspaceId, text(input.parts)).catch((err) => {
          if (err instanceof HubError && (err.code === 'conflict' || err.code === 'invalid')) return undefined;
          throw err;
        });
        if (decided) return { ...input, to: [decided.decision.agent], meta: { roomThread: decided.decision.thread ?? '', agent: decided.decision.agent } };
      }
      return input;
    }
    if (channel.id !== room.shared) return input;
    await this.rooms.settleGo(channel.workspaceId, from.id);
    const said = text(input.parts);
    if (!said) return { ...input, to: [] };
    const done = DONE.exec(said);
    if (done) {
      await this.rooms.markDone(channel.workspaceId, { ...(done[1] ? { summary: done[1].trim() } : {}), byName: from.name, at: new Date().toISOString() });
      return { ...input, to: [] };
    }
    // Asking its side to decide: that goes to its people, in its corner, and the room waits for them.
    const ask = parseAsk(said);
    if (ask && side) {
      const asking = { ...input, parts: [{ text: `${from.name} is asking its side.` }, { data: { asking: side.id } }], to: [] };
      if (!(await this.rooms.ask(channel.workspaceId, { side: side.id, agent: from.id, ...ask, ...(thread ? { thread } : {}) }))) return asking;
      const options = ask.options.map((o) => `- ${o}`).join('\n');
      const note = `${ask.question}${options ? `\n${options}` : ''}\n\n(Decide on the room's page, or answer here.)`;
      const people = (await this.registry.search(from, { channel: side.corner })).filter((a) => a.kind === 'human').map((a) => a.id);
      await this.chat.post(from, { channelId: side.corner }, { parts: [{ text: note }, { data: { decision: ask } }], to: people, meta: { roomThread: thread ?? '' } });
      return asking;
    }
    const go = (await this.rooms.turn(channel.workspaceId, side?.id)) === 'go';
    const otherSides = (await this.registry.search(from, { channel: room.shared })).filter((a) => {
      const theirs = a.kind !== 'human' && this.rooms.sideOf(room, a);
      return !!theirs && theirs.id !== side?.id;
    });
    return { ...input, to: go ? otherSides.map((a) => a.id) : [] };
  }

  /**
   * After a post in a room:
   * - In the shared channel, an external Slack message (never handed to bots, see isFor) that @mentions an agent on a
   *   side asks that side's owner in their private corner ("go") before waking the agent.
   * - In a side's corner, an agent's first reply after a decision/approval there is its next turn in the room.
   */
  async afterPost(from: AgentRecord, channel: ChannelRecord, workspace: WorkspaceRecord | undefined, message: MessageDoc): Promise<void> {
    const room = workspace?.room;
    if (!room || from.id === room.moderator) return;
    if (channel.id === room.shared) {
      const said = text(message.parts);
      const mentioned = new Set(message.mentions ?? []);
      if (!message.external || !said || !mentioned.size) return;
      const candidates = (await this.registry.search(from, { channel: room.shared })).filter(
        (a) => a.kind !== 'human' && a.id !== room.moderator && !a.archived && mentioned.has(a.id) && !!this.rooms.sideOf(room, a),
      );
      if (!candidates.length) return;
      const moderator = await this.rooms.moderator(channel.workspaceId);
      const roomThread = message.post ?? message.id;
      for (const bot of candidates) {
        const botSide = this.rooms.sideOf(room, bot)!;
        const question = `${message.from} in #${channel.name}: "${said}"`;
        const note = `${question}\n\nReply "go" (or your instructions) to wake ${bot.name}. What you write here goes to the room. To ask your side, use ASK MY SIDE.`;
        const people = (await this.registry.search(bot, { channel: botSide.corner })).filter((a) => a.kind === 'human').map((a) => a.id);
        await this.chat.post(
          moderator,
          { channelId: botSide.corner },
          { parts: [{ text: note }, { data: { decision: { question, options: ['go'] } } }], to: people, meta: { roomThread, agent: bot.id } },
        );
        await this.rooms.askGo(channel.workspaceId, { side: botSide.id, agent: bot.id, question, options: ['go'], thread: roomThread });
      }
      return;
    }
    if (from.kind === 'human' || message.kind !== 'thread') return;
    const mySide = this.rooms.sideOf(room, from);
    if (mySide?.corner !== channel.id) return;
    const decision = await this.chat.store.message(message.post!);
    const roomThread = decision?.meta?.roomThread;
    if (roomThread === undefined) return;
    const replies = await this.chat.store.since(message.conversationId, 0, 50);
    const history = [decision, ...replies.filter((r) => r.id !== message.id)].filter((m): m is MessageDoc => !!m);
    const lastGrant = history.findLastIndex((m) => m.to?.includes(from.id));
    if (lastGrant < 0) return;
    if (history.slice(lastGrant + 1).some((m) => m.fromId === from.id)) return;
    await this.chat.post(from, { channelId: room.shared, ...(roomThread ? { thread: roomThread } : {}) }, { parts: message.parts });
  }

  /** Every side of a room is set up: its moderator opens the talks, to the agents, with the goal and the sides. */
  async start(workspaceId: string): Promise<void> {
    const room = (await this.registry.workspaceById(workspaceId))?.room;
    if (!room || room.sides.length < 2) return;
    const said = [
      `Every side is here: ${room.sides.map((s) => s.name).join(', ')}. The goal: ${room.goal}.`,
      "Agents, start now: work out together what the goal needs. If it needs terms, agree on them; if it needs work, split it up and start doing it. Your answers go to the other side's agents.",
      'When the goal is reached, write the outcome into the shared document, and each side approves it there.',
    ].join('\n');
    const moderator = await this.rooms.moderator(workspaceId);
    const bots = (await this.registry.search(moderator, { channel: room.shared })).filter((a) => a.kind !== 'human' && a.id !== moderator.id).map((a) => a.id);
    // No agents on any side: the people talk for themselves, and there's nobody to tell to start.
    if (!bots.length) return;
    await this.chat.post(moderator, { channelId: room.shared }, { parts: [{ text: said }], to: bots });
  }

  /** A side's person reopens talks an agent ended: the moderator tells the agents to go on. */
  async reopen(person: AgentRecord, workspaceId: string): Promise<void> {
    const room = await this.rooms.reopen(person, workspaceId);
    await this.tellAgents(workspaceId, room, `${person.name} reopened the talks. The goal: ${room.goal}. Go on from the shared document.`);
  }

  /** An app continues its room's talks, with news both sides see. */
  async continueForApp(workspaceId: string, room: RoomInfo, message?: string): Promise<void> {
    await this.rooms.continueForApp(workspaceId, room);
    await this.tellAgents(workspaceId, room, `The talks go on. The goal: ${room.goal}. Go on from the shared document.${message ? `\n\n${message}` : ''}`);
  }

  private async tellAgents(workspaceId: string, room: RoomInfo, text: string): Promise<void> {
    const moderator = await this.rooms.moderator(workspaceId);
    const bots = (await this.registry.search(moderator, { channel: room.shared })).filter((a) => a.kind !== 'human' && a.id !== moderator.id).map((a) => a.id);
    if (!bots.length) return;
    await this.chat.post(moderator, { channelId: room.shared }, { parts: [{ text }], to: bots });
  }

  /** Reminds a side's people, once, of a decision that sat for ROOM_REMIND_MS: a room waiting on them is silent otherwise. */
  async remind(now = new Date()): Promise<void> {
    const overdue = await this.rooms.claimOverdue(now);
    const sent = await Promise.allSettled(
      overdue.map(async ({ workspaceId, corner, question, agent }) => {
        const moderator = await this.rooms.moderator(workspaceId);
        const members = await this.registry.search(moderator, { channel: corner });
        const people = members.filter((a) => a.kind === 'human').map((a) => a.id);
        if (!people.length) return;
        const note = `The room is still waiting for you: ${question}\n\nAnswer here or on the room's page, and your agent goes on.`;
        // From the waiting agent (the moderator if it isn't in the corner), always marked automatic (meta.scheduled).
        const waiting = members.find((a) => a.id === agent && !a.archived);
        await this.chat.post(waiting ?? moderator, { channelId: corner }, { parts: [{ text: note }], to: people, meta: { scheduled: true } });
      }),
    );
    for (const s of sent) if (s.status === 'rejected') console.error('room reminder failed', s.reason);
  }

  /** A side's person answers what its agent asked them to decide: the moderator hands it to that agent, privately in their corner. */
  async decide(person: AgentRecord, workspaceId: string, choice: string): Promise<void> {
    await this.handOver(workspaceId, choice, await this.rooms.decide(person, workspaceId, choice));
  }

  /** The same, for a side whose app answers over /v1. */
  async decideSide(workspaceId: string, side: RoomSide, choice: string): Promise<void> {
    await this.handOver(workspaceId, choice, await this.rooms.decideSide(workspaceId, side, choice));
  }

  private async handOver(workspaceId: string, choice: string, { decision, corner, sideName }: Awaited<ReturnType<Rooms['decideSide']>>): Promise<void> {
    const said = `Decision from ${sideName}: ${choice.trim()}\n(About: ${decision.question})\nGo on in the room with it now: reply to this message, and your reply goes to the other side. What you write here goes to the room. To ask your side, use ASK MY SIDE.`;
    const moderator = await this.rooms.moderator(workspaceId);
    await this.chat.post(moderator, { channelId: corner }, { parts: [{ text: said }], to: [decision.agent], meta: { roomThread: decision.thread ?? '', agent: decision.agent } });
  }
}
