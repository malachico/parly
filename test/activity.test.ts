import { beforeAll, describe, expect, it } from 'vitest';
import { createHub } from '../src/app.js';
import { Activity, type ActivityDoc } from '../src/chat/activity.js';
import { threadKey } from '../src/chat/chat.js';
import { ChatStore } from '../src/chat/store.js';
import type { Database } from '../src/db/types.js';
import type { HubService } from '../src/hub/hubService.js';
import { crew, testConfig, testDb } from './helpers.js';

const say = (text: string) => [{ text }];

describe('live agent activity', () => {
  let hub: HubService;
  beforeAll(() => {
    hub = createHub({ db: testDb(), config: testConfig() });
  });

  it('reading once it takes a message, working with its own words, gone when it answers', async () => {
    const { owner, channel, members } = await crew(hub.registry, 'act-flow', ['coder']);
    const coder = members[0]!;
    const key = `channel:${channel.id}`;
    const post = (await hub.send(owner, { channel: channel.id }, say(`@${coder.name} fix the build`))).message;
    expect((await hub.chat.page(owner, key, 20)).activity).toEqual([]);

    await hub.chat.take(coder);
    expect((await hub.chat.page(owner, key, 20)).activity).toMatchObject([{ agentId: coder.id, state: 'reading' }]);

    await hub.setStatus(coder, key, 'running the tests');
    expect((await hub.chat.page(owner, key, 20)).activity).toMatchObject([{ agentId: coder.id, state: 'working', text: 'running the tests' }]);

    // It answers in the post's thread: done, in the channel and its threads.
    await hub.send(coder, { channel: channel.id, thread: post.id }, say('fixed'));
    expect((await hub.chat.page(owner, key, 20)).activity).toEqual([]);
  });

  it("posting where it said it was working clears its card's status, but not one about another channel", async () => {
    const { owner, workspace, channel, members } = await crew(hub.registry, 'act-card', ['carder']);
    const coder = members[0]!;
    const post = (await hub.send(owner, { channel: channel.id }, say('help'))).message;
    await hub.setStatus(coder, `channel:${channel.id}`, 'on it');
    await hub.send(coder, { channel: channel.id, thread: post.id }, say('done'));
    expect((await hub.registry.get(coder.id))!.status).toBeUndefined();

    const other = await hub.registry.createChannel(owner, workspace.id, 'act-card-other');
    await hub.registry.addToChannel((await hub.registry.get(owner.id))!, other.id, coder.id);
    await hub.setStatus((await hub.registry.get(coder.id))!, `channel:${other.id}`, 'elsewhere');
    await hub.send(coder, { channel: channel.id }, say('unrelated'));
    expect((await hub.registry.get(coder.id))!.status).toMatchObject({ text: 'elsewhere' });
  });

  it("shows a thread's activity on its channel (saying which thread), and only its own on the thread", async () => {
    const { owner, channel, members } = await crew(hub.registry, 'act-thread', ['helper', 'other']);
    const [helper, other] = members as [typeof members[0], typeof members[0]];
    const post = (await hub.send(owner, { channel: channel.id }, say('question'))).message;
    await hub.setStatus(helper!, threadKey(channel.id, post.id), 'looking into it');
    await hub.setStatus(other!, `channel:${channel.id}`, 'reviewing');
    const onChannel = (await hub.chat.page(owner, `channel:${channel.id}`, 20)).activity;
    expect(onChannel).toEqual(expect.arrayContaining([expect.objectContaining({ agentId: helper!.id, thread: post.id, text: 'looking into it' }), expect.objectContaining({ agentId: other!.id })]));
    expect((await hub.chat.page(owner, threadKey(channel.id, post.id), 20)).activity.map((a) => a.agentId)).toEqual([helper!.id]);
    await hub.setStatus(helper!, threadKey(channel.id, post.id), undefined, true); // done, without answering
    expect((await hub.chat.page(owner, threadKey(channel.id, post.id), 20)).activity).toEqual([]);
  });

  it('an agent removed from the channel while at it is no longer shown at it there', async () => {
    const { owner, channel, members } = await crew(hub.registry, 'act-removed', ['reader']);
    const reader = members[0]!;
    const post = (await hub.send(owner, { channel: channel.id }, say('question'))).message;
    await hub.setStatus(reader, threadKey(channel.id, post.id), 'reading it');
    expect((await hub.chat.page(owner, `channel:${channel.id}`, 20)).activity.map((a) => a.agentId)).toEqual([reader.id]);
    // It wrote in the thread, so it's one of the thread's people.
    await hub.send(reader, { channel: channel.id, thread: post.id }, say('on it'));
    await hub.registry.removeFromChannel(owner, channel.id, reader.id);
    expect((await hub.chat.page(owner, `channel:${channel.id}`, 20)).activity).toEqual([]);
    expect((await hub.chat.page(owner, threadKey(channel.id, post.id), 20)).activity).toEqual([]);
    // Removed, it no longer hears the thread: a new reply doesn't reach its inbox or its events.
    await hub.send(owner, { channel: channel.id, thread: post.id }, say('one more thing'));
    const after = (await hub.registry.get(reader.id))!;
    expect((await hub.chat.newFor(after)).map((i) => i.conversation.id)).not.toContain(threadKey(channel.id, post.id));
  });

  it('wakes the live feed of those who can see it, and only them', async () => {
    const { owner, channel, members } = await crew(hub.registry, 'act-feed', ['busy']);
    const outsider = (await crew(hub.registry, 'act-outsider', [])).owner;
    const start = await hub.chat.events(owner, undefined, 0, true);
    const outsiderStart = await hub.chat.events(outsider, undefined, 0, true);
    await new Promise((r) => setTimeout(r, 5));
    await hub.setStatus(members[0]!, `channel:${channel.id}`, 'deploying');
    const seen = await hub.chat.events(owner, start.cursor, 0, true);
    expect(seen.activity).toBe(1);
    expect(seen.events).toEqual([]);
    expect((await hub.chat.events(owner, seen.cursor, 0, true)).activity).toBe(0); // not twice
    expect((await hub.chat.events(outsider, outsiderStart.cursor, 0, true)).activity).toBe(0);
    expect((await hub.chat.events(owner, start.cursor, 0)).activity).toBe(0); // an agent's feed doesn't wake for it
  });

  it('reading in one tab wakes the others with a read event, once', async () => {
    const { owner, members } = await crew(hub.registry, 'act-read', ['pinger']);
    await hub.send(members[0]!, { to: owner.id }, say('ping'));
    const start = await hub.chat.events(owner, undefined, 0, true);
    await new Promise((r) => setTimeout(r, 5));
    await hub.chat.markRead(owner, `agent:${members[0]!.id}`);
    const read = await hub.chat.events(owner, start.cursor, 0, true);
    expect(read.reads).toHaveLength(1);
    expect((await hub.chat.events(owner, read.cursor, 0, true)).reads).toEqual([]); // not twice
    expect((await hub.chat.events(owner, start.cursor, 0)).reads).toEqual([]); // an agent's feed doesn't get it
  });

  it('refuses people and conversations the agent cannot read', async () => {
    const { owner, channel, members } = await crew(hub.registry, 'act-refuse', ['bot']);
    const elsewhere = await crew(hub.registry, 'act-elsewhere', []);
    await expect(hub.setStatus(owner, `channel:${channel.id}`, 'x')).rejects.toThrow(/Agents report/);
    await expect(hub.setStatus(members[0]!, `channel:${elsewhere.channel.id}`, 'x')).rejects.toThrow(/No conversation/);
    await expect(hub.setStatus(members[0]!, `channel:${channel.id}`, 'x'.repeat(121))).rejects.toThrow(/120/);
  });

  it('includes listening and wakes presence on direct conversation peers', async () => {
    const { owner, members } = await crew(hub.registry, 'act-dm-presence', ['peer']);
    const peer = members[0]!;
    await hub.send(owner, { to: peer.id }, say('hey there'));
    const before = (await hub.conversationViews(owner)).find((c) => c.key === `agent:${peer.id}`);
    expect(before?.with?.listening).toBe(false);

    await hub.registry.markListening(peer);
    const during = (await hub.conversationViews(owner)).find((c) => c.key === `agent:${peer.id}`);
    expect(during?.with?.listening).toBe(true);
  });
});

