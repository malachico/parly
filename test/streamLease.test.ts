import { beforeAll, describe, expect, it } from 'vitest';
import { Activity, type ActivityDoc, cleanActivityText } from '../src/chat/activity.js';
import { threadKey } from '../src/chat/chat.js';
import { ChatService } from '../src/chat/chatService.js';
import { Pusher } from '../src/chat/push.js';
import type { PushJob, PushQueue, QueueJob } from '../src/chat/queue.js';
import { ChatStore } from '../src/chat/store.js';
import type { Database } from '../src/db/types.js';
import type { Forwarder, ForwardResult, PushTarget } from '../src/hub/forward.js';
import type { TaskEvent } from '../src/hub/taskEvent.js';
import type { WireMessage } from '../src/lib/wire.js';
import { Registry } from '../src/registry/registry.js';
import type { AgentRecord } from '../src/registry/types.js';
import { crew, testDb } from './helpers.js';

const say = (text: string) => ({ parts: [{ text }] });

/** Keeps what is enqueued; the tests run the jobs they care about themselves. */
class RecordingQueue implements PushQueue {
  jobs: { job: QueueJob; delayMs: number }[] = [];
  async enqueue(job: QueueJob, delayMs = 0) {
    this.jobs.push({ job, delayMs });
  }
  polls() {
    return this.jobs.filter((j) => 'agentId' in j.job && (j.job as PushJob).poll).map((j) => ({ ...(j.job as PushJob).poll!, delayMs: j.delayMs }));
  }
}

interface Sub {
  pusher: string;
  taskId: string;
  signal: AbortSignal;
  ended: boolean;
  emit(ev: TaskEvent): void;
  end(): void;
}

/** An endpoint whose card says it streams (and doesn't push): each SubscribeToTask is a channel the test feeds. */
class StreamingAgent implements Forwarder {
  subs: Sub[] = [];
  pushTargets: (PushTarget | undefined)[] = [];
  doesStream = true;
  getTasks = 0;
  lastTaskId = '';
  task: (id: string) => ForwardResult & { kind: 'task' } = (id) => ({ kind: 'task', task: { id, contextId: 'ctx', status: { state: 'TASK_STATE_WORKING' } } });
  constructor(private readonly who: () => string) {}
  async send(_agent: AgentRecord, message: WireMessage, _signal?: AbortSignal, push?: PushTarget): Promise<ForwardResult> {
    this.pushTargets.push(push);
    this.lastTaskId = `task-${message.messageId}`;
    return this.task(this.lastTaskId);
  }
  async streams() {
    return this.doesStream;
  }
  async *subscribe(_agent: AgentRecord, taskId: string, signal: AbortSignal): AsyncIterable<TaskEvent> {
    const queue: (TaskEvent | null)[] = [];
    let wake = () => {};
    const sub: Sub = { pusher: this.who(), taskId, signal, ended: false, emit: (ev) => (queue.push(ev), wake()), end: () => ((sub.ended = true), queue.push(null), wake()) };
    this.subs.push(sub);
    signal.addEventListener('abort', () => sub.end());
    for (;;) {
      if (!queue.length) await new Promise<void>((r) => (wake = r));
      const ev = queue.shift();
      if (ev === null) return;
      if (ev) yield ev;
    }
  }
  async getTask(_agent: AgentRecord, id: string) {
    this.getTasks++;
    return this.task(id);
  }
  async cancel() {}
}

