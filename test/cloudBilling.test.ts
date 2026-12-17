import { describe, expect, it, vi } from 'vitest';
import { payerName } from '../src/billing/payer.js';
import { CloudAgents } from '../src/hub/cloudAgent.js';
import type { LlmMeter } from '../src/llm/llm.js';
import type { AgentRecord } from '../src/registry/types.js';
import type { WireMessage } from '../src/lib/wire.js';

const agent = { id: 'judge', ownerId: 'owner', name: 'Judge', cloud: true } as AgentRecord;
const message = (publicShowcase = true): WireMessage => ({ messageId: 'wire', role: 'ROLE_USER', parts: [{ text: 'Help' }], metadata: { a2aHub: { fromId: 'relaying-bot', conversationId: 'thread:channel:root', messageId: 'reply', publicShowcase } } });
function setup(maxRounds = 15) {
  let exhausted = false;
  const meter = {
    used: vi.fn(async (_payer: string, _period?: string) => exhausted ? 1 : 0),
    payerOf: async (a: AgentRecord) => a.payerId ?? a.ownerId ?? a.id,
    add: vi.fn(async (_payer: string, _cost: number, _agent: unknown, _period?: string, _opts?: unknown) => {}),
    stopText: async (_payer: string, _person: string | undefined, credits: string) => credits,
    creditsOutCard: async (payer: string, who: string) => ({ cta: 'credits_out', who, reason: 'credits', action: 'topup', actors: [payer] }),
  };
  const fetchImpl = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Answer' }] } }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20 } })));
  const cloud = new CloudAgents({ model: 'test', project: 'test', location: 'global', prices: { input: 1, output: 1 }, meter: meter as unknown as LlmMeter, fetchImpl: fetchImpl as typeof fetch, accessToken: async () => 'test', showcaseJudgeAgentIds: [agent.id], maxRounds, taskMaxRounds: maxRounds });
  cloud.parly = { history: async () => [], read: async () => [], mcpTools: async () => [], callMcp: async () => ({}) };
  return { cloud, meter, fetchImpl, exhaust: () => { exhausted = true; } };
}

describe('cloud turn billing boundary', () => {
  it("bills the agent's payer, never the relaying bot", async () => {
    const { cloud, meter } = setup();
    await cloud.answer(agent, message());
    expect(meter.add).toHaveBeenCalledWith('owner', expect.any(Number), expect.any(Object), undefined, { personId: 'owner' });
    expect(meter.used.mock.calls.every((args) => args[0] !== 'relaying-bot')).toBe(true);
  });

  it('stops before another tool round when the first round exhausts credits', async () => {
    const { cloud, meter, fetchImpl, exhaust } = setup();
    meter.add.mockImplementation(async () => exhaust());
    fetchImpl.mockImplementation(async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ functionCall: { name: 'parly_read_channel', args: { channel: 'test' } } }] } }], usageMetadata: { promptTokenCount: 100 } })));
    await cloud.answer(agent, message());
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('does not synthesize after the final model call exhausts credits', async () => {
    const two = setup(2);
    two.fetchImpl.mockImplementation(async () => new Response(JSON.stringify({ candidates: [{ content: { parts: two.fetchImpl.mock.calls.length === 1 ? [{ functionCall: { name: 'parly_read_channel', args: { channel: 'test' } } }] : [] } }], usageMetadata: { promptTokenCount: 100 } })));
    two.meter.add.mockImplementation(async () => { if (two.meter.add.mock.calls.length === 2) two.exhaust(); });
    await two.cloud.answer(agent, message());
    expect(two.fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('reads the meter once per round (collapses redundant checks)', async () => {
    const { cloud, meter } = setup(2);
    await cloud.answer(agent, message());
    expect(meter.used).toHaveBeenCalledTimes(1);
  });

  it('names the payer when their credits run out', async () => {
    const { cloud, exhaust } = setup();
    exhaust();
    cloud.parly!.name = async (id) => (id === 'owner' ? 'Dana' : undefined);
    expect(JSON.stringify(await cloud.answer(agent, message(false)))).toContain("Dana's Parly credits");
  });

  it('bills the pool but rewards the referral to the person, and names the pool when it runs out', async () => {
    const { cloud, meter, exhaust } = setup();
    meter.payerOf = async () => 'ws';
    await cloud.answer(agent, message(false));
    expect(meter.add).toHaveBeenCalledWith('ws', expect.any(Number), expect.any(Object), undefined, { personId: 'owner' });
    exhaust();
    cloud.parly!.name = (id) => payerName(id, { agent: async () => undefined, workspace: async (w) => (w === 'ws' ? { name: 'Acme' } : undefined) });
    expect(JSON.stringify(await cloud.answer(agent, message(false)))).toContain("Acme's Parly credits");
  });
});

describe('cloud model call input log', () => {
  it('logs the size of each input section with Vertex prompt and cached token counts', async () => {
    const { cloud, fetchImpl } = setup();
    fetchImpl.mockImplementation(async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Answer' }] } }], usageMetadata: { promptTokenCount: 100, cachedContentTokenCount: 40, candidatesTokenCount: 20 } })));
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await cloud.answer(agent, message());
      const line = log.mock.calls.map(([l]) => String(l)).find((l) => l.includes('cloud_agent_input'));
      const sent = JSON.parse(String(fetchImpl.mock.calls[0]![1]!.body));
      expect(JSON.parse(line!)).toEqual({
        event: 'cloud_agent_input',
        agentId: 'judge',
        call: 'loop',
        chars: { system: sent.systemInstruction.parts[0].text.length, tools: JSON.stringify(sent.tools[0].functionDeclarations).length, history: JSON.stringify(sent.contents).length, toolResults: 0 },
        estTokens: expect.any(Object),
        promptTokenCount: 100,
        cachedContentTokenCount: 40,
      });
    } finally {
      log.mockRestore();
    }
  });
});