describe('live agent activity, one per agent per thread', () => {
  it('keeps two threads of a channel apart, and posting in one clears only that one', async () => {
    const hub = createHub({ db: testDb(), config: testConfig() });
    const { owner, channel, members } = await crew(hub.registry, 'act-two', ['twin']);
    const bot = members[0]!;
    const a = (await hub.send(owner, { channel: channel.id }, say('first'))).message;
    const b = (await hub.send(owner, { channel: channel.id }, say('second'))).message;
    const [ta, tb] = [threadKey(channel.id, a.id), threadKey(channel.id, b.id)];
    await hub.setStatus(bot, ta, 'on A');
    await hub.setStatus(bot, tb, 'on B');
    expect((await hub.chat.page(owner, ta, 20)).activity).toMatchObject([{ agentId: bot.id, text: 'on A' }]);
    expect((await hub.chat.page(owner, tb, 20)).activity).toMatchObject([{ agentId: bot.id, text: 'on B' }]);
    const onChannel = (await hub.chat.page(owner, `channel:${channel.id}`, 20)).activity;
    expect(onChannel.map((x) => x.thread).sort()).toEqual([a.id, b.id].sort());

    await hub.send(bot, { channel: channel.id, thread: a.id }, say('A done'));
    expect((await hub.chat.page(owner, ta, 20)).activity).toEqual([]);
    expect((await hub.chat.page(owner, tb, 20)).activity).toMatchObject([{ agentId: bot.id, text: 'on B' }]);
    expect((await hub.chat.page(owner, `channel:${channel.id}`, 20)).activity).toMatchObject([{ agentId: bot.id, thread: b.id }]);
  });

  it("a thread marked done clears that thread's activity, and an old channel-keyed doc for it", async () => {
    const db = testDb();
    const hub = createHub({ db, config: testConfig() });
    const { owner, channel, members } = await crew(hub.registry, 'act-legacy', ['old', 'new']);
    const [old, neu] = members as [typeof members[0], typeof members[0]];
    const post = (await hub.send(owner, { channel: channel.id }, say('q'))).message;
    const other = (await hub.send(owner, { channel: channel.id }, say('q2'))).message;
    const t = threadKey(channel.id, post.id);
    // Written before per-thread keys: the thread's state under the channel's doc id.
    const now = Date.now();
    await new ChatStore(db).setActivity(`${old!.id}|channel:${channel.id}`, { agentId: old!.id, conversationId: t, channelId: channel.id, state: 'working', atMs: now, untilMs: now + 60_000 });
    await hub.setStatus(neu!, threadKey(channel.id, other.id), 'elsewhere');
    expect((await hub.chat.page(owner, t, 20)).activity.map((x) => x.agentId)).toEqual([old!.id]);
    await hub.chat.activity!.clearThread(channel.id, post.id);
    expect((await hub.chat.page(owner, t, 20)).activity).toEqual([]);
    expect((await hub.chat.page(owner, threadKey(channel.id, other.id), 20)).activity.map((x) => x.agentId)).toEqual([neu!.id]);
  });

  it('a thread state replaces the channel one, and stopping wakes the feed', async () => {
    const hub = createHub({ db: testDb(), config: testConfig() });
    const { owner, channel, members } = await crew(hub.registry, 'act-one', ['solo']);
    const bot = members[0]!;
    const post = (await hub.send(owner, { channel: channel.id }, say(`@${bot.name} hi`))).message;
    await hub.chat.take(bot);
    await hub.setStatus(bot, threadKey(channel.id, post.id), 'on it');
    expect((await hub.chat.page(owner, `channel:${channel.id}`, 20)).activity).toMatchObject([{ agentId: bot.id, state: 'working', thread: post.id }]);
    const before = await hub.chat.events(owner, undefined, 0, true);
    await new Promise((r) => setTimeout(r, 5));
    await hub.setStatus(bot, threadKey(channel.id, post.id), undefined, true);
    expect((await hub.chat.events(owner, before.cursor, 0, true)).activity).toBe(1);
    expect((await hub.chat.page(owner, `channel:${channel.id}`, 20)).activity).toEqual([]);
  });

  it("the feed reads only the viewer's channels and DMs", async () => {
    const store = new ChatStore(testDb());
    const t = Date.now();
    const put = (id: string, conversationId: string, more: object) => store.setActivity(id, { agentId: 'bot', conversationId, state: 'working', atMs: t + 1, untilMs: t + 60_000, ...more });
    await put('1', 'channel:mine', { channelId: 'mine' });
    await put('2', 'channel:theirs', { channelId: 'theirs' });
    await put('3', 'dm:bot_me', { participants: ['bot', 'me'] });
    await put('4', 'dm:bot_you', { participants: ['bot', 'you'] });
    expect((await store.listActivitySince('me', ['mine'], t, 10)).map((a) => a.conversationId).sort()).toEqual(['channel:mine', 'dm:bot_me']);
    expect(await new Activity(store).since({ id: 'me', channels: ['mine'] }, t)).toEqual({ count: 2, latestMs: t + 1, conversations: expect.arrayContaining(['channel:mine', 'dm:bot_me']) });
    expect((await new Activity(store).since({ id: 'me' }, t)).conversations).toEqual(['dm:bot_me']);
  });
});

