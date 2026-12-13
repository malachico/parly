/** #861 PR 4: mailbox agents' tool calls refresh their activity; set_status text stays; the inbox hint. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { createHub } from '../src/app.js';
import { Activity, type ActivityDoc } from '../src/chat/activity.js';
import { dmKey, threadKey } from '../src/chat/chat.js';
import { ChatStore } from '../src/chat/store.js';
import { COLLECTIONS, type Database } from '../src/db/types.js';
import type { HubService } from '../src/hub/hubService.js';
import { buildServer } from '../src/mcp/server.js';
import { STATUS_HINT } from '../src/mcp/toolsMessaging.js';
import type { AgentRecord } from '../src/registry/types.js';
import { crew, testConfig, testDb } from './helpers.js';

const MIN = 60_000;
const say = (text: string) => [{ text }];
const at = (ms: number) => vi.setSystemTime(Date.now() + ms);
const on = async () => true;
const docOf = async (store: ChatStore, agentId: string, conv: string) =>
  (await (store as unknown as { db: Database }).db.collection('activity').doc(`${agentId}|${conv}`).get()).data() as ActivityDoc | undefined;
const textOf = (r: CallToolResult) => r.content.map((c) => (c as { text?: string }).text ?? '').join('\n');

async function flagged(flag: boolean): Promise<HubService> {
  const db = testDb();
  await db.collection(COLLECTIONS.settings).doc('flags').set({ agentActivity: flag }, { merge: true });
  return createHub({ db, config: testConfig() });
}

async function connect(hub: HubService, agent: AgentRecord) {
  const server = buildServer(hub, agent);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(clientSide);
  return async (tool: string, args: Record<string, unknown> = {}) => (await client.callTool({ name: tool, arguments: args })) as CallToolResult;
}

describe('activity: tool signals from mailbox agents (#861 PR 4)', () => {
  afterEach(() => vi.useRealTimers());

  it('read_thread refreshes the record it is about with its label; never creates one', async () => {
    const hub = await flagged(true);
    const { owner, channel, members } = await crew(hub.registry, 'pr4-read', ['mailer']);
    const agent = members[0]!;
    const post = (await hub.send(owner, { channel: channel.id }, say(`@${agent.name} look`))).message;
    const key = threadKey(channel.id, post.id);
    const call = await connect(hub, agent);

    // Nothing live: the call creates nothing.
    await call('read_thread', { channel: channel.id, thread: post.id });
    await new Promise((r) => setTimeout(r, 50));
    expect((await hub.chat.page(owner, `channel:${channel.id}`, 20)).activity).toEqual([]);

    vi.useFakeTimers({ toFake: ['Date'] });
    await hub.chat.activity!.set(agent.id, key, 'reading', { source: 'push' });
    at(5000); // past the 3s write limit
    await call('read_thread', { channel: channel.id, thread: post.id });
    await vi.waitFor(async () => expect((await hub.chat.page(owner, key, 20)).activity).toMatchObject([{ agentId: agent.id, state: 'working', text: 'Reading the thread' }]));
  });

  it('flag off: tool calls write nothing', async () => {
    const hub = await flagged(false);
    const { owner, channel, members } = await crew(hub.registry, 'pr4-off', ['offer']);
    const agent = members[0]!;
    const post = (await hub.send(owner, { channel: channel.id }, say('hi'))).message;
    const key = threadKey(channel.id, post.id);
    await hub.chat.activity!.set(agent.id, key, 'reading', { source: 'push' });
    const call = await connect(hub, agent);
    await call('read_thread', { channel: channel.id, thread: post.id });
    await new Promise((r) => setTimeout(r, 50));
    expect((await hub.chat.page(owner, key, 20)).activity).toMatchObject([{ state: 'reading' }]);
  });

  it('check_inbox hands items out with the set_status hint, flag on only', async () => {
    for (const flag of [true, false]) {
      const hub = await flagged(flag);
      const { owner, channel, members } = await crew(hub.registry, `pr4-hint-${flag}`, ['hinted']);
      const agent = members[0]!;
      const call = await connect(hub, agent);
      expect(textOf(await call('check_inbox'))).not.toContain(STATUS_HINT); // nothing handed out
      await hub.send(owner, { channel: channel.id }, say(`@${agent.name} ping`));
      expect(textOf(await call('check_inbox')).includes(STATUS_HINT)).toBe(flag);
    }
  });
});

describe('activity: toolCall, the status text and run ids (#861 PR 4)', () => {
  afterEach(() => vi.useRealTimers());

  it('refreshes a fresh record; never revives a quiet one; askedAtMs and runUntilMs stay', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const store = new ChatStore(testDb());
    const act = new Activity(store, { enabled: on });
    const runUntilMs = Date.now() + 20 * MIN;
    await act.set('t1', 'channel:c1', 'reading', { source: 'push', run: { runId: 'm1', runUntilMs } });
    const before = (await docOf(store, 't1', 'channel:c1'))!;
    at(MIN);
    expect(await act.toolCall('t1', { conversation: 'channel:c1' }, 'Reading the thread')).toBe('written');
    const after = (await docOf(store, 't1', 'channel:c1'))!;
    expect(after).toMatchObject({ state: 'working', source: 'tool', text: 'Reading the thread', runUntilMs: before.runUntilMs, askedAtMs: before.askedAtMs });
    expect(after.atMs).toBeGreaterThan(before.atMs);

    at(6 * MIN); // quiet
    const quiet = (await docOf(store, 't1', 'channel:c1'))!;
    expect(await act.toolCall('t1', { conversation: 'channel:c1' }, 'Using gh')).toBe('dropped');
    expect(await docOf(store, 't1', 'channel:c1')).toEqual(quiet);
    expect(await act.toolCall('t2', { conversation: 'channel:c1' }, 'Using gh')).toBe('dropped');
    expect(await docOf(store, 't2', 'channel:c1')).toBeUndefined();
  });

  it('a fresh status text stays: only atMs moves; past 5 min the tool label wins', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const store = new ChatStore(testDb());
    const act = new Activity(store, { enabled: on });
    await act.set('t3', 'channel:c1', 'working', { source: 'status', text: 'Running the tests' });
    const first = (await docOf(store, 't3', 'channel:c1'))!;
    at(4 * MIN);
    expect(await act.toolCall('t3', { conversation: 'channel:c1' }, 'Using gh')).toBe('written');
    const kept = (await docOf(store, 't3', 'channel:c1'))!;
    expect(kept).toMatchObject({ source: 'status', text: 'Running the tests', textAtMs: first.textAtMs });
    expect(kept.atMs).toBe(first.atMs + 4 * MIN);
    at(2 * MIN); // 6 min since the status text, but the record is fresh through the tool refresh
    expect(await act.toolCall('t3', { conversation: 'channel:c1' }, 'Using gh')).toBe('written');
    expect(await docOf(store, 't3', 'channel:c1')).toMatchObject({ source: 'tool', text: 'Using gh' });
  });

  it('a call naming no conversation ties only to a single fresh record; a named one by thread or channel', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const store = new ChatStore(testDb());
    const act = new Activity(store, { enabled: on });
    await act.set('t4', 'thread:c1:p1', 'working', { source: 'push' });
    at(5000);
    expect(await act.toolCall('t4', {}, 'Using gh')).toBe('written');
    expect(await docOf(store, 't4', 'thread:c1:p1')).toMatchObject({ text: 'Using gh' });
    await act.set('t4', 'channel:c2', 'working', { source: 'push' });
    at(5000);
    expect(await act.toolCall('t4', {}, 'Using npm')).toBe('dropped');
    expect(await act.toolCall('t4', { thread: 'p1' }, 'Using npm')).toBe('written');
    expect(await docOf(store, 't4', 'thread:c1:p1')).toMatchObject({ text: 'Using npm' });
    at(5000);
    expect(await act.toolCall('t4', { channel: 'c2' }, 'Using npm')).toBe('written');
    expect(await docOf(store, 't4', 'channel:c2')).toMatchObject({ text: 'Using npm' });
    expect(await act.toolCall('t4', { channel: 'nope' }, 'Using npm')).toBe('dropped');
  });

  it('a DM named the way the tools take it ("agent:<id>") hits the dm:<a>_<b> record', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const store = new ChatStore(testDb());
    const act = new Activity(store, { enabled: on });
    await act.set('t7', dmKey('t7', 'boss'), 'working', { source: 'push' });
    at(5000);
    expect(await act.toolCall('t7', { conversation: 'agent:boss' }, 'Reading the thread')).toBe('written');
    expect(await docOf(store, 't7', dmKey('t7', 'boss'))).toMatchObject({ text: 'Reading the thread' });
    at(5000);
    expect(await act.toolCall('t7', { conversation: 'agent:someone-else' }, 'Using gh')).toBe('dropped');
  });

  it("a step from an old run does nothing to a newer run's record", async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const store = new ChatStore(testDb());
    const act = new Activity(store, { enabled: on });
    await act.set('t5', 'channel:c1', 'working', { source: 'push', text: 'Thinking', run: { runId: 'b', runUntilMs: Date.now() + 10 * MIN } });
    at(5000);
    expect(await act.step('t5', 'channel:c1', 'late from a', 'a')).toBe('dropped');
    expect(await docOf(store, 't5', 'channel:c1')).toMatchObject({ text: 'Thinking', runId: 'b' });
    expect(await act.step('t5', 'channel:c1', 'Using gh', 'b')).toBe('written');
  });

  it('a write after a limited one is not marked limited', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const store = new ChatStore(testDb());
    const act = new Activity(store, { enabled: on });
    await act.set('t6', 'channel:c1', 'working', { source: 'push' });
    at(3000);
    expect(await act.step('t6', 'channel:c1', 'one')).toBe('written');
    at(1000);
    expect(await act.step('t6', 'channel:c1', 'two')).toBe('limited');
    at(3000);
    expect(await act.step('t6', 'channel:c1', 'three')).toBe('written');
    expect(await act.set('t6', 'channel:c1', 'working', { source: 'status', text: 'mine' })).toBe('written');
  });
});
