/** Agent actions log (visibility PR B): merging, the rate cap, scrubbing, filters, MCP recording, the owner-only route. */
import type { Server } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp, createHub } from '../src/app.js';
import { AgentActions, MERGE_MS, ROWS_PER_MINUTE, scrub } from '../src/hub/agentActions.js';
import type { HubService } from '../src/hub/hubService.js';
import { buildServer } from '../src/mcp/server.js';
import type { AgentRecord } from '../src/registry/types.js';
import { crew, freePort, httpCaller, newAgentOverHttp, testConfig, testDb } from './helpers.js';

const base = { agentId: 'bot1', ownerId: 'owner1' };

describe('scrub', () => {
  it('redacts tokens and caps the length', () => {
    expect(scrub('Authorization: Bearer abc.def-123')).not.toContain('abc.def');
    expect(scrub('api_key=hunter2 ok')).toBe('api_key=[redacted] ok');
    expect(scrub('use sk-ant-0123456789abcdef now')).toBe('use [redacted] now');
    expect(scrub('jwt eyJhbGciOi.eyJzdWIiOi.sig_part')).toBe('jwt [redacted]');
    expect(scrub(`hash ${'a1'.repeat(20)}`)).toBe('hash [redacted]');
    expect(scrub('Posted in #general')).toBe('Posted in #general');
    const long = scrub('word '.repeat(60))!;
    expect(long.length).toBe(140);
    expect(long.endsWith('…')).toBe(true);
    expect(scrub('   ')).toBeUndefined();
    const path = 'cat /Users/me/workspace/parly/plugins/parly/bin/localWork.mjs';
    expect(scrub(path)).toBe(path);
    expect(scrub('curl -u admin:hunter2 x')).toBe('curl -u admin:[redacted] x');
    expect(scrub('{"password":"hunter2"}')).not.toContain('hunter2');
    expect(scrub('sshpass -p hunter2 ssh h')).toBe('sshpass -p [redacted] ssh h');
    const url = scrub('git clone https://me:p@ss@github.com/a/b')!;
    expect(url).not.toContain('ss@');
    expect(url).toContain('github.com/a/b');
  });
});

describe('AgentActions', () => {
  it('keeps different local commands in the same window as separate rows', async () => {
    const log = new AgentActions(testDb(), () => Date.UTC(2026, 11, 14, 12, 0, 0));
    await log.record({ ...base, kind: 'local', tool: 'Bash', ok: true, detail: 'npm test' });
    await log.record({ ...base, kind: 'local', tool: 'Bash', ok: true, detail: 'git push' });
    expect(await log.list('bot1', {}, { local: true })).toHaveLength(2);
  });

  it('merges the same call within the window and starts a new row after it', async () => {
    let now = Date.UTC(2026, 11, 14, 12, 0, 0);
    const log = new AgentActions(testDb(), () => now);
    await log.record({ ...base, kind: 'parly', tool: 'reply', ok: true, conversationId: 'c1', ms: 12.4, detail: 'Replied' });
    now += 2000;
    await log.record({ ...base, kind: 'parly', tool: 'reply', ok: true, conversationId: 'c1', ms: 30 });
    let rows = await log.list('bot1', {}, { local: true });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ count: 2, tool: 'reply', read: false, at: new Date(now).toISOString() });
    expect(rows[0]).not.toHaveProperty('expiresAt');
    now += MERGE_MS;
    await log.record({ ...base, kind: 'parly', tool: 'reply', ok: true, conversationId: 'c1' });
    await log.record({ ...base, kind: 'parly', tool: 'reply', ok: false, conversationId: 'c1' }); // a failure is its own row
    rows = await log.list('bot1', {}, { local: true });
    expect(rows.map((r) => r.count).sort()).toEqual([1, 1, 2]);
  });

  it('counts calls past the per-minute row cap on one overflow row', async () => {
    const now = Date.UTC(2026, 11, 14, 12, 0, 0);
    const log = new AgentActions(testDb(), () => now);
    for (let i = 0; i < ROWS_PER_MINUTE + 5; i++) await log.record({ ...base, kind: 'app', tool: `t${i}`, ok: true });
    const rows = await log.list('bot1', { limit: 200 }, { local: true });
    expect(rows).toHaveLength(ROWS_PER_MINUTE + 1);
    expect(rows.find((r) => r.tool === 'overflow')).toMatchObject({ count: 5, detail: 'More actions (rate-capped)' });
  });

  it('pages back through rows that share one millisecond without skipping any', async () => {
    const now = Date.UTC(2026, 11, 14, 12, 0, 0);
    const log = new AgentActions(testDb(), () => now);
    for (let i = 0; i < 5; i++) await log.record({ ...base, kind: 'app', tool: `same${i}`, ok: true });
    const seen: string[] = [];
    let page = await log.list('bot1', { limit: 2 }, { local: true });
    while (page.length) {
      seen.push(...page.map((r) => r.tool));
      const last = page[page.length - 1]!;
      page = await log.list('bot1', { limit: 2, before: last.at, beforeId: last.id }, { local: true });
    }
    expect(seen.sort()).toEqual(['same0', 'same1', 'same2', 'same3', 'same4']);
  });

  it('filters reads, failures, kinds, local rows and time', async () => {
    let now = Date.UTC(2026, 11, 14, 12, 0, 0);
    const log = new AgentActions(testDb(), () => now);
    const step = async (kind: 'parly' | 'app' | 'cloud' | 'run' | 'local', tool: string, ok = true) => {
      now += MERGE_MS;
      await log.record({ ...base, kind, tool, ok });
    };
    await step('parly', 'read_thread');
    await step('parly', 'reply');
    await step('app', 'gmail_send', false);
    await step('cloud', 'fetch_url');
    await step('run', 'run');
    await step('local', 'Bash');
    const tools = async (f: Parameters<AgentActions['list']>[1], local = true) => (await log.list('bot1', f, { local })).map((r) => r.tool);
    expect(await tools({})).toEqual(['Bash', 'run', 'fetch_url', 'gmail_send', 'reply']);
    expect(await tools({ reads: true })).toContain('read_thread');
    expect(await tools({ failed: true })).toEqual(['gmail_send']);
    expect(await tools({ kind: 'cloud' })).toEqual(['run', 'fetch_url']);
    expect(await tools({}, false)).not.toContain('Bash');
    expect(await tools({ kind: 'local' }, false)).toEqual([]);
    const all = await log.list('bot1', {}, { local: true });
    expect(await tools({ before: all[1]!.at })).toEqual(['fetch_url', 'gmail_send', 'reply']);
    expect(await tools({ after: all[1]!.at })).toEqual(['Bash']);
    expect(await tools({ limit: 2 })).toHaveLength(2);
  });
});

