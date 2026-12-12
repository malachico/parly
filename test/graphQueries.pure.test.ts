import { describe, expect, it, vi } from 'vitest';
import { findDecisions, quotesOf } from '../src/graph/queries.js';
import type { HubService } from '../src/hub/hubService.js';
import type { AgentRecord } from '../src/registry/types.js';

const caller = { id: 'r', workspaces: ['w'], channels: ['c1'] } as unknown as AgentRecord;
const decision = (id: string, conversationId: string) => ({ _id: id, workspaceId: 'w', conversationId, kind: 'decision', title: id });
const supersedes = (from: string, fromConversationId: string, to: string) => ({ workspaceId: 'w', kind: 'supersedes', from, to, fromConversationId, toConversationId: 'thread:c1:a' });

describe('decision search', () => {
  it('marks a replaced decision with its readable replacement, in one edge read', async () => {
    const edgesOf = vi.fn(async () => [supersedes('new', 'thread:c1:b', 'old'), supersedes('hidden', 'thread:c1:secret', 'other')]);
    const hub = {
      graph: { nodes: vi.fn(async () => [decision('old', 'thread:c1:a'), decision('other', 'thread:c1:a'), decision('new', 'thread:c1:b')]), edgesOf },
      graphSearch: vi.fn(async () => ({ hits: [{ nodeId: 'old', kind: 'decision', score: 3 }, { nodeId: 'other', kind: 'decision', score: 2 }, { nodeId: 'new', kind: 'decision', score: 1 }] })),
      chat: { readableConversations: async (_r: unknown, ids: string[]) => new Set(ids.filter((id) => id !== 'thread:c1:secret')) },
    } as unknown as HubService;
    const found = await findDecisions(hub, caller, 'mongo');
    expect(found.map((n) => [n.id, n.replacedBy])).toEqual([['old', 'new'], ['other', undefined], ['new', undefined]]);
    expect(edgesOf).toHaveBeenCalledTimes(1);
    // The mock ignores its filter, so check the read asks only for supersedes edges into these decisions.
    const ids = expect.arrayContaining(['old', 'other', 'new']);
    expect(edgesOf).toHaveBeenCalledWith(expect.anything(), ids, expect.any(Number), expect.objectContaining({ kind: 'supersedes', to: { $in: ids } }));
  });
});

describe('entry quotes', () => {
  it('keeps readable messages from the source conversation only', async () => {
    const msg = (id: string, conversationId: string) => ({ id, conversationId, from: 'ann', at: '2026-12-01T00:00:00.000Z', parts: [{ text: 'x'.repeat(400) }] });
    const store: Record<string, ReturnType<typeof msg>> = { m1: msg('m1', 'thread:c1:a'), m2: msg('m2', 'thread:c1:elsewhere') };
    const hub = { chat: { readable: async (_r: unknown, id: string) => { if (!store[id]) throw new Error('not_found'); return { message: store[id] }; } } } as unknown as HubService;
    const quotes = await quotesOf(hub, caller, { id: 'n', workspaceId: 'w', sources: [{ nodeId: 'n', conversationId: 'thread:c1:a', messageIds: ['m1', 'm2', 'gone'] }] });
    expect(quotes.map((q) => [q.messageId, q.author, q.text.length])).toEqual([['m1', 'ann', 300]]);
    store.a = msg('a', 'channel:c1');
    store.b = msg('b', 'channel:c1');
    const root = await quotesOf(hub, caller, { id: 'n', workspaceId: 'w', sources: [{ nodeId: 'n', conversationId: 'thread:c1:a', messageIds: ['a', 'b'] }] });
    expect(root.map((q) => q.messageId)).toEqual(['a']);
  });
});
