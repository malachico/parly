import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createHub } from '../src/app.js';
import { Activity, activityWritesTotal, type ActivityDoc } from '../src/chat/activity.js';
import { threadKey } from '../src/chat/chat.js';
import { ChatStore } from '../src/chat/store.js';
import { COLLECTIONS, type Database } from '../src/db/types.js';
import { RunSteps, toolLabel } from '../src/hub/cloudAgent.js';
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

describe('live agent activity, the quiet window and idle waits (#861 PR 2)', () => {
  const MIN = 60_000;
  const run = (runId: string, ms = 10 * MIN) => ({ runId, runUntilMs: Date.now() + ms });
  const doc = async (store: ChatStore, agentId: string, conv: string) => (await (store as unknown as { db: Database }).db.collection('activity').doc(`${agentId}|${conv}`).get()).data() as ActivityDoc | undefined;
  const at = (ms: number) => vi.setSystemTime(Date.now() + ms);
  const on = async () => true;
  afterEach(() => vi.useRealTimers());

  it('flag on: working is fresh to 5 min, quiet to 30, then gone', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const act = new Activity(new ChatStore(testDb()), { enabled: on });
    await act.set('q1', 'channel:c1', 'working', { source: 'status', text: 'deploying' });
    at(4 * MIN);
    expect(await act.ofAgent('q1', { freshOnly: true })).toHaveLength(1);
    at(2 * MIN); // 6 min
    expect(await act.ofAgent('q1', { freshOnly: true })).toEqual([]);
    expect(await act.ofAgent('q1')).toMatchObject([{ text: 'deploying' }]);
    at(25 * MIN); // 31 min
    expect(await act.ofAgent('q1')).toEqual([]);
  });

  it('flag off: working still lasts 5 min, and waits clear nothing', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const act = new Activity(new ChatStore(testDb()), { enabled: async () => false });
    await act.set('q2', 'channel:c1', 'working', { source: 'status' });
    await act.idle('q2', undefined, Date.now());
    expect(await act.ofAgent('q2')).toHaveLength(1);
    at(5 * MIN + 1);
    expect(await act.ofAgent('q2')).toEqual([]);
  });

  it('flag off: a renewed doc past 5 min still takes tool signals, as before', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const store = new ChatStore(testDb());
    const act = new Activity(store, { enabled: async () => false });
    await act.set('q7', 'channel:c1', 'working', { source: 'push' });
    at(4 * MIN);
    await act.renew('q7', 'channel:c1');
    at(2 * MIN); // 6 min since its atMs, still live through the renew
    await act.set('q7', 'channel:c1', 'working', { source: 'tool', text: 'Running gh' });
    expect(await doc(store, 'q7', 'channel:c1')).toMatchObject({ source: 'tool', text: 'Running gh' });
  });

  it('a tool signal refreshes only a fresh doc: it never revives a quiet one', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const store = new ChatStore(testDb());
    const act = new Activity(store, { enabled: on });
    await act.set('q3', 'channel:c1', 'working', { source: 'push', text: 'Thinking' });
    at(2 * MIN);
    await act.set('q3', 'channel:c1', 'working', { source: 'tool', text: 'Running gh' });
    expect(await doc(store, 'q3', 'channel:c1')).toMatchObject({ source: 'tool', text: 'Running gh' });
    at(6 * MIN);
    const quiet = (await doc(store, 'q3', 'channel:c1'))!;
    await act.set('q3', 'channel:c1', 'working', { source: 'tool', text: 'Running npm' });
    expect(await doc(store, 'q3', 'channel:c1')).toEqual(quiet);
  });

  it('an idle wait clears every live doc of the agent; a scoped one only its conversation; a later signal stays', async () => {
    const store = new ChatStore(testDb());
    const act = new Activity(store, { enabled: on });
    await act.set('q4', 'channel:c1', 'working', { source: 'status' });
    await act.set('q4', 'channel:c2', 'reading', { source: 'inbox', run: run('r') });
    await act.idle('q4', 'channel:c1', Date.now());
    expect((await act.ofAgent('q4')).map((a) => a.conversationId)).toEqual(['channel:c2']);
    await act.idle('q4', undefined, Date.now());
    expect(await act.ofAgent('q4')).toEqual([]);
    expect(await act.ofAgent('q4', { runLive: true })).toEqual([]);

    const looked = Date.now() - 1;
    await act.set('q4', 'channel:c3', 'working', { source: 'status' });
    await act.idle('q4', undefined, looked);
    expect((await act.ofAgent('q4')).map((a) => a.conversationId)).toEqual(['channel:c3']);
  });

  it('an inbox run is gate-live at 3 min after reading ends, and a status then keeps sinceMs', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const store = new ChatStore(testDb());
    const act = new Activity(store, { enabled: on });
    await act.set('q5', 'channel:c1', 'reading', { source: 'inbox', run: run('r', 5 * MIN) });
    const since = (await doc(store, 'q5', 'channel:c1'))!.sinceMs;
    at(3 * MIN);
    expect(await act.ofAgent('q5')).toEqual([]);
    expect((await act.ofAgent('q5', { runLive: true })).map((a) => a.runId)).toEqual(['r']);
    await act.set('q5', 'channel:c1', 'working', { source: 'status', text: 'on it' });
    expect((await doc(store, 'q5', 'channel:c1'))!.sinceMs).toBe(since);
  });

  it('a clear does not rewrite a doc whose run has run out', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const store = new ChatStore(testDb());
    const act = new Activity(store, { enabled: on });
    await act.set('q6', 'channel:c1', 'reading', { source: 'inbox', run: run('r', 3 * MIN) });
    at(4 * MIN);
    const faded = (await doc(store, 'q6', 'channel:c1'))!;
    await act.clear('q6', 'channel:c1');
    expect(await doc(store, 'q6', 'channel:c1')).toEqual(faded);
  });

  it('on the hub: an empty wait clears the agent, one that returns items keeps reading', async () => {
    const db = testDb();
    await db.collection(COLLECTIONS.settings).doc('flags').set({ agentActivity: true }, { merge: true });
    const hub = createHub({ db, config: testConfig() });
    const { owner, channel, members } = await crew(hub.registry, 'act-idle', ['waiter']);
    const coder = members[0]!;
    const key = `channel:${channel.id}`;
    await hub.send(owner, { channel: channel.id }, say(`@${coder.name} look at this`));
    expect(await hub.chat.waitAndTake(coder, 50)).toHaveLength(1);
    expect((await hub.chat.page(owner, key, 20)).activity).toMatchObject([{ agentId: coder.id, state: 'reading' }]);

    await hub.setStatus(coder, key, 'on it');
    expect(await hub.chat.waitAndTake(coder, 50)).toEqual([]);
    expect((await hub.chat.page(owner, key, 20)).activity).toEqual([]);

    // The REST feed a router long-polls beside its workers: a quiet poll leaves a worker's status alone.
    await hub.setStatus(coder, key, 'again');
    await hub.eventsView(coder, undefined, 50);
    expect((await hub.chat.page(owner, key, 20)).activity).toMatchObject([{ agentId: coder.id, state: 'working', text: 'again' }]);

    // The session's own wait_for_events (MCP) that comes back empty does clear it.
    await hub.eventsView(coder, undefined, 50, { sessionWait: true });
    expect((await hub.chat.page(owner, key, 20)).activity).toEqual([]);

    // A scoped session's wait clears only its own conversation.
    await hub.setStatus(coder, key, 'scoped');
    await hub.eventsView(coder, undefined, 50, { sessionWait: true, scope: 'channel:elsewhere' });
    expect((await hub.chat.page(owner, key, 20)).activity).toMatchObject([{ agentId: coder.id, state: 'working', text: 'scoped' }]);
    await hub.eventsView(coder, undefined, 50, { sessionWait: true, scope: key });
    expect((await hub.chat.page(owner, key, 20)).activity).toEqual([]);
  });
});