describe('SSE stream lease (#861 A12)', () => {
  let db: Database;
  let registry: Registry;
  let chat: ChatService;
  let queue: RecordingQueue;
  let a: Pusher;
  let b: Pusher;
  // Which Pusher is calling subscribe: set around each run.
  let current = 'A';
  const agent = new StreamingAgent(() => current);

  beforeAll(() => {
    db = testDb();
    registry = new Registry(db, { fetchCard: async () => ({ name: 'ep', description: '', skills: [] }) });
    queue = new RecordingQueue();
    chat = new ChatService(new ChatStore(db), registry, queue, { maxWaitMs: 2000 });
    chat.activity = new Activity(db, { enabled: async () => true });
    a = new Pusher(chat, registry, agent, queue, { pollEveryMs: 20, instanceId: 'A', streamLeaseMs: 300, streamRenewMs: 50 });
    b = new Pusher(chat, registry, agent, queue, { pollEveryMs: 20, instanceId: 'B', streamLeaseMs: 300, streamRenewMs: 50 });
  });

  const doc = async (agentId: string, conv: string) => (await db.collection('activity').doc(`${agentId}|${conv}`).get()).data() as ActivityDoc | undefined;
  const fwd = (id: string) => chat.store.forward(id);
  const subOf = async (taskId: string, pusher: string) => {
    await expect.poll(() => agent.subs.find((s) => s.taskId === taskId && s.pusher === pusher && !s.ended)).toBeDefined();
    return agent.subs.find((s) => s.taskId === taskId && s.pusher === pusher && !s.ended)!;
  };

  /** A streamed turn: an endpoint in a channel, asked something, still working on it, followed by Pusher A. */
  async function streamed(name: string) {
    const c = await crew(registry, name, []);
    const { agent: ep } = await registry.createBot(c.owner, { name: `${name}-ep`, url: 'http://remote.test' });
    await registry.addToWorkspace(c.owner, c.workspace.id, ep.id);
    await registry.addToChannel(c.owner, c.channel.id, ep.id);
    const owner = (await registry.get(c.owner.id))!;
    const { message } = await chat.post(owner, { channelId: c.channel.id }, say('long one'));
    queue.jobs = [];
    current = 'A';
    await a.run({ agentId: ep.id, conversationId: message.conversationId });
    const backstop = queue.polls()[0];
    return { ep: (await registry.get(ep.id))!, owner, channel: c.channel, message, backstop, forwardId: backstop?.forwardId ?? '', taskId: agent.lastTaskId };
  }

  it('the store: one live owner at a time; only the owner renews or releases; a lapsed lease is anyone’s', async () => {
    const id = `lease-${Date.now()}`;
    const base = { agentId: 'x', conversationId: 'c', messageId: 'm', tokenHash: 'h', state: 'running' as const, untilMs: Date.now() + 60_000, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000) };
    await chat.store.createForward(id, { ...base, stream: true });
    const s = chat.store;
    expect(await s.claimStream(id, 'A', Date.now() + 10_000)).toBe(true);
    expect(await s.claimStream(id, 'B', Date.now() + 10_000)).toBe(false);
    expect(await s.renewStream(id, 'B', Date.now() + 10_000)).toBe(false);
    expect(await s.renewStream(id, 'A', Date.now() + 20_000)).toBe(true);
    await s.releaseStream(id, 'B');
    expect((await fwd(id))!.streamOwner?.instanceId).toBe('A');
    await s.releaseStream(id, 'A');
    expect((await fwd(id))!.streamOwner).toBeUndefined();
    expect(await s.claimStream(id, 'B', Date.now() - 1)).toBe(true); // lapsed at once
    expect(await s.claimStream(id, 'A', Date.now() + 10_000)).toBe(true);
    // Not a stream, or no longer running: nobody claims it.
    const plain = `${id}-plain`;
    await s.createForward(plain, base);
    expect(await s.claimStream(plain, 'A', Date.now() + 10_000)).toBe(false);
    await s.endForward(id);
    expect(await s.claimStream(id, 'B', Date.now() + 10_000)).toBe(false);
  });

  it('a streaming endpoint gets no callback; this instance takes the lease and subscribes; the backstop is a minute out', async () => {
    const { forwardId, taskId, message, backstop } = await streamed('st-setup');
    expect(agent.pushTargets.at(-1)).toBeUndefined();
    expect(backstop).toMatchObject({ every: 60_000, delayMs: 60_000, forwardId });
    expect(await fwd(forwardId)).toMatchObject({ stream: true, state: 'running', messageId: message.id, taskId });
    const sub = await subOf(taskId, 'A');
    expect((await fwd(forwardId))!.streamOwner?.instanceId).toBe('A');
    // Renewed while it streams.
    const first = (await fwd(forwardId))!.streamOwner!.untilMs;
    await expect.poll(async () => (await fwd(forwardId))!.streamOwner!.untilMs).toBeGreaterThan(first);
    sub.emit({ taskId, state: 'TASK_STATE_CANCELED' });
    await expect.poll(async () => (await fwd(forwardId))!.streamOwner).toBeUndefined();
  });

  it('no stream when the card does not say so, or the flag is off: polling as before', async () => {
    agent.doesStream = false;
    try {
      const { backstop } = await streamed('st-nostream');
      expect(backstop).toMatchObject({ every: 20 });
      expect(backstop!.forwardId).toBeUndefined();
    } finally {
      agent.doesStream = true;
    }
    const act = chat.activity;
    chat.activity = new Activity(db, { enabled: async () => false }); // a fresh one: the flag is cached
    try {
      const subs = agent.subs.length;
      const { backstop } = await streamed('st-flagoff');
      expect(backstop!.forwardId).toBeUndefined();
      expect(agent.subs.length).toBe(subs);
    } finally {
      chat.activity = act;
    }
  });

  it("running events show as the agent's activity, cleaned; a final one fetches once, then the stream ends and lets go", async () => {
    const { ep, owner, channel, message, forwardId, taskId } = await streamed('st-events');
    const sub = await subOf(taskId, 'A');
    const before = (await doc(ep.id, message.conversationId))!;
    await new Promise((r) => setTimeout(r, 3_050)); // Activity.renew's gap for a changed text
    const long = `running\u0000 the‮  tests ${'x'.repeat(200)}`;
    sub.emit({ taskId, state: 'TASK_STATE_WORKING', text: long });
    await expect.poll(async () => (await doc(ep.id, message.conversationId))?.text).toBe(cleanActivityText(long));
    const after = (await doc(ep.id, message.conversationId))!;
    expect(after.askedAtMs).toBe(before.askedAtMs);
    expect(after.runUntilMs).toBe(before.runUntilMs);

    queue.jobs = [];
    sub.emit({ taskId, state: 'TASK_STATE_COMPLETED' });
    await expect.poll(() => queue.polls()).toMatchObject([{ taskId, messageId: message.id, forwardId, every: 60_000, delayMs: 0 }]);
    await expect.poll(async () => (await fwd(forwardId))!.streamOwner).toBeUndefined();

    const answer = agent.task;
    agent.task = (id) => ({ kind: 'task', task: { id, contextId: 'ctx', status: { state: 'TASK_STATE_COMPLETED', message: { messageId: 'm', role: 'ROLE_AGENT', parts: [{ text: 'done!' }] } } } });
    try {
      await a.run({ agentId: ep.id, conversationId: message.conversationId, poll: queue.polls()[0]! });
      expect((await fwd(forwardId))!.state).toBe('done');
      const thread = await chat.page(owner, threadKey(channel.id, message.id), 10);
      expect(thread.messages.map((m) => m.parts[0]?.text)).toEqual(['done!']);
    } finally {
      agent.task = answer;
    }
  }, 10_000);

  it('the owner dies mid-run: its lease lapses, the next backstop poll takes over (GetTask, then subscribe), and the final answer still lands', async () => {
    const { ep, owner, channel, message, forwardId, taskId, backstop } = await streamed('st-takeover');
    await subOf(taskId, 'A');
    // A is SIGKILLed: no more renewals, no release. Its lease is left as it was, live for now.
    const dead = (await fwd(forwardId))!.streamOwner!;
    await db.collection('a2a_forwards').doc(forwardId).update({ streamOwner: { instanceId: 'dead', untilMs: dead.untilMs } });

    // A backstop poll while the dead owner's lease is still live: B polls, and leaves the stream alone.
    current = 'B';
    queue.jobs = [];
    const asked = agent.getTasks;
    await b.run({ agentId: ep.id, conversationId: message.conversationId, poll: backstop! });
    expect(agent.getTasks).toBe(asked + 1);
    expect(queue.polls()).toMatchObject([{ forwardId, every: 60_000 }]);
    await new Promise((r) => setTimeout(r, 50));
    expect(agent.subs.some((s) => s.taskId === taskId && s.pusher === 'B')).toBe(false);
    expect((await fwd(forwardId))!.streamOwner?.instanceId).toBe('dead');

    // Once it lapses, the next backstop (within the minute) takes over.
    await db.collection('a2a_forwards').doc(forwardId).update({ streamOwner: { instanceId: 'dead', untilMs: Date.now() - 1 } });
    await b.run({ agentId: ep.id, conversationId: message.conversationId, poll: queue.polls()[0]! });
    expect(agent.getTasks).toBe(asked + 2);
    const sub = await subOf(taskId, 'B');
    expect((await fwd(forwardId))!.streamOwner?.instanceId).toBe('B');

    // The task finished while nobody watched; the stream says so, and the answer lands once.
    agent.task = (id) => ({ kind: 'task', task: { id, contextId: 'ctx', status: { state: 'TASK_STATE_COMPLETED', message: { messageId: 'm', role: 'ROLE_AGENT', parts: [{ text: 'made it' }] } } } });
    try {
      queue.jobs = [];
      sub.emit({ taskId, state: 'TASK_STATE_COMPLETED' });
      await expect.poll(() => queue.polls()).toMatchObject([{ forwardId, delayMs: 0 }]);
      await b.run({ agentId: ep.id, conversationId: message.conversationId, poll: queue.polls()[0]! });
      expect((await fwd(forwardId))!.state).toBe('done');
      const thread = await chat.page(owner, threadKey(channel.id, message.id), 10);
      expect(thread.messages.map((m) => m.parts[0]?.text)).toEqual(['made it']);
    } finally {
      agent.task = (id) => ({ kind: 'task', task: { id, contextId: 'ctx', status: { state: 'TASK_STATE_WORKING' } } });
    }
  });

  it('a dropped stream lets go of its lease; the backstop goes on and resubscribes', async () => {
    const { ep, message, forwardId, taskId, backstop } = await streamed('st-dropped');
    const sub = await subOf(taskId, 'A');
    sub.emit({}); // keep-alive with nothing in it: ignored
    sub.end(); // the endpoint drops the stream
    await expect.poll(async () => (await fwd(forwardId))!.streamOwner).toBeUndefined();
    current = 'A';
    await a.run({ agentId: ep.id, conversationId: message.conversationId, poll: backstop! });
    await subOf(taskId, 'A');
    expect((await fwd(forwardId))!.streamOwner?.instanceId).toBe('A');
  });

  it('shutdown stops the stream and frees its lease at once, so another instance takes it over on its next poll', async () => {
    const c = new Pusher(chat, registry, agent, queue, { pollEveryMs: 20, instanceId: 'C', streamLeaseMs: 60_000, streamRenewMs: 30_000 });
    const crewed = await crew(registry, 'st-shutdown', []);
    const { agent: ep } = await registry.createBot(crewed.owner, { name: 'st-shutdown-ep', url: 'http://remote.test' });
    await registry.addToWorkspace(crewed.owner, crewed.workspace.id, ep.id);
    await registry.addToChannel(crewed.owner, crewed.channel.id, ep.id);
    const owner = (await registry.get(crewed.owner.id))!;
    const { message } = await chat.post(owner, { channelId: crewed.channel.id }, say('long one'));
    queue.jobs = [];
    current = 'C';
    await c.run({ agentId: ep.id, conversationId: message.conversationId });
    const backstop = queue.polls()[0]!;
    const sub = await subOf(agent.lastTaskId, 'C');
    expect((await fwd(backstop.forwardId!))!.streamOwner?.instanceId).toBe('C');

    await c.shutdown();
    expect(sub.signal.aborted).toBe(true);
    expect((await fwd(backstop.forwardId!))!.streamOwner).toBeUndefined();

    current = 'B';
    await b.run({ agentId: ep.id, conversationId: message.conversationId, poll: backstop });
    await subOf(agent.lastTaskId, 'B');
  });
});
