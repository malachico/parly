import { expect, it } from 'vitest';
import { agentName } from '../src/mcp/toolsAgents.js';

it('names team agents "<team> <role>", numbered and capped at 64 characters', () => {
  expect(agentName(' Growth ', 'Writer')).toBe('Growth Writer');
  expect(agentName('Growth', 'Writer', 2)).toBe('Growth Writer 2');
  const long = agentName('x'.repeat(70), 'Writer', 3);
  expect(long).toHaveLength(64);
  expect(long.endsWith(' 3')).toBe(true);
});
