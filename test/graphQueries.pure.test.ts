import { describe, expect, it, vi } from 'vitest';
import { findDecisions } from '../src/graph/queries.js';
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
