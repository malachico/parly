import { describe, expect, it, vi } from 'vitest';
import { CloudAgents } from '../src/hub/cloudAgent.js';
import type { LlmMeter } from '../src/llm/llm.js';
import type { AgentRecord } from '../src/registry/types.js';
import type { WireMessage } from '../src/lib/wire.js';

const agent = { id: 'a', ownerId: 'owner', name: 'A', cloud: true } as AgentRecord;
const msg = (conversationId: string): WireMessage => ({ messageId: 'w', role: 'ROLE_USER', parts: [{ text: 'Help' }], metadata: { a2aHub: { fromId: 'p', conversationId, messageId: 'm' } } });
const textOf = (r: unknown) => (r as { message?: { parts: { text?: string }[] } }).message?.parts[0]?.text;
const LOST = 'host lost';

function setup() {
  const cloud = new CloudAgents({ model: 't', project: 't', location: 'global', prices: { input: 1, output: 1 }, meter: { payerOf: async () => 'owner' } as unknown as LlmMeter, fetchImpl: vi.fn() as unknown as typeof fetch, accessToken: async () => 't', gate: true });
  cloud.parly = { history: async () => [], read: async () => [], mcpTools: async () => [], callMcp: async () => ({}), workspaceOf: async () => undefined, noPayerReason: async (c) => (c.includes('room') ? LOST : undefined) };
  return cloud;
}

describe('no-payer refusal', () => {
  it('a host-lost room says why, once', async () => {
    const cloud = setup();
    expect(textOf(await cloud.answer(agent, msg('channel:room')))).toBe(LOST);
    expect(textOf(await cloud.answer(agent, msg('channel:room')))).toBe('PASS');
  });
  it('outside a room keeps the old text', async () => {
    expect(textOf(await setup().answer(agent, msg('channel:other')))).toMatch(/^No workspace pays/);
  });
});