describe('live agent activity, the write limit and cloud steps (#861 PR 3)', () => {
  const doc = async (store: ChatStore, agentId: string, conv: string) => (await (store as unknown as { db: Database }).db.collection('activity').doc(`${agentId}|${conv}`).get()).data() as ActivityDoc | undefined;
  const at = (ms: number) => vi.setSystemTime(Date.now() + ms);
  const on = async () => true;
  const run = (runId: string) => ({ runId, runUntilMs: Date.now() + 10 * 60_000 });
  const tools = () => activityWritesTotal().tool ?? 0;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  afterEach(() => vi.useRealTimers());

  it('20 tool signals in 60s from two hubs on one store write at most 21 times: 3s for new text, 60s for the same', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const db = testDb();
    const one = new Activity(new ChatStore(db), { enabled: on });
    const two = new Activity(new ChatStore(db), { enabled: on });
    await one.set('w1', 'channel:c1', 'working', { source: 'push', text: 'Thinking', run: run('r1') });
    const before = tools();
    const results: string[] = [];
    // A new text every second, from either hub.
    for (let i = 1; i <= 20; i++) {
      at(1000);
      results.push(await (i % 2 ? one : two).step('w1', 'channel:c1', `step ${i}`));
    }
    expect(tools() - before).toBe(6); // at 3, 6, ... 18s
    expect(results.filter((r) => r === 'written')).toHaveLength(6);
    expect(results.filter((r) => r === 'limited')).toHaveLength(14);
    expect(tools() - before).toBeLessThanOrEqual(21);

    // The same text: once a minute.
    at(5000);
    expect(await one.step('w1', 'channel:c1', 'same')).toBe('written');
    for (let i = 0; i < 5; i++) {
      at(10_000);
      expect(await two.step('w1', 'channel:c1', 'same')).toBe('limited');
    }
    at(10_000);
    expect(await one.step('w1', 'channel:c1', 'same')).toBe('written');

    // Statuses and handovers aren't limited.
    expect(await one.set('w1', 'channel:c1', 'working', { source: 'status', text: 'mine' })).toBe('written');
    expect(await one.set('w1', 'channel:c1', 'working', { source: 'status', text: 'mine' })).toBe('written');
  });

  it('flag off: tool signals are not limited, and a cloud step writes nothing', async () => {
    const store = new ChatStore(testDb());
    const act = new Activity(store, { enabled: async () => false });
    await act.set('w2', 'channel:c1', 'working', { source: 'push', run: run('r1') });
    expect(await act.set('w2', 'channel:c1', 'working', { source: 'tool', text: 'a' })).toBe('written');
    expect(await act.set('w2', 'channel:c1', 'working', { source: 'tool', text: 'b' })).toBe('written');
    expect(await act.step('w2', 'channel:c1', 'Thinking')).toBe('dropped');
    expect(await doc(store, 'w2', 'channel:c1')).toMatchObject({ text: 'b' });
  });

  it('a cloud run with two tools shows Thinking, label, Thinking, label, then clears', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const store = new ChatStore(testDb());
    const act = new Activity(store, { enabled: on });
    const shown: (string | undefined)[] = [];
    const look = async () => {
      const d = (await doc(store, 'w3', 'thread:c1:t1'))!;
      shown.push(d.untilMs > Date.now() ? d.text : 'cleared');
    };
    const sends: Promise<unknown>[] = [];
    await act.set('w3', 'thread:c1:t1', 'working', { source: 'push', text: 'Thinking', run: run('r1') });
    const steps = new RunSteps((text) => {
      const p = act.step('w3', 'thread:c1:t1', text);
      sends.push(p);
      return p;
    });
    await look();
    for (const label of [toolLabel('read_thread', {}, []), 'Thinking', toolLabel('run_tool', { tool: 'GMAIL_SEND_EMAIL' }, ['gmail']), 'Thinking']) {
      at(4000);
      steps.step(label);
      await Promise.all(sends);
      await look();
    }
    steps.stop();
    await act.clear('w3', 'thread:c1:t1', 'r1');
    await look();
    expect(shown).toEqual(['Thinking', 'Reading the thread', 'Thinking', 'Using Gmail', 'Thinking', 'cleared']);
  });

  it('a step inside the 3s window is written once the window passes; a later one replaces it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const store = new ChatStore(testDb());
    const act = new Activity(store, { enabled: on });
    await act.set('w4', 'channel:c1', 'working', { source: 'push', text: 'Thinking', run: run('r1') });
    const steps = new RunSteps((text) => act.step('w4', 'channel:c1', text));
    at(2900);
    steps.step('Searching the web');
    steps.step('Reading a file'); // the newest is the one kept
    expect((await doc(store, 'w4', 'channel:c1'))!.text).toBe('Thinking');
    at(200);
    await sleep(250);
    expect((await doc(store, 'w4', 'channel:c1'))!.text).toBe('Reading a file');
    steps.stop();
  });

  it('no trailing write after the run clears, or after the run stops', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const store = new ChatStore(testDb());
    const act = new Activity(store, { enabled: on });
    await act.set('w5', 'channel:c1', 'working', { source: 'push', text: 'Thinking', run: run('r1') });
    const steps = new RunSteps((text) => act.step('w5', 'channel:c1', text));
    at(2900);
    steps.step('Searching the web');
    await act.clear('w5', 'channel:c1', 'r1');
    const before = tools();
    at(200);
    await sleep(250);
    expect(tools()).toBe(before);
    expect(await doc(store, 'w5', 'channel:c1')).toMatchObject({ text: 'Thinking', untilMs: 0 });

    await act.set('w5', 'channel:c2', 'working', { source: 'push', text: 'Thinking', run: run('r2') });
    const next = new RunSteps((text) => act.step('w5', 'channel:c2', text));
    at(2900);
    next.step('Searching the web');
    next.stop();
    at(200);
    await sleep(250);
    expect((await doc(store, 'w5', 'channel:c2'))!.text).toBe('Thinking');
  });

  it('labels follow the table', () => {
    expect(toolLabel('get_file', {}, [])).toBe('Reading a file');
    expect(toolLabel('run_tool', { tool: 'room_document' }, [])).toBe('Reading a file');
    expect(toolLabel('web_search', {}, [])).toBe('Searching the web');
    expect(toolLabel('find_decisions', {}, [])).toBe('Looking up past decisions');
    expect(toolLabel('upload_file', {}, [])).toBe('Uploading a file');
    expect(toolLabel('run_tool', { tool: 'SLACK_SEND_MESSAGE' }, ['gmail', 'slack'])).toBe('Using Slack');
    expect(toolLabel('github_open_pr', {}, [])).toBe('Using GitHub');
    expect(toolLabel('run_tool', { tool: 'NOTION_SEARCH' }, [])).toBe('Using notion search');
    expect(toolLabel('send_message', {}, [])).toBe('Using send message');
  });

  it('counts writes by source, ends as clear', async () => {
    const act = new Activity(new ChatStore(testDb()), { enabled: on });
    const start = activityWritesTotal();
    await act.set('w6', 'channel:c1', 'working', { source: 'status', text: 'x' });
    await act.clear('w6', 'channel:c1');
    await act.clear('w6', 'channel:c1'); // already clear: not a write
    const end = activityWritesTotal();
    expect((end.status ?? 0) - (start.status ?? 0)).toBe(1);
    expect((end.clear ?? 0) - (start.clear ?? 0)).toBe(1);
  });
});

