import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import type { HubService } from '../src/hub/hubService.js';
import { freePort, httpCaller, newAgentOverHttp, testConfig, testDb } from './helpers.js';

describe('POST /teams/draft', () => {
  let hubUrl: string;
  let server: Server;
  let hub: HubService;
  const call = httpCaller(() => hubUrl);

  beforeAll(async () => {
    const port = await freePort();
    hubUrl = `http://127.0.0.1:${port}`;
    const made = createApp({ db: testDb(), config: testConfig({ port, publicUrl: hubUrl }) });
    hub = made.hub;
    server = await new Promise<Server>((resolve) => {
      const s = made.app.listen(port, '127.0.0.1', () => resolve(s));
    });
  });

  afterAll(async () => {
    await new Promise((r) => server?.close(r));
  });

  it('clamps a messy Gemini draft to the contract and keeps only known existingIds', async () => {
    const { owner } = await newAgentOverHttp(hubUrl, { name: 'draft-bot' });
    const me = (await hub.registry.get(owner.id))!;
    const skill = await hub.registry.createSkill(me, { name: 'code-review', description: 'Reviews PRs', instructions: 'Review.', scope: 'workspace', id: owner.workspaceId });
    const proc = await hub.registry.createSkill(me, {
      name: 'ship',
      description: 'Ship it',
      type: 'process',
      steps: [{ role: 'lead', action: 'ship' }],
      scope: 'workspace',
      id: owner.workspaceId,
    } as any);
    let seenPrompt = '';
    hub.draftTeam = async (prompt) => {
      seenPrompt = prompt;
      return `\`\`\`json\n${JSON.stringify({
        name: 'N'.repeat(80),
        description: 'D'.repeat(300),
        context: 'C'.repeat(2000),
        roles: [{ key: 'Lead Dev!!', title: 'Lead', isLead: true, fit: 'F'.repeat(200) }, { key: 'x', title: 'Other', isLead: true, fit: '' }, ...Array(6).fill({ key: 'x', title: 'Extra', isLead: false, fit: '' })],
        skills: [
          { existingId: skill.id, name: 'code-review', description: 'd', content: 'should be dropped', recommended: true },
          { existingId: 'nope', name: 'testing', description: 'd', content: 'how to test', recommended: false },
          { existingId: proc.id, name: 'wrong type', description: 'd', recommended: true },
          ...Array(10).fill({ name: 's', description: 'd', recommended: false }),
        ],
        processes: [{ existingId: proc.id, name: 'ship', description: 'd', steps: ['a'], recommended: true }, { name: 'new', description: 'd', steps: Array(15).fill('step'), recommended: false }],
      })}\n\`\`\``;
    };
    const res = await call(owner.token, 'POST', '/teams/draft', { workspaceId: owner.workspaceId, description: 'Build a landing page' });
    expect(res.status).toBe(200);
    const d = res.json;
    expect(seenPrompt).toContain(skill.id);
    expect(seenPrompt).toContain(proc.id);
    expect(d.source).toBe('gemini');
    expect([d.name.length, d.description.length, d.context.length]).toEqual([40, 200, 1000]);
    expect(d.roles).toHaveLength(6);
    expect(d.roles.filter((r: any) => r.isLead)).toEqual([expect.objectContaining({ key: 'lead-dev' })]);
    expect(d.roles[0].fit).toHaveLength(120);
    expect(new Set(d.roles.map((r: any) => r.key)).size).toBe(6);
    expect(d.skills).toHaveLength(8);
    expect(d.skills[0]).toEqual({ existingId: skill.id, name: 'code-review', description: 'd', recommended: true });
    expect(d.skills[1]).toEqual({ name: 'testing', description: 'd', content: 'how to test', recommended: false });
    expect(d.skills[2].existingId).toBeUndefined();
    expect(d.processes[0]).toEqual({ existingId: proc.id, name: 'ship', description: 'd', recommended: true });
    expect(d.processes[1].steps).toHaveLength(10);

    // One role, no lead: padded to two and the first becomes lead.
    hub.draftTeam = async () => JSON.stringify({ name: 'T', description: 'd', context: 'c', roles: [{ key: 'writer', title: 'Writer', isLead: false, fit: 'w' }], skills: [], processes: [] });
    const one = await call(owner.token, 'POST', '/teams/draft', { workspaceId: owner.workspaceId, description: 'Write' });
    expect(one.json.roles.map((r: any) => [r.key, r.isLead])).toEqual([['writer', true], ['lead', false]]);
  });

  it('falls back on model error, bad JSON, and no model configured', async () => {
    const { owner } = await newAgentOverHttp(hubUrl, { name: 'fallback-bot' });
    const body = { workspaceId: owner.workspaceId, description: '  Triage support tickets for the mobile app every morning  ' };
    const expected = {
      source: 'fallback',
      name: 'Triage support tickets for the mobile',
      description: body.description.trim(),
      context: body.description.trim(),
      roles: [expect.objectContaining({ key: 'lead', isLead: true }), expect.objectContaining({ key: 'developer', isLead: false })],
      skills: [],
      processes: [],
    };
    for (const draftTeam of [async () => { throw new Error('Vertex 500'); }, async () => 'not json', async () => '[]', undefined]) {
      hub.draftTeam = draftTeam;
      const res = await call(owner.token, 'POST', '/teams/draft', body);
      expect(res.status).toBe(200);
      expect(res.json).toEqual(expected);
    }
  });

  it('rejects bad input, strangers and bots', async () => {
    const { owner, token: botToken } = await newAgentOverHttp(hubUrl, { name: 'guard-bot' });
    const stranger = await newAgentOverHttp(hubUrl, { name: 'stranger-bot' });
    const draft = (token: string | undefined, body: unknown) => call(token, 'POST', '/teams/draft', body);
    const ws = owner.workspaceId;
    expect((await draft(undefined, { workspaceId: ws, description: 'x' })).status).toBe(401);
    expect((await draft(botToken, { workspaceId: ws, description: 'x' })).status).toBe(403);
    expect((await draft(stranger.owner.token, { workspaceId: ws, description: 'x' })).status).toBe(404);
    for (const body of [{ description: 'x' }, { workspaceId: ws }, { workspaceId: ws, description: '   ' }, { workspaceId: ws, description: 'x'.repeat(2001) }]) {
      expect((await draft(owner.token, body)).status).toBe(400);
    }
  });
});
