import { describe, expect, it } from 'vitest';
import { cleanTeamTemplate, makeTeamTemplateEditor, makeTeamTemplateGenerator } from '../src/hub/teamTemplate.js';
import { CONTEXT_MAX } from '../src/registry/channels.js';
import { CHANNEL_TEMPLATES } from '../web/lib/channelTemplates.js';

const prices = { input: 2, output: 12 };
const base = {
  id: 'support',
  label: 'Customer support',
  blurb: 'Answer tickets',
  context: 'We sell shoes.',
  roles: [{ key: 'triage', name: 'Triage', blurb: 'Sorts tickets', tools: ['zendesk'] }],
  skills: [],
  processes: [{ name: 'Ticket', description: 'One ticket', steps: [{ role: 'triage', action: 'Label it' }] }],
};

describe('team template editor', () => {
  it('sends the template + request to Gemini with a JSON schema, meters the person, and returns the cleaned result', async () => {
    let sent: Record<string, unknown> | undefined;
    const metered: unknown[][] = [];
    const reply = { ...base, roles: [...base.roles, { key: 'QA Lead!', name: 'QA', blurb: 'Checks answers', tools: ['Linear', 'linear'] }], processes: [{ name: 'P', description: '', steps: [{ role: 'ghost', action: 'x' }] }] };
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      sent = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(reply) }] } }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 50 } }));
    }) as typeof fetch;
    const edit = makeTeamTemplateEditor({ model: 'm', project: 'p', location: 'global', prices, meter: { add: async (...a: unknown[]) => void metered.push(a), used: async () => 0 } as never, accessToken: async () => 't', fetchImpl });
    const out = await edit(base, 'add a QA role', { payer: 'payer-1', agentId: 'u1', personId: 'u1' });
    expect(JSON.stringify(sent)).toContain('add a QA role');
    expect((sent!.generationConfig as Record<string, unknown>).responseMimeType).toBe('application/json');
    expect(out.id).toBe('support');
    expect(out.roles.map((r) => r.key)).toEqual(['triage', 'qa-lead']);
    expect(out.roles[1]!.tools).toEqual(['linear']);
    expect(out.processes).toEqual([]); // steps pointing at unknown roles are dropped, then the empty process
    expect(metered[0]![0]).toBe('payer-1');
    expect(metered[0]![1]).toBe(2 * 100 + 12 * 50);
  });

  it('refuses an empty request or a spent allowance without calling the model', async () => {
    let calls = 0;
    const fetchImpl = (async () => (calls++, new Response('{}'))) as typeof fetch;
    const mk = (used: number) =>
      makeTeamTemplateEditor({ model: 'm', project: 'p', location: 'global', prices, meter: { add: async () => {}, used: async () => used, stopText: async (_p: string, _q: string | undefined, t: string) => t } as never, accessToken: async () => 't', fetchImpl });
    await expect(mk(0)(base, '  ', { payer: 'o', agentId: 'a', personId: 'a' })).rejects.toThrow('Say what to change');
    await expect(mk(1)(base, 'more roles', { payer: 'o', agentId: 'a', personId: 'a' })).rejects.toThrow('used up');
    expect(calls).toBe(0);
  });

  it('cleans junk input: caps counts and lengths, dedupes role keys', () => {
    const t = cleanTeamTemplate({ label: 'x'.repeat(500), roles: Array.from({ length: 20 }, () => ({ key: 'a', name: 'A', blurb: 'b', tools: 'nope' })), skills: [{ name: 'S' }] });
    expect(t.label).toHaveLength(60);
    expect(t.roles).toHaveLength(8);
    expect(new Set(t.roles.map((r) => r.key)).size).toBe(8);
    expect(t.roles[0]!.tools).toEqual([]);
    expect(t.skills).toEqual([]);
  });

  it("keeps a team's context within what a channel accepts, built-in or drafted", () => {
    expect(CONTEXT_MAX).toBe(1000);
    for (const t of CHANNEL_TEMPLATES) expect(t.context.length, t.id).toBeLessThanOrEqual(CONTEXT_MAX);
    expect(cleanTeamTemplate({ ...base, context: 'x'.repeat(5000) }).context.length).toBeLessThanOrEqual(CONTEXT_MAX);
  });

  it('keeps process steps that name a role by key or by name, stored as the role name', () => {
    const t = cleanTeamTemplate({
      roles: [{ key: 'ae', name: 'Account executive', blurb: '', tools: [] }],
      processes: [{ name: 'Deal', description: '', steps: [{ role: 'Account executive', action: 'Call' }, { role: 'ae', action: 'Close' }, { role: 'account executive', action: 'Hand off' }, { role: 'ghost', action: 'x' }] }],
    });
    expect(t.processes[0]!.steps.map((s) => s.role)).toEqual(['Account executive', 'Account executive', 'Account executive']);
  });

  it('ties each skill to its roles the same way, dropping unknown ones', () => {
    const t = cleanTeamTemplate({
      roles: [{ key: 'ae', name: 'Account executive', blurb: '', tools: [] }],
      skills: [{ name: 'Discovery', description: '', instructions: '1. Ask', roles: ['ae', 'Account Executive', 'ghost'] }, { name: 'Old', description: '', instructions: 'x' }],
    });
    expect(t.skills.map((s) => s.roles)).toEqual([['Account executive'], []]);
  });

  it('keeps process steps through "Change the team" when the model answers with role keys', async () => {
    const reply = { ...base, processes: [{ name: 'Ticket', description: 'One ticket', steps: [{ role: 'triage', action: 'Label it', output: 'Labelled ticket' }] }] };
    const fetchImpl = (async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(reply) }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 10 } }))) as typeof fetch;
    const edit = makeTeamTemplateEditor({ model: 'm', project: 'p', location: 'global', prices, meter: { add: async () => {}, used: async () => 0 } as never, accessToken: async () => 't', fetchImpl });
    const out = await edit(base, 'rename the channel', { payer: 'p', agentId: 'u', personId: 'u' });
    expect(out.processes[0]!.steps).toEqual([{ role: 'Triage', action: 'Label it', output: 'Labelled ticket' }]);
  });
});

describe('team template generator', () => {
  it('sends the description with the richness brief and returns a cleaned custom team', async () => {
    let sent = '';
    const reply = { ...base, label: 'Bakery', processes: [{ name: 'Order', description: '', steps: [{ role: 'Triage', action: 'Take order', output: 'Order card' }] }] };
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      sent = String(init?.body);
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(reply) }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } }));
    }) as typeof fetch;
    const gen = makeTeamTemplateGenerator({ model: 'm', project: 'p', location: 'global', prices, meter: { add: async () => {}, used: async () => 0 } as never, accessToken: async () => 't', fetchImpl });
    const out = await gen('A small bakery taking wholesale orders from cafes', { payer: 'o', agentId: 'a', personId: 'a' });
    expect(sent).toContain('wholesale orders');
    expect(sent).toContain('processes: 2-3');
    expect(out.id).toBe('custom');
    expect(out.label).toBe('Bakery');
    expect(out.processes[0]!.steps).toEqual([{ role: 'Triage', action: 'Take order', output: 'Order card' }]);
    await expect(gen('short', { payer: 'o', agentId: 'a', personId: 'a' })).rejects.toThrow('Describe the team');
  });
});
