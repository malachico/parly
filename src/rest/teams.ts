import type { Router } from 'express';
import type { HubService } from '../hub/hubService.js';
import { agentOf, requireAgent } from '../lib/auth.js';
import { HubError } from '../lib/errors.js';
import { RateLimiter } from '../lib/rateLimit.js';
import { json } from './helpers.js';

/** Gemini's answer has 25 s; past it the wizard gets the fallback draft. Prod drafts were taking >12 s and always fell back to lead + developer. */
export const DRAFT_TIMEOUT_MS = 25_000;
// ponytail: in-memory per instance; SharedRateLimiter if drafts get abused across instances
const limiter = new RateLimiter(20, 60 * 60_000, 'team drafts');

const cut = (v: unknown, n: number) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
const list = (v: unknown, n: number): Record<string, unknown>[] =>
  (Array.isArray(v) ? v : []).filter((x) => x && typeof x === 'object').slice(0, n);

const FALLBACK_ROLES = [
  { key: 'lead', title: 'Lead', isLead: true, fit: 'Plans the work, splits it up and reviews what comes back.' },
  { key: 'developer', title: 'Developer', isLead: false, fit: 'Builds and ships what the lead assigns.' },
];

const S = { type: 'STRING' };
const SCHEMA = {
  type: 'OBJECT',
  required: ['name', 'description', 'context', 'roles', 'skills', 'processes'],
  properties: {
    name: S,
    description: S,
    context: S,
    roles: { type: 'ARRAY', items: { type: 'OBJECT', required: ['key', 'title', 'isLead', 'fit'], properties: { key: S, title: S, isLead: { type: 'BOOLEAN' }, fit: S } } },
    skills: {
      type: 'ARRAY',
      items: { type: 'OBJECT', required: ['name', 'description', 'recommended'], properties: { existingId: S, name: S, description: S, content: S, recommended: { type: 'BOOLEAN' } } },
    },
    processes: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        required: ['name', 'description', 'recommended'],
        properties: { existingId: S, name: S, description: S, steps: { type: 'ARRAY', items: S }, recommended: { type: 'BOOLEAN' } },
      },
    },
  },
};

type Existing = { id: string; name: string; description: string; type: 'skill' | 'process' };
type Item = { existingId?: string; name: string; description: string; recommended: boolean };

function prompt(description: string, existing: Existing[]): string {
  return [
    'Design a team of AI agents for the job below. Reply with JSON only.',
    'Think in departments, like a real company: the job is one task this team does, not the whole team. Name the team after its department (e.g. "R&D", "Content Marketing", "Customer Support"), not the task.',
    'name ≤40 chars; description ≤200; context ≤1000 (what every agent on the team should know).',
    'roles: 4-6, exactly one isLead, covering the department end to end, not only the task. E.g. "PR review" → an R&D team: lead, developer, QA, product/UX designer, code reviewer. "content marketing" → lead, researcher, SEO/GEO specialist, content strategist, content writer. Robust but lean: no duplicate or overlapping roles. key is a short slug; title ≤40; fit ≤120 (what this role does).',
    'skills ≤8 (name ≤60, description ≤200, content ≤1500 markdown instructions) and processes ≤6 (name ≤60, description ≤200, steps ≤10 short lines).',
    'Prefer reusing an existing one from the list below: set existingId to its id and leave content/steps out. recommended: whether to turn it on by default.',
    `Existing skills and processes:\n${existing.map((e) => `- ${e.id} [${e.type}] ${e.name}: ${e.description}`).join('\n') || '(none)'}`,
    `The job:\n${description}`,
  ].join('\n\n');
}

function fallback(description: string) {
  const words = description.split(/\s+/).filter(Boolean).slice(0, 6).join(' ');
  return {
    source: 'fallback' as const,
    name: cut(words, 40) || 'New team',
    description: cut(description, 200),
    context: cut(description, 1000),
    roles: FALLBACK_ROLES.map((r) => ({ ...r })),
    skills: [],
    processes: [],
  };
}

