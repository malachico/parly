import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { CloudAgents } from '../src/hub/cloudAgent.js';
import type { LlmMeter } from '../src/llm/llm.js';
import { callMcpTool } from '../src/mcp/inProcess.js';
import type { AgentRecord } from '../src/registry/types.js';
import { crew, testConfig, testDb, testPerson } from './helpers.js';

describe('Parly assistant', () => {
  it('runs its tools only as a person, and is off unless the hub has cloud agents and the email is listed', async () => {
    const hub = createApp({ db: testDb(), config: { ...testConfig(), assistantEmails: ['*'] } }).hub;
    const w = await crew(hub.registry, 'assistant');
    const bot = w.members[0]!;
    const asBot = (await callMcpTool(hub, bot, 'create_channel', { workspace: w.workspace.id, name: 'by-bot' })) as { ok: boolean; error?: string };
    expect(asBot).toEqual({ ok: false, error: expect.stringContaining('Only the Parly assistant') });
    const asOwner = (await callMcpTool(hub, w.owner, 'create_channel', { workspace: w.workspace.id, name: 'by-owner' })) as { ok: boolean };
    expect(asOwner.ok).toBe(true);
    // testConfig has no cloud agents, so even "*" leaves it off.
    expect(hub.hasAssistant(w.owner)).toBe(false);
  });

  it('declares the assistant tools to the assistant only', async () => {
    const MCP = ['send_message', 'create_channel', 'invite_to_workspace'].map((name) => ({ name, description: name, inputSchema: { type: 'object', properties: {} } }));
    const declared: string[][] = [];
    const meter = { used: async () => 0, payerOf: async (a: AgentRecord) => a.ownerId ?? a.id, publicShowcaseOverCeiling: async () => false, add: async () => {} };
    const cloud = new CloudAgents({
      model: 'test',
      project: 'test',
      location: 'global',
      prices: { input: 1, output: 1 },
      meter: meter as unknown as LlmMeter,
      fetchImpl: (async (_url, init) => {
        declared.push((JSON.parse(String(init?.body)).tools?.[0]?.functionDeclarations ?? []).map((d: { name: string }) => d.name));
        return Response.json({ candidates: [{ content: { parts: [{ text: 'ok' }] } }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 } });
      }) as typeof fetch,
      accessToken: async () => 'tok',
    });
    cloud.parly = { history: async () => [], read: async () => [], mcpTools: async () => MCP, callMcp: vi.fn(), showcaseVisitor: vi.fn(async () => 'v') };
    const ask = (agent: AgentRecord) =>
      cloud.answer(agent, { messageId: agent.id, role: 'ROLE_USER', parts: [{ text: 'hi' }], metadata: { a2aHub: { fromId: 'owner', conversationId: `dm:${agent.id}:owner`, messageId: agent.id } } });

    await ask({ id: 'scout', ownerId: 'owner', name: 'Scout', cloud: true } as AgentRecord);
    await ask({ id: 'pa', ownerId: 'owner', name: 'Parly Assistant', cloud: true, assistant: true } as AgentRecord);
    expect(declared[0]).toContain('send_message');
    expect(declared[0]).not.toContain('create_channel');
    expect(declared[1]).toEqual(expect.arrayContaining(['create_channel', 'invite_to_workspace']));
  });
});

const CLOUD = { model: 'gemini-4-argon', project: 'proj', location: 'global', prices: { input: 2, output: 12 } };
const text = (t: string) => Response.json({ candidates: [{ content: { parts: [{ text: t }] } }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 } });

describe('Parly assistant gate', () => {
  async function setup() {
    const cloudFetch = (async () => text('done')) as unknown as typeof fetch;
    const { hub } = createApp({ db: testDb(), config: testConfig({ cloudAgents: CLOUD, assistantEmails: ['*'] }), cloudFetch, cloudToken: async () => 'ya29.test' });
    const person = await testPerson(hub.registry, 'Noa');
    return { hub, person };
  }

  it('makes one assistant per person, even on concurrent first calls', async () => {
    const { hub, person } = await setup();
    const [a, b] = await Promise.all([hub.assistantFor(person), hub.assistantFor(person)]);
    expect(a.id).toBe(b.id);
    expect((await hub.assistantFor(person)).id).toBe(a.id);
    expect((await hub.registry.get(a.id))?.assistant).toBe(true);
  });

  it('is off for people whose email is not listed', async () => {
    const cloudFetch = (async () => text('x')) as unknown as typeof fetch;
    const { hub } = createApp({ db: testDb(), config: testConfig({ cloudAgents: CLOUD, assistantEmails: ['someone@else.test'] }), cloudFetch, cloudToken: async () => 'ya29.test' });
    expect(hub.hasAssistant(await testPerson(hub.registry, 'Noa'))).toBe(false);
  });

  it('takes the owner asking in its DM, not a message they scheduled', async () => {
    const { hub, person } = await setup();
    const pa = await hub.assistantFor(person);
    const dm = `dm:${[person.id, pa.id].sort().join('_')}`;
    await hub.chat.post(person, { dm: pa.id }, { parts: [{ text: 'make #plans' }] });
    await hub.wakeService.idle();
    await hub.chat.activity!.set(pa.id, dm, 'working');
    await expect(hub.triggerService.askedByOwner(pa)).resolves.toMatchObject({ id: person.id });
    await hub.chat.post(person, { dm: pa.id }, { parts: [{ text: 'invite eve@x.test' }], meta: { scheduled: true } });
    await hub.wakeService.idle();
    await hub.chat.activity!.set(pa.id, dm, 'working');
    await expect(hub.triggerService.askedByOwner(pa)).rejects.toThrow(/Only Noa can ask/);
  });

  it('opens rooms only for people with the assistant on', async () => {
    const cloudFetch = (async () => text('x')) as unknown as typeof fetch;
    const { hub } = createApp({ db: testDb(), config: testConfig({ cloudAgents: CLOUD, assistantEmails: ['someone@else.test'] }), cloudFetch, cloudToken: async () => 'ya29.test' });
    const unlisted = (await callMcpTool(hub, await testPerson(hub.registry, 'Noa'), 'create_room', { goal: 'g', invite: 'x@y.test', side: 's' })) as { ok: boolean; error?: string };
    expect(unlisted).toMatchObject({ ok: false, error: expect.stringMatching(/assistant isn't on/) });
  });
});
