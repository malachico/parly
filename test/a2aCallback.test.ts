import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Activity, type ActivityDoc, cleanActivityText } from '../src/chat/activity.js';
import { ChatService } from '../src/chat/chatService.js';
import { Pusher } from '../src/chat/push.js';
import type { PushJob, PushQueue, QueueJob } from '../src/chat/queue.js';
import { ChatStore } from '../src/chat/store.js';
import { type Database, FieldValue } from '../src/db/types.js';
import { a2aCallbackRouter, readPush } from '../src/hub/a2aCallback.js';
import type { Forwarder, ForwardResult, PushTarget } from '../src/hub/forward.js';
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

/** An endpoint that says it pushes, answers every send with a working task, and remembers the callback it was given. */
class PushingAgent implements Forwarder {
  pushTargets: (PushTarget | undefined)[] = [];
  doesPush = true;
  task: (id: string) => ForwardResult & { kind: 'task' } = (id) => ({ kind: 'task', task: { id, contextId: 'ctx', status: { state: 'TASK_STATE_WORKING' } } });
  getTasks = 0;
  lastTaskId = '';
  async send(_agent: AgentRecord, message: WireMessage, _signal?: AbortSignal, push?: PushTarget): Promise<ForwardResult> {
    this.pushTargets.push(push);
    this.lastTaskId = `task-${message.messageId}`;
    return this.task(this.lastTaskId);
  }
  async pushes() {
    return this.doesPush;
  }
  async getTask(_agent: AgentRecord, id: string) {
    this.getTasks++;
    return this.task(id);
  }
  async cancel() {}
}

