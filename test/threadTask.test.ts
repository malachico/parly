import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createHub } from '../src/app.js';
import { threadKey } from '../src/chat/chat.js';
import { COLLECTIONS, type Database } from '../src/db/types.js';
import type { HubService } from '../src/hub/hubService.js';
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

  it("takes a free task on reply's in_progress, and leaves an owned one alone", async () => {
    const { owner, a, b, channel, post } = await setup('tt-take');
    expect((await hub.threadTasks.update(a, channel.id, post, { state: 'in_progress', takeIfFree: true })).owner).toBe(a.id);
    await expect(hub.threadTasks.update(b, channel.id, post, { state: 'in_progress', takeIfFree: true })).rejects.toMatchObject({ code: 'forbidden' });
    // An admin moving it along doesn't take it.
    expect((await hub.threadTasks.update(owner, channel.id, post, { state: 'in_progress', status: 'nudged', takeIfFree: true })).owner).toBe(a.id);
  });

  it('keeps non-members and non-owners out, and bumps the version on every write', async () => {
    const { a, b, channel, post } = await setup('tt-perm');
    const stranger = (await crew(hub.registry, 'tt-perm-other', ['tt-perm-x'])).members[0]!;
    await expect(hub.threadTasks.update(stranger, channel.id, post, { claim: true })).rejects.toMatchObject({ code: 'not_found' });
    const t1 = await hub.threadTasks.update(a, channel.id, post, { claim: true });
    await expect(hub.threadTasks.update(b, channel.id, post, { status: 'mine now' })).rejects.toMatchObject({ code: 'forbidden' });
    const t2 = await hub.threadTasks.update(a, channel.id, post, { state: 'waiting' });
    expect(t2).toMatchObject({ version: t1.version + 1, state: 'waiting' });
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

  it('lets the task owner mark it done; a person posting reopens it', async () => {
    const { owner, a, b, channel, post } = await setup('tt-done', true);
    // A member who neither started the thread nor owns its task can't mark it done; the task owner can.
    await hub.threadTasks.update(a, channel.id, post, { claim: true, state: 'waiting' });
    await expect(hub.setThreadDone(b, channel.id, post, true)).rejects.toMatchObject({ code: 'forbidden' });
    expect((await hub.setThreadDone(a, channel.id, post, true)).doneThreads).toEqual([post]);
    const done = (await hub.chat.store.conversation(threadKey(channel.id, post)))!.task!;
    expect(done.version).toBe(2);

    await hub.send(owner, { replyTo: post }, say('one more thing'));
    const reopened = (await hub.chat.store.conversation(threadKey(channel.id, post)))!.task!;
    expect(reopened).toMatchObject({ state: 'open', owner: a.id, version: 3 });
  });

  it('keeps the task current: the owner posting refreshes it, a person posting wakes a waiting task', async () => {
    const { owner, a, b, channel, post } = await setup('tt-auto', true);
    const task = async () => (await hub.chat.store.conversation(threadKey(channel.id, post)))!.task!;
    await hub.threadTasks.update(a, channel.id, post, { claim: true, state: 'waiting' });
    await hub.send(b, { replyTo: post }, say('not the owner'));
    await hub.chat.post(owner, { channelId: channel.id, thread: post }, { parts: [{ text: '🪝 ci: green' }], meta: { webhook: { id: 'w', name: 'ci' } } });
    expect(await task()).toMatchObject({ state: 'waiting', version: 1 });
    await hub.send(a, { replyTo: post }, say('still waiting on review'));
    expect(await task()).toMatchObject({ state: 'waiting', version: 2, updatedBy: a.id });
    await hub.send(owner, { replyTo: post }, say('reviewed'));
    expect(await task()).toMatchObject({ state: 'in_progress', owner: a.id, version: 3, updatedBy: owner.id });
  });

  it('lets one of two concurrent claims on an existing task win', async () => {
    const { a, b, channel, post } = await setup('tt-race2');
    await hub.threadTasks.update(a, channel.id, post, { status: 'unowned' });
    const results = await Promise.allSettled([hub.threadTasks.update(a, channel.id, post, { claim: true }), hub.threadTasks.update(b, channel.id, post, { claim: true })]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected').map((r) => (r as PromiseRejectedResult).reason.code)).toEqual(['conflict']);
  });

  it('keeps the version on a no-op, and logs a claim conflict', async () => {
    const { a, b, channel, post } = await setup('tt-noop');
    const t1 = await hub.threadTasks.update(a, channel.id, post, { claim: true, status: 'x' });
    expect((await hub.threadTasks.update(a, channel.id, post, { status: 'y' })).version).toBe(t1.version + 1);
    expect((await hub.threadTasks.update(a, channel.id, post, { status: 'y' })).version).toBe(t1.version + 1);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await expect(hub.threadTasks.update(b, channel.id, post, { claim: true })).rejects.toMatchObject({ code: 'conflict' });
      expect(warn).toHaveBeenCalledWith('thread task claim conflict', expect.objectContaining({ channelId: channel.id, post, owner: a.id, caller: b.id }));
    } finally {
      warn.mockRestore();
    }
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
    const { task } = await hub.updateThread(a, channel.id, post, { done: true, patch: { state: 'waiting' } });
    expect(task).toEqual((await hub.chat.store.conversation(threadKey(channel.id, post)))!.task);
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
    const { owner, a, channel, post } = await setup('tt-atomic-conflict', true);
    const before = await hub.threadTasks.update(a, channel.id, post, { claim: true });
    await expect(hub.updateThread(owner, channel.id, post, { done: true, patch: { claim: true } })).rejects.toMatchObject({ code: 'conflict' });
    const conv = (await hub.chat.store.conversation(threadKey(channel.id, post)))!;
    expect(conv.task).toEqual(before);
    expect(conv.doneAt).toBeUndefined();
    expect((await hub.chat.store.message(post))!.done).toBeFalsy();
    expect((await hub.registry.channelDoc(channel.id))!.doneThreads ?? []).toEqual([]);
  });

  it('leaves the task and its version alone when done or reopen changes nothing', async () => {
    const { owner, a, channel, post } = await setup('tt-noflip', true);
    const waiting = await hub.threadTasks.update(a, channel.id, post, { claim: true, state: 'waiting' });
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
    const { task } = await hub.updateThread(owner, channel.id, post, { done: false, patch: { state: 'waiting' } });
    expect(task).toMatchObject({ state: 'waiting' });
    expect((await hub.chat.store.conversation(threadKey(channel.id, post)))!.task).toEqual(task);
  });

  it('leaves the thread private when the done or task part of the same update fails', async () => {
    const { owner, a, channel, post } = await setup('tt-pub-conflict', true);
    await hub.threadTasks.update(a, channel.id, post, { claim: true });
    await expect(hub.updateThread(owner, channel.id, post, { pub: true, done: true, patch: { claim: true } })).rejects.toMatchObject({ code: 'conflict' });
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
    await hub.threadTasks.update(a, channel.id, post, { claim: true });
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

});