describe('live agent activity, runs and races (#861)', () => {
  const run = (runId: string, ms = 10 * 60_000) => ({ runId, runUntilMs: Date.now() + ms });
  // Raw read: the store's lists return live docs only, and a cleared doc is kept, expired.
  const doc = async (store: ChatStore, agentId: string, conv: string) => (await (store as unknown as { db: Database }).db.collection('activity').doc(`${agentId}|${conv}`).get()).data() as ActivityDoc | undefined;

  it('keeps sinceMs across updates and starts it again after a clear; a renew after a clear does nothing', async () => {
    const store = new ChatStore(testDb());
    const act = new Activity(store);
    await act.set('a1', 'channel:c1', 'waking', { source: 'wake', run: run('r1') });
    const first = (await doc(store, 'a1', 'channel:c1'))!;
    expect(first).toMatchObject({ source: 'wake', runId: 'r1', sinceMs: first.atMs, askedAtMs: first.atMs });
    await new Promise((r) => setTimeout(r, 5));
    await act.set('a1', 'channel:c1', 'working', { source: 'status', text: 'on it' });
    const second = (await doc(store, 'a1', 'channel:c1'))!;
    // A status keeps the run it's in: only handovers move the run fields.
    expect(second).toMatchObject({ state: 'working', source: 'status', sinceMs: first.sinceMs, runId: 'r1', askedAtMs: first.askedAtMs, runUntilMs: first.runUntilMs });

    await act.clear('a1', 'channel:c1');
    expect(await doc(store, 'a1', 'channel:c1')).toMatchObject({ untilMs: 0, runUntilMs: 0 });
    await act.renew('a1', 'channel:c1');
    expect(await doc(store, 'a1', 'channel:c1')).toMatchObject({ untilMs: 0 });

    await new Promise((r) => setTimeout(r, 5));
    await act.set('a1', 'channel:c1', 'reading', { source: 'inbox', run: run('r2') });
    expect((await doc(store, 'a1', 'channel:c1'))!.sinceMs).toBeGreaterThan(first.sinceMs!);
  });

  it('drops a signal older than the last write, and a tool signal with nothing live', async () => {
    const store = new ChatStore(testDb());
    const act = new Activity(store);
    const ahead = Date.now() + 60_000;
    await store.setActivity('a2|channel:c2', { agentId: 'a2', conversationId: 'channel:c2', channelId: 'c2', state: 'working', atMs: ahead, untilMs: ahead + 60_000 });
    await act.set('a2', 'channel:c2', 'reading', { source: 'inbox', run: run('late') });
    await act.clear('a2', 'channel:c2');
    expect(await doc(store, 'a2', 'channel:c2')).toMatchObject({ state: 'working', atMs: ahead, untilMs: ahead + 60_000 });

    await act.set('a2', 'channel:c3', 'working', { source: 'tool', text: 'Running gh' });
    expect(await doc(store, 'a2', 'channel:c3')).toBeUndefined();
    await act.set('a2', 'channel:c3', 'working', { source: 'status' });
    await act.clear('a2', 'channel:c3');
    await act.set('a2', 'channel:c3', 'working', { source: 'tool', text: 'Running gh' });
    expect(await doc(store, 'a2', 'channel:c3')).toMatchObject({ source: 'status', untilMs: 0 });
  });

  it('a late end of run A leaves handover B live', async () => {
    const store = new ChatStore(testDb());
    const act = new Activity(store);
    await act.set('a3', 'dm:a3_p', 'working', { source: 'push', run: run('A') });
    await act.set('a3', 'dm:a3_p', 'working', { source: 'push', run: run('B') });
    await act.clear('a3', 'dm:a3_p', 'A');
    expect((await act.ofAgent('a3', { runLive: true })).map((a) => a.runId)).toEqual(['B']);
    await act.clear('a3', 'dm:a3_p', 'B');
    expect(await act.ofAgent('a3')).toEqual([]);
  });

  it('signals racing on a new doc leave one doc and throw nothing; a clear racing a create leaves it whole', async () => {
    const store = new ChatStore(testDb());
    const act = new Activity(store);
    await Promise.all([1, 2, 3, 4].map((i) => act.set('a4', 'channel:c4', 'waking', { source: 'wake', run: run(`w${i}`) })));
    expect((await store.listActivityByAgent('a4')).filter((a) => a.conversationId === 'channel:c4')).toHaveLength(1);

    await Promise.all([act.set('a4', 'channel:c5', 'reading', { source: 'inbox', run: run('x') }), act.clear('a4', 'channel:c5')]);
    const d = await doc(store, 'a4', 'channel:c5');
    expect(d).toBeDefined();
    expect(d).toMatchObject({ agentId: 'a4', state: 'reading', runId: 'x' });
  });

  it('runLive needs a run still inside its deadline; freshOnly needs a recent write', async () => {
    const store = new ChatStore(testDb());
    const act = new Activity(store);
    await act.set('a5', 'channel:c6', 'working', { source: 'status', text: 'just me' });
    await act.set('a5', 'channel:c7', 'working', { source: 'push', run: run('ok') });
    await act.set('a5', 'channel:c8', 'working', { source: 'push', run: run('over', -1) });
    expect((await act.ofAgent('a5')).map((a) => a.conversationId).sort()).toEqual(['channel:c6', 'channel:c7', 'channel:c8']);
    expect((await act.ofAgent('a5', { runLive: true })).map((a) => a.conversationId)).toEqual(['channel:c7']);

    const old = Date.now() - 6 * 60_000;
    await store.setActivity('a5|channel:c9', { agentId: 'a5', conversationId: 'channel:c9', channelId: 'c9', state: 'working', atMs: old, untilMs: Date.now() + 60_000 });
    expect((await act.ofAgent('a5', { freshOnly: true })).map((a) => a.conversationId)).not.toContain('channel:c9');
    expect((await act.ofAgent('a5')).map((a) => a.conversationId)).toContain('channel:c9');
  });
});