/** Clamps whatever the model said to the contract; throws if it isn't a draft at all. */
export function shapeDraft(raw: unknown, description: string, existing: Existing[]) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('not an object');
  const d = raw as Record<string, unknown>;
  const known = new Map(existing.map((e) => [e.id, e]));
  const seen = new Set<string>();
  const roles = list(d.roles, 6).map((r, i) => {
    const title = cut(r.title, 40) || `Role ${i + 1}`;
    let key = slugify(cut(r.key, 40) || title) || `role-${i + 1}`;
    while (seen.has(key)) key = `${key}-${i + 1}`;
    seen.add(key);
    return { key, title, isLead: r.isLead === true, fit: cut(r.fit, 120) };
  });
  for (const f of FALLBACK_ROLES) if (roles.length < 2 && !seen.has(f.key)) roles.push({ ...f, isLead: false });
  const lead = Math.max(0, roles.findIndex((r) => r.isLead));
  roles.forEach((r, i) => { r.isLead = i === lead; });

  const ref = (v: unknown, type: Existing['type']) => {
    const e = typeof v === 'string' ? known.get(v) : undefined;
    return e?.type === type ? e : undefined;
  };
  const skills = list(d.skills, 8).flatMap((s): (Item & { content?: string })[] => {
    const e = ref(s.existingId, 'skill');
    const name = cut(s.name, 60) || cut(e?.name, 60);
    if (!name) return [];
    const base = { name, description: cut(s.description, 200) || cut(e?.description, 200), recommended: s.recommended === true };
    if (e) return [{ existingId: e.id, ...base }];
    const content = cut(s.content, 4000);
    return [{ ...base, ...(content ? { content } : {}) }];
  });
  const processes = list(d.processes, 6).flatMap((p): (Item & { steps?: string[] })[] => {
    const e = ref(p.existingId, 'process');
    const name = cut(p.name, 60) || cut(e?.name, 60);
    if (!name) return [];
    const base = { name, description: cut(p.description, 200) || cut(e?.description, 200), recommended: p.recommended === true };
    if (e) return [{ existingId: e.id, ...base }];
    const steps = (Array.isArray(p.steps) ? p.steps : []).map((x) => cut(x, 200)).filter(Boolean).slice(0, 10);
    return [{ ...base, ...(steps.length ? { steps } : {}) }];
  });
  const fb = fallback(description);
  return {
    source: 'gemini' as const,
    name: cut(d.name, 40) || fb.name,
    description: cut(d.description, 200) || fb.description,
    context: cut(d.context, 1000) || fb.context,
    roles,
    skills,
    processes,
  };
}

/** `POST /teams/draft`: a person describes a team; Gemini drafts it from the workspace's skills and processes. Creates nothing. */
export function teamsRoutes(router: Router, hub: HubService): void {
  router.post(
    '/teams/draft',
    requireAgent,
    json(async (req) => {
      const me = agentOf(req)!;
      if (me.kind !== 'human') throw new HubError('forbidden', 'Only people draft teams');
      const { workspaceId, description: rawDescription } = (req.body ?? {}) as Record<string, unknown>;
      if (typeof workspaceId !== 'string' || !workspaceId) throw new HubError('invalid', 'workspaceId is required');
      const description = typeof rawDescription === 'string' ? rawDescription.trim() : '';
      if (!description) throw new HubError('invalid', 'description is required');
      if (description.length > 2000) throw new HubError('invalid', 'description is at most 2000 characters');
      await hub.registry.requireWorkspaceMembership(me, workspaceId);
      limiter.hit(me.id);
      if (!hub.draftTeam) return fallback(description);

      const [skills, processes] = await Promise.all(
        (['skill', 'process'] as const).map((type) => hub.registry.listSkills(me, { scope: 'workspace', id: workspaceId, type })),
      );
      const existing: Existing[] = [...skills!.slice(0, 25), ...processes!.slice(0, 15)].map((s) => ({
        id: s.id,
        name: cut(s.name, 60),
        description: cut(s.description, 120),
        type: s.type === 'process' ? 'process' : 'skill',
      }));
      let timer: NodeJS.Timeout | undefined;
      try {
        const text = await Promise.race([
          hub.draftTeam(prompt(description, existing), SCHEMA),
          new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timed out')), DRAFT_TIMEOUT_MS); }),
        ]);
        const unfenced = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
        return shapeDraft(JSON.parse(unfenced), description, existing);
      } catch (err) {
        console.warn('team draft fell back:', err instanceof Error ? err.message : err);
        return fallback(description);
      } finally {
        clearTimeout(timer);
      }
    }),
  );
}
