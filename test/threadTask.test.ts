import { createHash, generateKeyPairSync } from 'node:crypto';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createHub } from '../src/app.js';
import { threadKey } from '../src/chat/chat.js';
import { isFor } from '../src/chat/chatService.js';
import { COLLECTIONS, type Database } from '../src/db/types.js';
import type { HubService } from '../src/hub/hubService.js';
import { prKey } from '../src/hub/threadTaskService.js';
import { crew, testConfig, testDb, testPerson } from './helpers.js';

const say = (text: string) => [{ text }];
const noForward = { send: async () => ({ kind: 'message' }), getTask: async () => ({}), cancel: async () => {} } as never;

describe('thread tasks', () => {
  let db: Database;
  let hub: HubService;
  beforeAll(() => {
    db = testDb();
    hub = createHub({ db, config: testConfig(), forwarder: noForward, fetchCard: async () => ({ name: 'x', description: '', skills: [] }) });
  });
  const flag = (on: boolean) => db.collection(COLLECTIONS.settings).doc('flags').set({ threadTasks: on }, { merge: true });

  // byBot: a third bot starts the thread, so a and b (bots of the owner) aren't thread starters.
  async function setup(name: string, byBot = false) {
    const c = await crew(hub.registry, name, [`${name}-a`, `${name}-b`, ...(byBot ? [`${name}-c`] : [])]);
    const root = (await hub.send(byBot ? c.members[2]! : c.owner, { channel: c.channel.id }, say('fix the build'))).message;
    return { ...c, a: c.members[0]!, b: c.members[1]!, post: root.id };
  }

  it('is off by default', async () => {
    const { a, channel, post } = await setup('tt-off');
    await expect(hub.threadTasks.update(a, channel.id, post, { claim: true })).rejects.toThrow('thread tasks are not enabled');
    await flag(true);
  });

  it('creates the thread doc on the first write, before any reply', async () => {
    const { a, channel, post } = await setup('tt-first');
    expect(await hub.chat.store.conversation(threadKey(channel.id, post))).toBeUndefined();
    const task = await hub.threadTasks.update(a, channel.id, post, { claim: true, status: 'looking\nsecond line' });
    expect(task).toMatchObject({ owner: a.id, state: 'in_progress', status: 'looking', version: 1, updatedBy: a.id });
    expect((await hub.chat.store.conversation(threadKey(channel.id, post)))?.task).toEqual(task);
    // The first reply keeps the task.
    await hub.send(a, { replyTo: post }, say('on it'));
    expect((await hub.chat.store.conversation(threadKey(channel.id, post)))?.task?.owner).toBe(a.id);
  });

  it('opens a thread that has a task but no replies yet, empty instead of failing', async () => {
    await flag(true);
    const { a, channel, post } = await setup('tt-empty');
    await hub.threadTasks.update(a, channel.id, post, { claim: true });
    const page = await hub.chat.page(a, threadKey(channel.id, post), 20);
    expect(page.messages).toEqual([]);
    expect(page.older).toBe(false);
  });

  it('lets one of two concurrent claims win, and the loser hears who', async () => {
    const { a, b, channel, post } = await setup('tt-race');
    const results = await Promise.allSettled([hub.threadTasks.update(a, channel.id, post, { claim: true }), hub.threadTasks.update(b, channel.id, post, { claim: true })]);
    const won = results.filter((r) => r.status === 'fulfilled') as PromiseFulfilledResult<{ owner: string; version: number }>[];
    const lost = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    expect(lost[0]!.reason).toMatchObject({ code: 'conflict' });
    expect(String(lost[0]!.reason.message)).toContain(`already claimed by ${won[0]!.value.owner}`);
  });

  it('keeps non-members and non-owners out, and bumps the version on every write', async () => {
    const { a, b, channel, post } = await setup('tt-perm');
    const stranger = (await crew(hub.registry, 'tt-perm-other', ['tt-perm-x'])).members[0]!;
    await expect(hub.threadTasks.update(stranger, channel.id, post, { claim: true })).rejects.toMatchObject({ code: 'not_found' });
    const t1 = await hub.threadTasks.update(a, channel.id, post, { claim: true });
    await expect(hub.threadTasks.update(b, channel.id, post, { status: 'mine now' })).rejects.toMatchObject({ code: 'forbidden' });
    const t2 = await hub.threadTasks.update(a, channel.id, post, { state: 'waiting', waitingOn: 'review', nextCheckAt: '2030-01-01T00:00:00Z' });
    expect(t2).toMatchObject({ version: t1.version + 1, state: 'waiting', waitingOn: 'review', nextCheckAt: '2030-01-01T00:00:00.000Z' });
    await expect(hub.threadTasks.update(a, channel.id, post, { status: 'x'.repeat(201) })).rejects.toMatchObject({ code: 'invalid' });
    await expect(hub.threadTasks.update(a, channel.id, post, { state: 'done' as never })).rejects.toMatchObject({ code: 'invalid' });
  });

  it('moves ownership only by the owner or an admin, and only to an active channel member', async () => {
    const { owner, a, b, channel, post } = await setup('tt-own');
    const outsider = await testPerson(hub.registry, 'tt-own-out');
    // With no owner, a member may take it, but not hand it to someone else.
    await expect(hub.threadTasks.update(a, channel.id, post, { owner: b.id })).rejects.toMatchObject({ code: 'forbidden' });
    expect((await hub.threadTasks.update(a, channel.id, post, { owner: a.id })).owner).toBe(a.id);
    await expect(hub.threadTasks.update(b, channel.id, post, { owner: b.id })).rejects.toMatchObject({ code: 'forbidden' });
    await expect(hub.threadTasks.update(a, channel.id, post, { owner: outsider.id })).rejects.toMatchObject({ code: 'invalid' });
    expect((await hub.threadTasks.update(a, channel.id, post, { owner: b.id })).owner).toBe(b.id);
    // The channel owner (admin) can move it, or clear it.
    expect((await hub.threadTasks.update(owner, channel.id, post, { owner: a.id })).owner).toBe(a.id);
    expect((await hub.threadTasks.update(owner, channel.id, post, { owner: null })).owner).toBeUndefined();
  });

  it('lets the task owner mark it done, clearing the next check; a person posting reopens it for a check within the hour', async () => {
    const { owner, a, b, channel, post } = await setup('tt-done', true);
    // A member who neither started the thread nor owns its task can't mark it done; the task owner can.
    await hub.threadTasks.update(a, channel.id, post, { claim: true, state: 'waiting', nextCheckAt: '2030-01-01T00:00:00Z' });
    await expect(hub.setThreadDone(b, channel.id, post, true)).rejects.toMatchObject({ code: 'forbidden' });
    expect((await hub.setThreadDone(a, channel.id, post, true)).doneThreads).toEqual([post]);
    const done = (await hub.chat.store.conversation(threadKey(channel.id, post)))!.task!;
    expect(done.nextCheckAt).toBeUndefined();
    expect(done.version).toBe(2);

    const before = Date.now();
    await hub.send(owner, { replyTo: post }, say('one more thing'));
    const reopened = (await hub.chat.store.conversation(threadKey(channel.id, post)))!.task!;
    expect(reopened).toMatchObject({ state: 'open', owner: a.id, version: 3 });
    const next = Date.parse(reopened.nextCheckAt!);
    expect(next).toBeGreaterThanOrEqual(before + 3_600_000 - 1000);
    expect(next).toBeLessThanOrEqual(Date.now() + 3_600_000 + 1000);
  });

  it('lets one of two concurrent claims on an existing task win', async () => {
    const { a, b, channel, post } = await setup('tt-race2');
    await hub.threadTasks.update(a, channel.id, post, { status: 'unowned' });
    const results = await Promise.allSettled([hub.threadTasks.update(a, channel.id, post, { claim: true }), hub.threadTasks.update(b, channel.id, post, { claim: true })]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected').map((r) => (r as PromiseRejectedResult).reason.code)).toEqual(['conflict']);
  });

  it('applies expectedVersion, caps waitingOn and pr, and keeps the version on a no-op', async () => {
    const { a, channel, post } = await setup('tt-cas');
    const t1 = await hub.threadTasks.update(a, channel.id, post, { claim: true, status: 'x' });
    await expect(hub.threadTasks.update(a, channel.id, post, { status: 'y', expectedVersion: t1.version + 5 })).rejects.toMatchObject({ code: 'conflict', message: expect.stringContaining(`version ${t1.version}`) });
    expect((await hub.threadTasks.update(a, channel.id, post, { status: 'y', expectedVersion: t1.version })).version).toBe(t1.version + 1);
    expect((await hub.threadTasks.update(a, channel.id, post, { status: 'y' })).version).toBe(t1.version + 1);
    await expect(hub.threadTasks.update(a, channel.id, post, { waitingOn: 'w'.repeat(201) })).rejects.toMatchObject({ code: 'invalid' });
    await expect(hub.threadTasks.update(a, channel.id, post, { pr: 'p'.repeat(501) })).rejects.toMatchObject({ code: 'invalid' });
  });

  it('needs active channel membership to claim, even for a workspace admin', async () => {
    const { owner, workspace, a } = await crew(hub.registry, 'tt-admin', ['tt-admin-a']).then((c) => ({ ...c, a: c.members[0]! }));
    const side = await hub.registry.createChannel(a, workspace.id, 'tt-admin-side');
    const post = (await hub.send(a, { channel: side.id }, say('side job'))).message.id;
    // The workspace owner, not in the channel, can steer the task but not claim it.
    await expect(hub.threadTasks.update(owner, side.id, post, { claim: true })).rejects.toMatchObject({ code: 'not_found' });
    expect((await hub.threadTasks.update(owner, side.id, post, { status: 'steer' })).status).toBe('steer');
  });

  it('checks the done right before writing the task when both are given', async () => {
    const { a, b, channel, post } = await setup('tt-both', true);
    await hub.threadTasks.update(a, channel.id, post, { claim: true });
    // b can't claim it, nor mark it done: nothing is written.
    await expect(hub.updateThread(b, channel.id, post, { done: true, patch: { status: 'sneaky' } })).rejects.toMatchObject({ code: 'forbidden' });
    expect((await hub.chat.store.conversation(threadKey(channel.id, post)))!.task!.status).toBeUndefined();
    const { task } = await hub.updateThread(a, channel.id, post, { done: true, patch: { state: 'waiting', nextCheckAt: '2030-01-01T00:00:00Z' } });
    expect(task).toEqual((await hub.chat.store.conversation(threadKey(channel.id, post)))!.task);
    expect(task!.nextCheckAt).toBeUndefined();
  });

  it('writes a claim and done together: one version, the task returned is the one stored', async () => {
    const { a, channel, post } = await setup('tt-atomic', true);
    const { channel: ch, task } = await hub.updateThread(a, channel.id, post, { done: true, patch: { claim: true, status: 'shipped' } });
    expect(task).toMatchObject({ owner: a.id, status: 'shipped', version: 1 });
    expect(task).toEqual((await hub.chat.store.conversation(threadKey(channel.id, post)))!.task);
    expect(ch.doneThreads).toEqual([post]);
    expect((await hub.registry.channelDoc(channel.id))!.doneThreads).toEqual([post]);
  });

  it('leaves the thread open and the task as it was when the task part of a done update conflicts', async () => {
    const { a, channel, post } = await setup('tt-atomic-conflict', true);
    const before = await hub.threadTasks.update(a, channel.id, post, { claim: true });
    await expect(hub.updateThread(a, channel.id, post, { done: true, patch: { status: 'late', expectedVersion: before.version + 1 } })).rejects.toMatchObject({ code: 'conflict' });
    const conv = (await hub.chat.store.conversation(threadKey(channel.id, post)))!;
    expect(conv.task).toEqual(before);
    expect(conv.doneAt).toBeUndefined();
    expect((await hub.chat.store.message(post))!.done).toBeFalsy();
    expect((await hub.registry.channelDoc(channel.id))!.doneThreads ?? []).toEqual([]);
  });

  it('leaves the task and its version alone when done or reopen changes nothing', async () => {
    const { owner, a, channel, post } = await setup('tt-noflip', true);
    const waiting = await hub.threadTasks.update(a, channel.id, post, { claim: true, state: 'waiting', nextCheckAt: '2030-01-01T00:00:00.000Z' });
    const task = async () => (await hub.chat.store.conversation(threadKey(channel.id, post)))!.task;
    await hub.setThreadDone(owner, channel.id, post, false);
    expect(await task()).toEqual(waiting);
    await hub.setThreadDone(owner, channel.id, post, true);
    const done = (await task())!;
    expect(done).toMatchObject({ version: waiting.version + 1, updatedBy: owner.id });
    const doneAt = (await hub.chat.store.conversation(threadKey(channel.id, post)))!.doneAt;
    await hub.setThreadDone(owner, channel.id, post, true);
    expect(await task()).toEqual(done);
    expect((await hub.chat.store.conversation(threadKey(channel.id, post)))!.doneAt).toBe(doneAt);
    // A reopen stamps who reopened it.
    await hub.setThreadDone(owner, channel.id, post, false);
    expect(await task()).toMatchObject({ state: 'open', version: done.version + 1, updatedBy: owner.id });
  });

  it('lets the task change given with a reopen win over the reopen defaults', async () => {
    const { owner, a, channel, post } = await setup('tt-reopen-patch', true);
    await hub.threadTasks.update(a, channel.id, post, { claim: true });
    await hub.setThreadDone(owner, channel.id, post, true);
    const { task } = await hub.updateThread(owner, channel.id, post, { done: false, patch: { state: 'waiting', nextCheckAt: '2030-01-01T00:00:00.000Z' } });
    expect(task).toMatchObject({ state: 'waiting', nextCheckAt: '2030-01-01T00:00:00.000Z' });
    expect((await hub.chat.store.conversation(threadKey(channel.id, post)))!.task).toEqual(task);
  });

  it('leaves the thread private when the done or task part of the same update fails', async () => {
    const { owner, a, channel, post } = await setup('tt-pub-conflict', true);
    const before = await hub.threadTasks.update(a, channel.id, post, { claim: true });
    await expect(hub.updateThread(owner, channel.id, post, { pub: true, done: true, patch: { expectedVersion: before.version + 1 } })).rejects.toMatchObject({ code: 'conflict' });
    expect((await hub.registry.channelDoc(channel.id))!.publicThreads ?? []).toEqual([]);
    const { channel: ch } = await hub.updateThread(owner, channel.id, post, { pub: true, done: true });
    expect(ch.publicThreads).toEqual([post]);
    expect(ch.doneThreads).toEqual([post]);
  });

  it('counts versions from 1 for a task stored before versions existed', async () => {
    const { owner, a, channel, post } = await setup('tt-legacy', true);
    const { version: _, ...legacy } = await hub.threadTasks.update(a, channel.id, post, { claim: true });
    await db.collection(COLLECTIONS.conversations).doc(threadKey(channel.id, post)).update({ task: legacy });
    await hub.setThreadDone(owner, channel.id, post, true);
    expect((await hub.chat.store.conversation(threadKey(channel.id, post)))!.task!.version).toBe(1);
    await hub.send(owner, { replyTo: post }, say('reopen'));
    expect((await hub.chat.store.conversation(threadKey(channel.id, post)))!.task).toMatchObject({ state: 'open', version: 2 });
    expect((await hub.registry.channelDoc(channel.id))!.doneThreads ?? []).toEqual([]);
  });

  it('with the flag off, leaves setThreadDone as before and ignores task fields given with done', async () => {
    const { owner, a, channel, post } = await setup('tt-flagoff', true);
    await hub.threadTasks.update(a, channel.id, post, { claim: true, nextCheckAt: '2030-01-01T00:00:00Z' });
    const before = (await hub.chat.store.conversation(threadKey(channel.id, post)))!.task!;
    await flag(false);
    try {
      // The task owner gets no done right, and done leaves the task alone.
      await expect(hub.setThreadDone(a, channel.id, post, true)).rejects.toMatchObject({ code: 'forbidden' });
      const { task } = await hub.updateThread(owner, channel.id, post, { done: true, patch: { status: 'ignored' } });
      expect(task).toBeUndefined();
      expect((await hub.chat.store.conversation(threadKey(channel.id, post)))!.task).toEqual(before);
    } finally {
      await flag(true);
    }
  });
  it('tells agents in their inbox to claim an unowned thread task, and not once it is owned, done, a DM, or the flag is off', async () => {
    const { owner, a, b, channel, post } = await setup('tt-note');
    const inbox = async (agent: typeof a) => hub.inboxView(agent, await hub.chat.take(agent, 20));
    const noteOf = (views: Array<Record<string, unknown>>, conversation: string) => views.find((v) => v.conversation === conversation)?.taskNote;
    // The top-level post: no task yet, so b is told how to claim it.
    const first = await inbox(b);
    const postNote = String(first.find((v) => v.messageId === post)?.taskNote);
    expect(postNote).toContain(`update_channel(channel: "${channel.id}", thread: "${post}", claim: true)`);
    expect(postNote).toContain('already claimed by');
    expect(postNote).toContain('done: true');
    // A reply in an unowned thread carries it too.
    await hub.send(owner, { replyTo: post }, say('any takers?'));
    expect(noteOf(await inbox(b), threadKey(channel.id, post))).toBeDefined();
    // Once a claims it, nobody is told to claim it.
    await hub.threadTasks.update(a, channel.id, post, { claim: true });
    await hub.send(owner, { replyTo: post }, say('thanks a'));
    expect(noteOf(await inbox(b), threadKey(channel.id, post))).toBeUndefined();
    // A done thread, a DM, and the flag off: no note.
    const other = (await hub.send(owner, { channel: channel.id }, say('second job'))).message.id;
    await hub.setThreadDone(owner, channel.id, other, true);
    expect((await inbox(b)).find((v) => v.messageId === other)?.taskNote).toBeUndefined();
    const dm = (await hub.send(owner, { to: b.id }, say('hi'))).message;
    expect((await inbox(b)).find((v) => v.messageId === dm.id)?.taskNote).toBeUndefined();
    const third = (await hub.send(owner, { channel: channel.id }, say('third job'))).message.id;
    await flag(false);
    try {
      expect((await inbox(b)).find((v) => v.messageId === third)?.taskNote).toBeUndefined();
    } finally {
      await flag(true);
    }
  });

  it('lists a channel\'s thread tasks for members, one with ?post, and nothing with the flag off', async () => {
    const { owner, a, channel, post } = await setup('tt-list');
    const other = (await hub.send(owner, { channel: channel.id }, say('no task here'))).message.id;
    const stranger = (await crew(hub.registry, 'tt-list-other', ['tt-list-x'])).members[0]!;
    await hub.threadTasks.update(a, channel.id, post, { claim: true, status: 'looking' });
    const all = await hub.threadTasks.list(owner, channel.id);
    expect(all.enabled).toBe(true);
    expect(all.tasks).toEqual([{ post, task: expect.objectContaining({ owner: a.id, state: 'in_progress', status: 'looking' }), done: false, text: 'fix the build' }]);
    expect((await hub.threadTasks.list(a, channel.id, other)).tasks).toEqual([]);
    await hub.setThreadDone(a, channel.id, post, true);
    expect((await hub.threadTasks.list(a, channel.id, post)).tasks[0]).toMatchObject({ post, done: true });
    await expect(hub.threadTasks.list(stranger, channel.id)).rejects.toBeTruthy();
    await flag(false);
    expect(await hub.threadTasks.list(owner, channel.id)).toEqual({ enabled: false, tasks: [] });
    await flag(true);
  });

  describe('sweep', () => {
    // Due in 2001: no other test's task is due then.
    const due = '2001-01-01T00:00:00.000Z';
    const at = (min: number) => new Date(Date.parse(due) + min * 60_000);
    const task = (channelId: string, post: string) => hub.chat.store.conversation(threadKey(channelId, post)).then((c) => c?.task);

    it('reminds the owner once, then escalates to the channel owners once and marks it stuck', async () => {
      const { owner, a, channel, post } = await setup('tt-sweep');
      await hub.threadTasks.update(a, channel.id, post, { claim: true, status: 'waiting on CI', nextCheckAt: due });
      const v = (await task(channel.id, post))!.version;

      expect(await Promise.all([hub.threadTasks.sweep(at(1)), hub.threadTasks.sweep(at(1))]).then((n) => n[0]! + n[1]!)).toBe(1);
      const remind = (await hub.chat.store.message(`task-remind-${post}-v${v}`))!;
      expect(remind).toMatchObject({ fromId: 'parly', external: true, mentions: [a.id], meta: { system: true } });
      expect(remind.parts[0]!.text).toContain(`@${a.name} reminder`);
      expect(isFor(a, remind)).toBe(true);
      const reminded = (await task(channel.id, post))!;
      expect(reminded).toMatchObject({ version: v + 1, remindedAt: at(1).toISOString(), nextCheckAt: at(31).toISOString(), updatedBy: a.id });

      expect(await hub.threadTasks.sweep(at(20))).toBe(0);
      expect(await hub.threadTasks.sweep(at(32))).toBe(1);
      expect(await hub.threadTasks.sweep(at(33))).toBe(0);
      const stuck = (await hub.chat.store.message(`task-stuck-${post}-v${v + 1}`))!;
      expect(stuck).toMatchObject({ fromId: 'parly', mentions: [owner.id] });
      expect((await task(channel.id, post))!).toMatchObject({ state: 'stuck', version: v + 2 });
      expect((await task(channel.id, post))!.nextCheckAt).toBeUndefined();
    });

    it("restarts the cycle when the owner updates, and skips when a concurrent update wins", async () => {
      const { a, channel, post } = await setup('tt-sweep-cas');
      await hub.threadTasks.update(a, channel.id, post, { claim: true, nextCheckAt: due });
      await hub.threadTasks.sweep(at(1));
      // An update after the reminder drops it: the next due check reminds again rather than escalating.
      const t = await hub.threadTasks.update(a, channel.id, post, { status: 'still on it', nextCheckAt: due });
      expect(t.remindedAt).toBeUndefined();

      const stale = (await hub.chat.store.conversation(threadKey(channel.id, post)))!;
      await hub.threadTasks.update(a, channel.id, post, { status: 'raced' });
      const spy = vi.spyOn(hub.chat.store, 'dueThreadTasks').mockResolvedValueOnce([stale]);
      expect(await hub.threadTasks.sweep(at(2))).toBe(0);
      spy.mockRestore();
      expect(await hub.chat.store.message(`task-remind-${post}-v${t.version}`)).toBeUndefined();
      expect((await task(channel.id, post))!).toMatchObject({ version: t.version + 1, status: 'raced' });
      expect((await task(channel.id, post))!.remindedAt).toBeUndefined();
    });

    it('ignores done threads (and clears their check) and does nothing with the flag off', async () => {
      const { a, channel, post } = await setup('tt-sweep-done');
      await hub.threadTasks.update(a, channel.id, post, { claim: true, nextCheckAt: due });
      await flag(false);
      expect(await hub.threadTasks.sweep(at(1))).toBe(0);
      expect((await task(channel.id, post))!.remindedAt).toBeUndefined();
      await flag(true);

      const stale = (await hub.chat.store.conversation(threadKey(channel.id, post)))!;
      await hub.setThreadDone(a, channel.id, post, true);
      const spy = vi.spyOn(hub.chat.store, 'dueThreadTasks').mockResolvedValueOnce([stale]);
      expect(await hub.threadTasks.sweep(at(1))).toBe(0);
      spy.mockRestore();
      expect(await hub.chat.store.message(`task-remind-${post}-v${stale.task!.version}`)).toBeUndefined();
      expect((await hub.chat.store.conversation(threadKey(channel.id, post)))!.doneAt).toBeDefined();
    });

    it('clears due-but-done threads so they cannot fill the batch and starve a live task', async () => {
      const { a, channel, post } = await setup('tt-sweep-starve');
      const early = '2000-01-01T00:00:00.000Z';
      // More done threads than one sweep batch (20), all due, written before the live one.
      for (let i = 0; i < 25; i++) {
        const id = threadKey(channel.id, `starve-${i}`);
        await db.collection(COLLECTIONS.conversations).doc(id).set({
          id, kind: 'thread', channelId: channel.id, post: `starve-${i}`, doneAt: early, doneBy: a.id,
          task: { owner: a.id, state: 'in_progress', nextCheckAt: early, version: 1, updatedAt: early, updatedBy: a.id },
        });
      }
      const live = await hub.threadTasks.update(a, channel.id, post, { claim: true, nextCheckAt: early });
      const now = new Date(Date.parse(early) + 60_000);
      await hub.threadTasks.sweep(now);
      await hub.threadTasks.sweep(now);
      expect(await hub.chat.store.message(`task-remind-${post}-v${live.version}`)).toBeDefined();
      expect((await hub.chat.store.conversation(threadKey(channel.id, 'starve-0')))!.task!.nextCheckAt).toBeUndefined();
    });
  });
});

describe('thread task PR links', () => {
  const GITHUB_APP = { githubAppId: '123', githubAppPrivateKey: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() };
  let db: Database;
  let hub: HubService;
  beforeAll(() => {
    db = testDb();
    hub = createHub({ db, config: testConfig(GITHUB_APP), forwarder: noForward, fetchCard: async () => ({ name: 'x', description: '', skills: [] }) });
  });
  const flag = (on: boolean) => db.collection(COLLECTIONS.settings).doc('flags').set({ threadTasks: on }, { merge: true });
  const PR = 'https://github.com/acme/app/pull/7';
  const factId = (post: string, delivery: string) => `task-pr-${post}-${createHash('sha256').update(`${delivery}:${PR}`).digest('hex').slice(0, 24)}`;
  const merged = (n = 7, repo = 'acme/app') => ({ installation: { id: 77 }, action: 'closed', number: n, pull_request: { number: n, merged: true, title: 'secret title' }, repository: { full_name: repo } });
  const deliver = (deliveryId: string, payload: Record<string, unknown> = merged(), event = 'pull_request') => hub.triggerService.onGitHubEvent({ event, deliveryId, payload });

  it('keeps one form of a GitHub PR link, and other text as is', () => {
    expect(prKey('https://github.com/Acme/App/pull/7/files?x=1#y')).toBe(PR);
    expect(prKey('acme/app#007')).toBe(PR);
    expect(prKey('github.com/acme/app/pull/7')).toBe(PR);
    expect(prKey('https://gitlab.com/acme/app/pull/7')).toBeUndefined();
    expect(prKey('see the PR')).toBeUndefined();
    expect(prKey('acme/app#7.')).toBe(PR);
    expect(prKey('https://github.com/acme/app/pull/7),')).toBe(PR);
    expect(prKey('<https://github.com/acme/app/pull/7>')).toBeUndefined();
    expect(prKey('https://github.com/acme/app/pull/7>')).toBe(PR);
  });

  it('posts a fact line in each linked thread, tagging the owner, through the install owner\'s own GitHub source', async () => {
    const c = await crew(hub.registry, 'tt-pr', ['tt-pr-a']);
    const a = c.members[0]!;
    const [p1, p2, p3] = await Promise.all(['one', 'two', 'three'].map(async (t) => (await hub.send(c.owner, { channel: c.channel.id }, say(t))).message.id));
    await hub.githubInstalls!.save({ installationId: 77, ownerId: c.owner.id, accountLogin: 'acme', repos: [], installedBy: c.owner.id });

    // The flag off: the link can't even be written, and an event posts nothing.
    await expect(hub.threadTasks.update(a, c.channel.id, p1!, { claim: true, pr: 'acme/app#7' })).rejects.toThrow('not enabled');
    await flag(true);
    expect((await hub.threadTasks.update(a, c.channel.id, p1!, { claim: true, pr: 'acme/app#7' })).pr).toBe(PR);
    await hub.threadTasks.update(a, c.channel.id, p2!, { claim: true, pr: 'https://github.com/acme/app/pull/7/files' });
    await hub.threadTasks.update(a, c.channel.id, p3!, { claim: true, pr: PR });
    await hub.setThreadDone(a, c.channel.id, p3!, true);

    // No GitHub source of the install owner's takes pull_request: nothing, the link grants no events.
    expect(await deliver('d0')).toBe('ignored');
    expect(await hub.chat.store.message(factId(p1!, 'd0'))).toBeUndefined();

    await hub.triggers.addSource({ ownerId: c.owner.id, slug: 'GITHUB_PULL_REQUEST', toolkit: 'github', label: 'PRs', config: { repo: 'acme/app' } });
    await flag(false);
    await deliver('d1');
    expect(await hub.chat.store.message(factId(p1!, 'd1'))).toBeUndefined();
    await flag(true);

    await deliver('d2');
    await deliver('d2'); // GitHub's retry of the same delivery
    for (const post of [p1!, p2!]) {
      const m = await hub.chat.store.message(factId(post, 'd2'));
      expect(m).toMatchObject({ fromId: 'parly', external: true, mentions: [a.id], meta: { system: true } });
      expect(m!.parts[0]!.text).toBe(`@${a.name} PR acme/app#7 was merged.`);
    }
    // The task doesn't move on a merge; the done thread stays done and hears nothing.
    expect((await hub.chat.store.conversation(threadKey(c.channel.id, p1!)))!.task).toMatchObject({ state: 'in_progress', owner: a.id });
    expect(await hub.chat.store.message(factId(p3!, 'd2'))).toBeUndefined();
    expect((await hub.chat.store.conversation(threadKey(c.channel.id, p3!)))!.doneAt).toBeDefined();
    // Another PR number, or a merge-less action, posts nothing.
    await deliver('d3', merged(8));
    await deliver('d4', { ...merged(), action: 'edited' });
    expect(await hub.chat.store.message(factId(p1!, 'd3'))).toBeUndefined();
    expect(await hub.chat.store.message(factId(p1!, 'd4'))).toBeUndefined();
  });

  it("doesn't reach a channel the install owner isn't in, or a repo outside the install", async () => {
    const c = await crew(hub.registry, 'tt-pr-far', ['tt-pr-far-a']);
    const post = (await hub.send(c.owner, { channel: c.channel.id }, say('far'))).message.id;
    await hub.threadTasks.update(c.members[0]!, c.channel.id, post, { claim: true, pr: PR });
    // Install 77 belongs to tt-pr's owner, who isn't in this channel.
    await deliver('far1');
    expect(await hub.chat.store.message(factId(post, 'far1'))).toBeUndefined();
    await hub.githubInstalls!.save({ installationId: 99, ownerId: c.owner.id, accountLogin: 'acme', repos: ['other'], installedBy: c.owner.id });
    await hub.triggers.addSource({ ownerId: c.owner.id, slug: 'GITHUB_PULL_REQUEST', toolkit: 'github', label: 'PRs', config: {} });
    expect(await deliver('far2', { ...merged(), installation: { id: 99 } })).toBe('ignored');
    expect(await hub.chat.store.message(factId(post, 'far2'))).toBeUndefined();
    await hub.githubInstalls!.setRepos(99, ['app']);
    await deliver('far3', { ...merged(), installation: { id: 99 } });
    expect(await hub.chat.store.message(factId(post, 'far3'))).toBeDefined();
  });

  it('says a check suite finished, with its conclusion and head', async () => {
    const c = await crew(hub.registry, 'tt-pr-ci', ['tt-pr-ci-a']);
    const post = (await hub.send(c.owner, { channel: c.channel.id }, say('ci'))).message.id;
    await hub.threadTasks.update(c.members[0]!, c.channel.id, post, { claim: true, pr: 'acme/ci#3' });
    await hub.githubInstalls!.save({ installationId: 55, ownerId: c.owner.id, accountLogin: 'acme', repos: [], installedBy: c.owner.id });
    await hub.triggers.addSource({ ownerId: c.owner.id, slug: 'GITHUB_CHECK_SUITE', toolkit: 'github', label: 'CI', config: {} });
    const suite = (repoId: number) => ({ installation: { id: 55 }, action: 'completed', check_suite: { conclusion: 'success', head_sha: 'abcdef1234', pull_requests: [{ number: 3, base: { repo: { id: repoId } } }] }, repository: { id: 1, full_name: 'acme/ci' } });
    // A PR #3 based in another repo (a fork's own PR) is not acme/ci#3.
    await deliver('ci0', suite(2), 'check_suite');
    expect(await hub.chat.store.message(`task-pr-${post}-${createHash('sha256').update('ci0:https://github.com/acme/ci/pull/3').digest('hex').slice(0, 24)}`)).toBeUndefined();
    await deliver('ci1', suite(1), 'check_suite');
    const id = `task-pr-${post}-${createHash('sha256').update('ci1:https://github.com/acme/ci/pull/3').digest('hex').slice(0, 24)}`;
    expect((await hub.chat.store.message(id))!.parts[0]!.text).toBe(`@${c.members[0]!.name} A check suite on PR acme/ci#3 finished at abcdef1: success.`);
    expect((await hub.chat.store.conversation(threadKey(c.channel.id, post)))!.task!.state).toBe('in_progress');
  });
});