describe('A2A push callbacks (#861 A12)', () => {
  let db: Database;
  let registry: Registry;
  let chat: ChatService;
  let queue: RecordingQueue;
  let pusher: Pusher;
  let base: string;
  let close: () => void;
  let flag = true;
  const agent = new PushingAgent();

  beforeAll(async () => {
    db = testDb();
    registry = new Registry(db, { fetchCard: async () => ({ name: 'ep', description: '', skills: [] }) });
    queue = new RecordingQueue();
    chat = new ChatService(new ChatStore(db), registry, queue, { maxWaitMs: 2000 });
    chat.activity = new Activity(db, { enabled: async () => flag });
    pusher = new Pusher(chat, registry, agent, queue, { pollEveryMs: 20, callbackUrl: (id) => `https://hub.test/a2a/callback/${id}` });
    const app = express();
    app.use(a2aCallbackRouter(chat, queue));
    const server = app.listen(0);
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => server.close();
  });
  afterAll(() => close());

  const doc = async (agentId: string, conv: string) => (await db.collection('activity').doc(`${agentId}|${conv}`).get()).data() as ActivityDoc | undefined;
  const callback = (target: PushTarget, body: unknown, token = target.token) =>
    fetch(target.url.replace('https://hub.test', base), { method: 'POST', headers: { 'content-type': 'application/json', 'x-a2a-notification-token': token }, body: JSON.stringify(body) });
  const statusBody = (taskId: string, state: string, text?: string) => ({ statusUpdate: { taskId, status: { state, ...(text ? { message: { parts: [{ text }] } } : {}) } } });

  /** A pushed turn: an endpoint in a channel, asked something, still working on it. */
  async function pushed(name: string) {
    const c = await crew(registry, name, []);
    const { agent: ep } = await registry.createBot(c.owner, { name: `${name}-ep`, url: 'http://remote.test' });
    await registry.addToWorkspace(c.owner, c.workspace.id, ep.id);
    await registry.addToChannel(c.owner, c.channel.id, ep.id);
    const owner = (await registry.get(c.owner.id))!;
    const { message } = await chat.post(owner, { channelId: c.channel.id }, say('long one'));
    queue.jobs = [];
    await pusher.run({ agentId: ep.id, conversationId: message.conversationId });
    const target = agent.pushTargets.at(-1)!;
    const forwardId = target?.url.split('/').at(-1) ?? '';
    return { ep: (await registry.get(ep.id))!, message, target, forwardId, taskId: agent.lastTaskId };
  }

  it('a pushing endpoint gets a callback URL and token; the first backstop poll is a minute out and carries the forward', async () => {
    const { target, forwardId, message, taskId } = await pushed('cb-setup');
    expect(target.url).toMatch(/^https:\/\/hub\.test\/a2a\/callback\/[0-9a-f]{32}$/);
    expect(target.token.length).toBeGreaterThanOrEqual(40);
    const fwd = (await chat.store.forward(forwardId))!;
    expect(fwd).toMatchObject({ state: 'running', messageId: message.id, taskId });
    expect(fwd.tokenHash).not.toContain(target.token);
    expect(JSON.stringify(fwd)).not.toContain(target.token);
    expect(queue.polls()).toMatchObject([{ every: 60_000, delayMs: 60_000, forwardId }]);
  });

  it('no push when the card says it does not, or the flag is off: polling as before', async () => {
    agent.doesPush = false;
    try {
      const { target } = await pushed('cb-nopush');
      expect(target).toBeUndefined();
      expect(queue.polls()).toMatchObject([{ every: 20 }]);
      expect(queue.polls()[0]!.forwardId).toBeUndefined();
    } finally {
      agent.doesPush = true;
    }
  });

  it('a wrong or missing token is a 401 and writes nothing', async () => {
    const { ep, message, target, taskId } = await pushed('cb-token');
    const before = await doc(ep.id, message.conversationId);
    expect((await callback(target, statusBody(taskId, 'TASK_STATE_WORKING', 'sneaky'), 'wrong')).status).toBe(401);
    expect((await callback(target, statusBody(taskId, 'TASK_STATE_WORKING', 'sneaky'), '')).status).toBe(401);
    expect((await fetch(`${base}/a2a/callback/not-an-id`, { method: 'POST', headers: { 'x-a2a-notification-token': target.token } })).status).toBe(401);
    expect(await doc(ep.id, message.conversationId)).toEqual(before);
  });

  it("another task's id is a 404 and writes nothing", async () => {
    const { ep, message, target } = await pushed('cb-task');
    const before = await doc(ep.id, message.conversationId);
    expect((await callback(target, statusBody('someone-else', 'TASK_STATE_WORKING', 'hi'))).status).toBe(404);
    expect((await callback(target, { nothing: true })).status).toBe(404);
    expect(await doc(ep.id, message.conversationId)).toEqual(before);
  });

  it("a running update shows within 3s, cleaned and capped, and leaves the run's ask and deadline alone", async () => {
    const { ep, message, target, taskId } = await pushed('cb-status');
    const before = (await doc(ep.id, message.conversationId))!;
    await new Promise((r) => setTimeout(r, 3_050)); // Activity.renew's gap for a changed text
    const long = `running\u0000 the‮  tests ${'x'.repeat(200)}`;
    expect((await callback(target, statusBody(taskId, 'TASK_STATE_WORKING', long))).status).toBe(200);
    const after = (await doc(ep.id, message.conversationId))!;
    expect(after.text).toBe(cleanActivityText(long));
    expect(after.text!.length).toBe(120);
    expect(after.text!.startsWith('running the tests x')).toBe(true);
    expect(after.askedAtMs).toBe(before.askedAtMs);
    expect(after.runUntilMs).toBe(before.runUntilMs);
    expect(queue.polls()).toHaveLength(1); // only the backstop
  }, 10_000);

  it('a finished task has the Pusher fetch it now; once that poll answers, later pushes and the backstop do nothing', async () => {
    const { ep, message, target, forwardId, taskId } = await pushed('cb-done');
    queue.jobs = [];
    expect((await callback(target, statusBody(taskId, 'TASK_STATE_COMPLETED'))).status).toBe(200);
    expect(queue.polls()).toMatchObject([{ taskId, messageId: message.id, forwardId, delayMs: 0 }]);
    // A repeat of the final state is a 200 and fetches nothing more: one GetTask per forward.
    expect((await callback(target, statusBody(taskId, 'TASK_STATE_COMPLETED'))).status).toBe(200);
    expect((await callback(target, statusBody(taskId, 'TASK_STATE_FAILED'))).status).toBe(200);
    expect(queue.polls()).toHaveLength(1);

    const answer = agent.task;
    agent.task = (id) => ({ kind: 'task', task: { id, contextId: 'ctx', status: { state: 'TASK_STATE_COMPLETED', message: { messageId: 'm', role: 'ROLE_AGENT', parts: [{ text: 'done!' }] } } } });
    try {
      const poll = queue.polls()[0]!;
      await pusher.run({ agentId: ep.id, conversationId: message.conversationId, poll });
      expect((await chat.store.forward(forwardId))!.state).toBe('done');

      // The backstop that was already queued returns without asking the endpoint.
      const asked = agent.getTasks;
      await pusher.run({ agentId: ep.id, conversationId: message.conversationId, poll: { ...poll, every: 60_000 } });
      expect(agent.getTasks).toBe(asked);

      // A push after that is a 200 that writes nothing.
      const before = await doc(ep.id, message.conversationId);
      queue.jobs = [];
      expect((await callback(target, statusBody(taskId, 'TASK_STATE_WORKING', 'late'))).status).toBe(200);
      expect(await doc(ep.id, message.conversationId)).toEqual(before);
      expect(queue.polls()).toEqual([]);
    } finally {
      agent.task = answer;
    }
  });

  it('a callback for a closed forward is a 200 that binds nothing', async () => {
    const { target, forwardId } = await pushed('cb-closed');
    await db.collection('a2a_forwards').doc(forwardId).update({ taskId: FieldValue.delete() });
    const unbound = (await chat.store.forward(forwardId))!;
    await chat.store.endForward(forwardId);
    queue.jobs = [];
    expect((await callback(target, statusBody('another-task', 'TASK_STATE_COMPLETED'))).status).toBe(200);
    const after = (await chat.store.forward(forwardId))!;
    expect(after.taskId).toBe(unbound.taskId);
    expect(after.finalAt).toBeUndefined();
    expect(queue.polls()).toEqual([]);
  });

  it('flag off: the route is a 404', async () => {
    const { target, taskId } = await pushed('cb-flag');
    flag = false;
    try {
      await new Promise((r) => setTimeout(r, 0));
      const act = chat.activity as unknown as { flag?: unknown };
      act.flag = undefined; // drop the cached flag
      expect((await callback(target, statusBody(taskId, 'TASK_STATE_WORKING', 'x'))).status).toBe(404);
    } finally {
      flag = true;
      (chat.activity as unknown as { flag?: unknown }).flag = undefined;
    }
  });
});