describe('live agent activity, endpoint renewals and A2A status text (#861 PR 5)', () => {
  const MIN = 60_000;
  const doc = async (store: ChatStore, agentId: string, conv: string) => (await (store as unknown as { db: Database }).db.collection('activity').doc(`${agentId}|${conv}`).get()).data() as ActivityDoc | undefined;
  const at = (ms: number) => vi.setSystemTime(Date.now() + ms);
  const on = async () => true;
  const run = (runId: string) => ({ runId, runUntilMs: Date.now() + 10 * MIN });
  const renews = () => activityWritesTotal().renew ?? 0;
  afterEach(() => vi.useRealTimers());

  it('an idle renew writes at most once a minute, and moves only atMs (never askedAtMs or the run)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const store = new ChatStore(testDb());
    const act = new Activity(store, { enabled: on });
    await act.set('e1', 'channel:c1', 'working', { source: 'push', text: 'Thinking', run: run('m1') });
    const first = (await doc(store, 'e1', 'channel:c1'))!;
    const before = renews();
    at(20_000);
    expect(await act.renew('e1', 'channel:c1', { runId: 'm1' })).toBe('limited');
    at(41_000); // 61 s
    expect(await act.renew('e1', 'channel:c1', { runId: 'm1' })).toBe('written');
    const renewed = (await doc(store, 'e1', 'channel:c1'))!;
    expect(renewed.atMs).toBe(Date.now());
    expect(renewed).toMatchObject({ text: 'Thinking', source: 'push', runId: first.runId, runUntilMs: first.runUntilMs, sinceMs: first.sinceMs });
    expect(renewed.askedAtMs).toBe(first.askedAtMs);
    expect(renews()).toBe(before + 1);
    // A minute of polls every 5 s: still one write.
    for (let i = 0; i < 11; i++) {
      at(5_000);
      await act.renew('e1', 'channel:c1', { runId: 'm1' });
    }
    expect(renews()).toBe(before + 1);
  });

  it("a running task's status message becomes the text, as status, trimmed and capped like set_status", async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const store = new ChatStore(testDb());
    const act = new Activity(store, { enabled: on });
    await act.set('e2', 'channel:c1', 'working', { source: 'push', text: 'Thinking', run: run('m1') });
    at(1_000);
    expect(await act.renew('e2', 'channel:c1', { text: 'compiling', runId: 'm1' })).toBe('limited');
    at(2_500);
    expect(await act.renew('e2', 'channel:c1', { text: '  compiling  ', runId: 'm1' })).toBe('written');
    expect(await doc(store, 'e2', 'channel:c1')).toMatchObject({ text: 'compiling', source: 'status', textAtMs: Date.now(), atMs: Date.now() });
    // The same text again is an idle renew: limited for a minute.
    at(5_000);
    expect(await act.renew('e2', 'channel:c1', { text: 'compiling', runId: 'm1' })).toBe('limited');
    at(5_000);
    expect(await act.renew('e2', 'channel:c1', { text: 'x'.repeat(300), runId: 'm1' })).toBe('written');
    expect((await doc(store, 'e2', 'channel:c1'))!.text).toHaveLength(120);
  });

  it("another run's renew, or one after a clear, writes nothing", async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const store = new ChatStore(testDb());
    const act = new Activity(store, { enabled: on });
    await act.set('e3', 'channel:c1', 'working', { source: 'push', run: run('m2') });
    at(2 * MIN);
    const cur = (await doc(store, 'e3', 'channel:c1'))!;
    expect(await act.renew('e3', 'channel:c1', { text: 'stale', runId: 'm1' })).toBe('dropped');
    expect(await doc(store, 'e3', 'channel:c1')).toEqual(cur);
    await act.clear('e3', 'channel:c1', 'm2');
    expect(await act.ofAgent('e3')).toEqual([]);
    at(2 * MIN);
    expect(await act.renew('e3', 'channel:c1', { text: 'late', runId: 'm2' })).toBe('dropped');
    expect(await act.ofAgent('e3')).toEqual([]);
  });

  it('flag on: renewals keep a long task fresh past 5 min', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const act = new Activity(new ChatStore(testDb()), { enabled: on });
    await act.set('e4', 'channel:c1', 'working', { source: 'push', run: run('m1') });
    for (let i = 0; i < 4; i++) {
      at(2 * MIN);
      await act.renew('e4', 'channel:c1', { runId: 'm1' });
    }
    expect(await act.ofAgent('e4', { freshOnly: true })).toHaveLength(1); // 8 min in
  });
});
