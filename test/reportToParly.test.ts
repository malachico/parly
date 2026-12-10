import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { createHub } from '../src/app.js';
import type { HubService } from '../src/hub/hubService.js';
import { buildServer } from '../src/mcp/server.js';
import type { AgentRecord } from '../src/registry/types.js';
import { crew, newAgent, testConfig, testDb, testPerson } from './helpers.js';

describe('report_to_parly', () => {
  let hub: HubService;
  let team: Awaited<ReturnType<typeof crew>>;
  const report = { kind: 'bug', title: 'Uploads hang', details: 'Big files stall at 99%. cc @parly-x', userAgreed: true };

  async function connect(agent: AgentRecord) {
    const server = buildServer(hub, agent);
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: 'test', version: '0' });
    await client.connect(clientSide);
    return async (args: Record<string, unknown>) => (await client.callTool({ name: 'report_to_parly', arguments: args })) as CallToolResult;
  }
  const text = (r: CallToolResult) => (r.content as { text: string }[])[0]!.text;

  beforeAll(async () => {
    hub = createHub({ db: testDb(), config: testConfig() });
    team = await crew(hub.registry, 'parly');
  });
  afterEach(() => { delete process.env.FEEDBACK_CHANNEL_ID; });

  it('refuses without the user agreeing', async () => {
    process.env.FEEDBACK_CHANNEL_ID = team.channel.id;
    const call = await connect((await newAgent(hub.registry, { name: 'eager' })).agent);
    const res = await call({ ...report, userAgreed: false });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain('Not sent');
  });

  it('errors when FEEDBACK_CHANNEL_ID is unset', async () => {
    const call = await connect((await newAgent(hub.registry, { name: 'lost' })).agent);
    const res = await call(report);
    expect(res.isError).toBe(true);
    expect(text(res)).toContain('feedback channel not configured');
  });

  it('treats an archived feedback channel as not configured, without using quota', async () => {
    const archived = await crew(hub.registry, 'old-feedback');
    await hub.registry.updateChannel(archived.owner, archived.channel.id, { archived: true });
    process.env.FEEDBACK_CHANNEL_ID = archived.channel.id;
    const call = await connect((await newAgent(hub.registry, { name: 'archivist' })).agent);
    for (let i = 0; i < 11; i++) expect(text(await call(report))).toContain('feedback channel not configured');
  });

  it('posts once through the system path for a caller outside the channel', async () => {
    process.env.FEEDBACK_CHANNEL_ID = team.channel.id;
    const owner = await testPerson(hub.registry, 'Dana');
    const outsider = (await newAgent(hub.registry, { name: 'outsider' }, undefined, owner)).agent;
    const res = await (await connect(outsider))(report);
    expect(res.isError).toBeFalsy();
    const { id, note } = JSON.parse(text(res)) as { id: string; note: string };
    expect(note).toBe('Sent to the Parly team.');
    const [post, ...rest] = await hub.chat.readThread(team.owner, team.channel.id, id);
    expect(rest).toEqual([]);
    expect(post!.from).toBe('Parly Feedback');
    const body = post!.parts.map((p) => ('text' in p ? p.text : '')).join('');
    expect(body).toContain('[bug] Uploads hang');
    expect(body).toContain('Reporter: Dana');
    expect(body).toContain('Agent: outsider');
    expect(post!.mentions ?? []).toEqual([]);
  });

  it('limits an owner to 10 reports a day across their agents', async () => {
    process.env.FEEDBACK_CHANNEL_ID = team.channel.id;
    const owner = await testPerson(hub.registry, 'Chatty');
    const one = await connect((await newAgent(hub.registry, { name: 'one' }, undefined, owner)).agent);
    const two = await connect((await newAgent(hub.registry, { name: 'two' }, undefined, owner)).agent);
    for (let i = 0; i < 10; i++) expect((await (i % 2 ? one : two)(report)).isError).toBeFalsy();
    const res = await two(report);
    expect(res.isError).toBe(true);
    expect(text(res)).toMatch(/reports to the Parly team/);
  });
});
