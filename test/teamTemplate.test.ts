import { describe, expect, it, vi } from 'vitest';
import { cleanTeamTemplate, makeTeamTemplateEditor, makeTeamTemplateGenerator } from '../src/hub/teamTemplate.js';
import { CONTEXT_MAX } from '../src/registry/channels.js';
import * as vertex from '../src/lib/vertex.js';
import { CHANNEL_TEMPLATES } from '../web/lib/channelTemplates.js';

const prices = { input: 2, output: 12 };
const parlyMeter = (spentMicros = 0) => {
  const added: [string, number][] = [];
  return { added, meter: { claimParlySpend: async (_k: string, cap: number) => Math.max(0, cap - spentMicros), addParlySpend: async (k: string, m: number) => void added.push([k, m]) } };
};
const CAP = 500_000;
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
  it('sends the template + request to Gemini with a JSON schema, charges the Parly key for that person, and returns the cleaned result', async () => {
    let sent: Record<string, unknown> | undefined;
    const { added, meter } = parlyMeter();
    const reply = { ...base, roles: [...base.roles, { key: 'QA Lead!', name: 'QA', blurb: 'Checks answers', tools: ['Linear', 'linear'] }], processes: [{ name: 'P', description: '', steps: [{ role: 'ghost', action: 'x' }] }] };
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      sent = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(reply) }] } }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 50 } }));
    }) as typeof fetch;
    const edit = makeTeamTemplateEditor({ model: 'm', project: 'p', location: 'global', prices, meter, dailyCapMicros: CAP, accessToken: async () => 't', fetchImpl });
    const out = await edit(base, 'add a QA role', { personId: 'u1' });
    expect(JSON.stringify(sent)).toContain('add a QA role');
    expect((sent!.generationConfig as Record<string, unknown>).responseMimeType).toBe('application/json');
    expect(out.id).toBe('support');
    expect(out.roles.map((r) => r.key)).toEqual(['triage', 'qa-lead']);
    expect(out.roles[1]!.tools).toEqual(['linear']);
    expect(out.processes).toEqual([]); // steps pointing at unknown roles are dropped, then the empty process
    expect(added).toEqual([['team_template_u1', 2 * 100 + 12 * 50 - CAP]]); // the unused part of the claimed allowance is refunded
  });

  it("refuses an empty request, today's spent allowance, or a zero cap without calling the model", async () => {
    let calls = 0;
    const fetchImpl = (async () => (calls++, new Response('{}'))) as typeof fetch;
    const mk = (spent: number, cap = CAP) =>
      makeTeamTemplateEditor({ model: 'm', project: 'p', location: 'global', prices, meter: parlyMeter(spent).meter, dailyCapMicros: cap, accessToken: async () => 't', fetchImpl });
    await expect(mk(0)(base, '  ', { personId: 'a' })).rejects.toThrow('Say what to change');
    await expect(mk(CAP)(base, 'more roles', { personId: 'a' })).rejects.toThrow("today's team builder allowance");
    await expect(mk(0, 0)(base, 'more roles', { personId: 'a' })).rejects.toThrow("today's team builder allowance");
    expect(calls).toBe(0);
  });

  describe("today's allowance when a call fails or runs past midnight", () => {
    /** A meter that keeps what's spent per day, as the hub's does. */
    const ledger = () => {
      const days: Record<string, number> = {};
      const meter = {
        claimParlySpend: async (_k: string, cap: number, day = 'default') => { const left = Math.max(0, cap - (days[day] ?? 0)); days[day] = (days[day] ?? 0) + left; return left; },
        addParlySpend: async (_k: string, m: number, day = 'default') => { days[day] = (days[day] ?? 0) + m; },
      };
      return { days, meter };
    };
    const editor = (meter: ReturnType<typeof ledger>['meter'], fetchImpl: typeof fetch, project?: string) =>
      makeTeamTemplateEditor({ model: 'm', project, location: 'global', prices, meter, dailyCapMicros: CAP, accessToken: async () => 't', fetchImpl });

    it('gives the whole claim back when the model call rejects', async () => {
      const { days, meter } = ledger();
      const edit = editor(meter, (async () => { throw new Error('socket hang up'); }) as typeof fetch, 'p');
      await expect(edit(base, 'more roles', { personId: 'a' })).rejects.toThrow();
      expect(Object.values(days)).toEqual([0]);
    });

    it('leaves nothing claimed when the project lookup rejects', async () => {
      const { days, meter } = ledger();
      const lookup = vi.spyOn(vertex, 'vertexProject').mockRejectedValue(new Error('metadata unavailable'));
      try {
        await expect(editor(meter, fetch)(base, 'more roles', { personId: 'a' })).rejects.toThrow('metadata unavailable');
      } finally { lookup.mockRestore(); }
      expect(Object.values(days).every((m) => m === 0)).toBe(true);
    });

    it('refunds the day it claimed when the call crosses UTC midnight', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-01T23:59:59Z') });
      try {
        const { days, meter } = ledger();
        const fetchImpl = (async () => {
          vi.setSystemTime(new Date('2026-01-02T00:00:05Z'));
          return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(base) }] } }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 50 } }));
        }) as typeof fetch;
        await editor(meter, fetchImpl, 'p')(base, 'more roles', { personId: 'a' });
        expect(days).toEqual({ '2026-01-01': 2 * 100 + 12 * 50 });
      } finally { vi.useRealTimers(); }
    });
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
    const edit = makeTeamTemplateEditor({ model: 'm', project: 'p', location: 'global', prices, meter: parlyMeter().meter, dailyCapMicros: CAP, accessToken: async () => 't', fetchImpl });
    const out = await edit(base, 'rename the channel', { personId: 'u' });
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
    const gen = makeTeamTemplateGenerator({ model: 'm', project: 'p', location: 'global', prices, meter: parlyMeter().meter, dailyCapMicros: CAP, accessToken: async () => 't', fetchImpl });
    const out = await gen('A small bakery taking wholesale orders from cafes', { personId: 'a' });
    expect(sent).toContain('wholesale orders');
    expect(sent).toContain('processes: 2-3');
    expect(out.id).toBe('custom');
    expect(out.label).toBe('Bakery');
    expect(out.processes[0]!.steps).toEqual([{ role: 'Triage', action: 'Take order', output: 'Order card' }]);
    await expect(gen('short', { personId: 'a' })).rejects.toThrow('Describe the team');
  });
});
