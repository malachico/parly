import { expect, it } from 'vitest';
import { agentChannelView, channelView } from '../src/lib/present.js';
import type { AgentRecord, ChannelRecord } from '../src/registry/types.js';

it('gives agents a count of done threads instead of every post id', () => {
  const channel = { id: 'c', workspaceId: 'w', name: 'n', ownerId: 'o', createdAt: '', doneThreads: ['p1', 'p2', 'p3'] } as unknown as ChannelRecord;
  const viewer = { id: 'a', kind: 'bot' } as unknown as AgentRecord;
  expect(channelView(channel, viewer).doneThreads).toEqual(['p1', 'p2', 'p3']);
  const view = agentChannelView(channel, viewer);
  expect(view).not.toHaveProperty('doneThreads');
  expect(view.doneThreadCount).toBe(3);
  expect(agentChannelView({ ...channel, doneThreads: [] }, viewer)).not.toHaveProperty('doneThreadCount');
});
