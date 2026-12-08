import { describe, expect, it } from 'vitest';
import { Registry } from '../src/registry/registry.js';
import { crew, testDb } from './helpers.js';

// The batched (one query for many ids) lookups behind /me/skills and /agents/:id/skills.
describe('SkillStore batched membership lookups', () => {
  it('returns channels and members across several workspaces/channels, deduped ids, empty in → empty out', async () => {
    const registry = new Registry(testDb());
    const a = await crew(registry, 'batch-a', ['batch-a-bot']);
    const b = await crew(registry, 'batch-b', ['batch-b-bot']);
    const store = registry.skillStore;
    const [aBot] = a.members;
    const [bBot] = b.members;
    if (!aBot || !bBot) throw new Error('crew created no members');

    const channels = await store.listChannelsOfWorkspaces([a.workspace.id, b.workspace.id, a.workspace.id]);
    expect(channels.map((c) => c.id).sort()).toEqual([a.channel.id, b.channel.id].sort());

    const wsMembers = (await store.listMembersOfWorkspaces([a.workspace.id, b.workspace.id])).map((m) => m.id);
    expect(wsMembers).toEqual(expect.arrayContaining([aBot.id, bBot.id]));

    const chMembers = (await store.listMembersOfChannels([b.channel.id])).map((m) => m.id);
    expect(chMembers).toContain(bBot.id);
    expect(chMembers).not.toContain(aBot.id);

    expect(await store.listChannelsOfWorkspaces([])).toEqual([]);
    expect(await store.listMembersOfWorkspaces([])).toEqual([]);
  });
});
