import { expect, it } from 'vitest';
import { mySpend } from '../src/rest/account.js';

it("lists only the caller's agents, most spend first, in credits", () => {
  const rows = [
    { agentId: 'me', micros: 10_000 },
    { agentId: 'bot1', micros: 50_000 },
    { agentId: 'otherBot', micros: 90_000 }, // a teammate's agent on the same company pool
    { agentId: 'idle', micros: 0 },
  ];
  const agents = [
    { id: 'me', name: 'Me' },
    { id: 'bot1', name: 'Writer', ownerId: 'me' },
    { id: 'otherBot', name: 'Theirs', ownerId: 'someone' },
    { id: 'idle', name: 'Idle', ownerId: 'me' },
  ];
  expect(mySpend('me', rows, agents)).toEqual([
    { agentId: 'bot1', name: 'Writer', credits: 5 },
    { agentId: 'me', name: 'Me', credits: 1 },
  ]);
});

it('sums several rows for the same agent', () => {
  const rows = [
    { agentId: 'bot1', micros: 30_000 },
    { agentId: 'bot1', micros: 20_000 },
  ];
  expect(mySpend('me', rows, [{ id: 'bot1', name: 'Writer', ownerId: 'me' }])).toEqual([{ agentId: 'bot1', name: 'Writer', credits: 5 }]);
});
