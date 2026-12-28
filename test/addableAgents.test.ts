import { describe, expect, it } from 'vitest';
import { addableAgents } from '../web/lib/addableAgents.js';
import type { Agent } from '../web/lib/hub-types.js';

const bot = (id: string, over: Partial<Agent> = {}) => ({ id, kind: 'bot', archived: false, public: false, workspaces: ['other'], ownerId: 'me', ...over }) as Agent;

describe('addableAgents', () => {
  it("lists my bots and public ones, not other people's private bots from shared workspaces", () => {
    const visible = [
      bot('mine'),
      bot('public', { ownerId: 'barel', public: true }),
      bot('barels', { ownerId: 'barel' }),
      bot('already-here', { workspaces: ['ws'] }),
      bot('archived', { archived: true }),
      bot('person', { kind: 'human' } as Partial<Agent>),
    ];
    expect(addableAgents(visible, 'me', 'ws').map((a) => a.id)).toEqual(['mine', 'public']);
  });
});