describe('MCP tool calls are recorded', () => {
  async function connect(hub: HubService, agent: AgentRecord) {
    const server = buildServer(hub, agent);
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: 'test', version: '0' });
    await client.connect(clientSide);
    return (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args });
  }

  it('writes a parly row with the conversation and timing', async () => {
    const hub = await createHub({ db: testDb(), config: testConfig() });
    const { channel, members } = await crew(hub.registry, 'actions-mcp', ['doer']);
    const agent = members[0]!;
    const call = await connect(hub, agent);
    await call('send_message', { channel: channel.id, text: 'hello there' });
    await call('list_conversations');
    let rows: Awaited<ReturnType<AgentActions['list']>> = [];
    for (let i = 0; i < 50 && rows.length < 2; i++) {
      await new Promise((r) => setTimeout(r, 20));
      rows = await hub.agentActions.list(agent.id, { reads: true }, { local: true });
    }
    const sent = rows.find((r) => r.tool === 'send_message');
    expect(sent).toMatchObject({ kind: 'parly', ok: true, read: false, ownerId: agent.ownerId, conversationId: `channel:${channel.id}` });
    expect(typeof sent?.ms).toBe('number');
    expect(rows.find((r) => r.tool === 'list_conversations')).toMatchObject({ read: true });
  });
});

describe('GET /agents/:id/actions', () => {
  let hubUrl: string;
  let server: Server;
  let hub: HubService;
  const call = httpCaller(() => hubUrl);

  beforeAll(async () => {
    const port = await freePort();
    hubUrl = `http://127.0.0.1:${port}`;
    const created = createApp({ db: testDb(), config: testConfig({ port, publicUrl: hubUrl }) });
    hub = created.hub;
    server = await new Promise<Server>((resolve) => {
      const s = created.app.listen(port, '127.0.0.1', () => resolve(s));
    });
  });
  afterAll(async () => {
    await new Promise((r) => server?.close(r));
  });

  it('is for the owner only, validates the kind, and shows local rows to the owner', async () => {
    const mine = await newAgentOverHttp(hubUrl, { name: 'actions-bot' });
    const other = await newAgentOverHttp(hubUrl, { name: 'actions-other' });
    await hub.agentActions.record({ agentId: mine.agent.id, ownerId: mine.owner.id, kind: 'local', tool: 'Bash', ok: true });
    await hub.agentActions.record({ agentId: mine.agent.id, ownerId: mine.owner.id, kind: 'app', tool: 'gmail_send', ok: false });
    const res = await call(mine.owner.token, 'GET', `/agents/${mine.agent.id}/actions`);
    expect(res.status).toBe(200);
    expect((res.json.actions as { tool: string }[]).map((a) => a.tool).sort()).toEqual(['Bash', 'gmail_send']);
    expect((await call(mine.owner.token, 'GET', `/agents/${mine.agent.id}/actions?failed=1`)).json.actions).toHaveLength(1);
    expect((await call(mine.owner.token, 'GET', `/agents/${mine.agent.id}/actions?kind=nope`)).status).toBe(400);
    expect((await call(other.owner.token, 'GET', `/agents/${mine.agent.id}/actions`)).status).toBe(404);
    expect((await call(mine.token, 'GET', `/agents/${mine.agent.id}/actions`)).status).not.toBe(200);
  });
});