describe('readPush', () => {
  it('reads every shape an endpoint may send', () => {
    const status = { state: 'TASK_STATE_WORKING', message: { parts: [{ text: 'a' }, { data: 1 }, { text: 'b' }] } };
    expect(readPush({ task: { id: 't1', status } })).toEqual({ taskId: 't1', state: 'TASK_STATE_WORKING', text: 'a b' });
    expect(readPush({ statusUpdate: { taskId: 't2', status } })).toMatchObject({ taskId: 't2', state: 'TASK_STATE_WORKING' });
    expect(readPush({ status_update: { task_id: 't3', status } })).toMatchObject({ taskId: 't3' });
    expect(readPush({ kind: 'status-update', taskId: 't4', status: { state: 'working' } })).toEqual({ taskId: 't4', state: 'working', text: undefined });
    expect(readPush({ kind: 'task', id: 't5', status: { state: 'completed' } })).toMatchObject({ taskId: 't5', state: 'completed' });
    expect(readPush(null)).toEqual({ taskId: undefined, state: undefined, text: undefined });
    expect(readPush([1, 2])).toEqual({ taskId: undefined, state: undefined, text: undefined });
  });
});

describe('cleanActivityText', () => {
  it('drops control and bidi characters, collapses space, caps at 120', () => {
    expect(cleanActivityText('  a\n\tb‎⁦c  ')).toBe('a b c');
    expect(cleanActivityText('\u0000‮')).toBeUndefined();
    expect(cleanActivityText('y'.repeat(300))).toHaveLength(120);
  });
});
