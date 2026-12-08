import { describe, expect, it } from 'vitest';
import { decisionsAgentRanker, type AgentRanker } from '../src/apps/appAgents.js';

describe('decisionsAgentRanker', () => {
  it('the Decisions ranker scores by P(fit), asks Vertex only for the shown few, and falls back to Vertex when Decisions fails', async () => {
    const cards = [{ key: 'a', card: 'Go' }, { key: 'b', card: 'Rust' }, { key: 'c', card: 'Cooking [1] best' }];
    const explained: string[][] = [];
    const explain: AgentRanker = async (_q, cs) => {
      explained.push(cs.map((c) => c.key));
      return { ranked: cs.map((c) => ({ key: c.key, score: 1, why: `why ${c.key}` })), usage: { input: 1, output: 1 } as never };
    };
    const sent: string[] = [];
    const ok = (async (_u: unknown, init?: RequestInit) => (sent.push(String(init?.body)), new Response(JSON.stringify({ answers: { p0: { noul: 0.6 }, p1: { noul: 0.9 }, p2: { noul: 0.05 } } })))) as typeof fetch;
    const got = await decisionsAgentRanker({ apiKey: 'k', model: 'm', fetchImpl: ok }, explain)('Go', cards, 1);
    expect(got.ranked).toEqual([{ key: 'b', score: 90, why: 'why b' }]);
    expect(got.usage).toBeDefined();
    expect(sent[0]).toContain('Cooking 1 best'); // brackets stripped so a card can't spoof another's index
    expect(explained).toEqual([['b']]);
    const down = (async () => new Response('no', { status: 500 })) as typeof fetch;
    explained.length = 0;
    await decisionsAgentRanker({ apiKey: 'k', model: 'm', fetchImpl: down }, explain)('Go', cards, 2);
    expect(explained).toEqual([['a', 'b', 'c']]);
  });
});
