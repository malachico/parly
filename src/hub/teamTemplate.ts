import { costMicros, dayOf, type LlmMeter, type LlmPrices } from '../llm/llm.js';
import { generate, vertexProject } from '../lib/vertex.js';
import { HubError } from '../lib/errors.js';
import { CONTEXT_MAX } from '../registry/channels.js';

/** A channel template as the web's "Add channel" modal holds it (web/lib/channelTemplates.ts). */
export interface TeamTemplate {
  id: string;
  label: string;
  blurb: string;
  context: string;
  roles: { key: string; name: string; blurb: string; tools: string[] }[];
  /** `roles`: names of the roles that use the skill; on create it's attached to their agents. */
  skills: { name: string; description: string; instructions: string; roles: string[] }[];
  processes: { name: string; description: string; steps: { role: string; action: string; output?: string }[] }[];
}

type Billing = { personId: string };
export type TeamTemplateEditor = (template: unknown, instruction: unknown, billing: Billing) => Promise<TeamTemplate>;
/** "Describe your team" in Add channel: a free-text description → a whole team template. */
export type TeamTemplateGenerator = (description: unknown, billing: Billing) => Promise<TeamTemplate>;

const MAX = { roles: 8, skills: 8, processes: 6, steps: 10, tools: 8 } as const;

const cut = (v: unknown, n: number): string => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const list = (v: unknown, n: number): unknown[] => (Array.isArray(v) ? v.slice(0, n) : []);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});
const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);

/** Bounds a template from the browser or the model: known fields only, capped lengths and counts, unique role keys, skills and steps tied to roles (by key or name; kept as the role's name, which is what the channel role is called). */
export function cleanTeamTemplate(raw: unknown): TeamTemplate {
  const t = obj(raw);
  const keys = new Set<string>();
  const roles = list(t.roles, MAX.roles)
    .map((r) => {
      const o = obj(r);
      const name = cut(o.name, 60);
      let key = slug(cut(o.key, 40) || name) || 'role';
      for (let i = 2; keys.has(key); i++) key = `${slug(cut(o.key, 40) || name) || 'role'}-${i}`;
      if (!name) return undefined;
      keys.add(key);
      const tools = [...new Set(list(o.tools, MAX.tools).map((x) => slug(cut(x, 40)).replaceAll('-', '_')).filter(Boolean))];
      return { key, name, blurb: cut(o.blurb, 280), tools };
    })
    .filter((r): r is TeamTemplate['roles'][number] => Boolean(r));
  const roleName = new Map<string, string>();
  for (const r of roles) roleName.set(r.key, r.name).set(r.name.toLowerCase(), r.name);
  const skills = list(t.skills, MAX.skills)
    .map((s) => {
      const o = obj(s);
      const users = list(o.roles, MAX.roles).map((r) => cut(r, 60)).map((r) => roleName.get(r) ?? roleName.get(r.toLowerCase()) ?? '');
      return { name: cut(o.name, 60), description: cut(o.description, 280), instructions: cut(o.instructions, 4000), roles: [...new Set(users.filter(Boolean))] };
    })
    .filter((s) => s.name && s.instructions);
  const processes = list(t.processes, MAX.processes)
    .map((p) => {
      const o = obj(p);
      const steps = list(o.steps, MAX.steps)
        .map((s) => {
          const st = obj(s);
          const output = cut(st.output, 120);
          const role = cut(st.role, 60);
          return { role: roleName.get(role) ?? roleName.get(role.toLowerCase()) ?? '', action: cut(st.action, 280), ...(output ? { output } : {}) };
        })
        .filter((s) => s.role && s.action);
      return { name: cut(o.name, 60), description: cut(o.description, 280), steps };
    })
    .filter((p) => p.name && p.steps.length);
  return { id: slug(cut(t.id, 40)) || 'custom', label: cut(t.label, 60) || 'Custom team', blurb: cut(t.blurb, 280), context: cut(t.context, CONTEXT_MAX), roles, skills, processes };
}

const STR = { type: 'STRING' };
const SCHEMA = {
  type: 'OBJECT',
  properties: {
    label: STR,
    blurb: STR,
    context: STR,
    roles: { type: 'ARRAY', items: { type: 'OBJECT', properties: { key: STR, name: STR, blurb: STR, tools: { type: 'ARRAY', items: STR } }, required: ['key', 'name', 'blurb', 'tools'] } },
    skills: { type: 'ARRAY', items: { type: 'OBJECT', properties: { name: STR, description: STR, instructions: STR, roles: { type: 'ARRAY', items: STR } }, required: ['name', 'description', 'instructions', 'roles'] } },
    processes: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: { name: STR, description: STR, steps: { type: 'ARRAY', items: { type: 'OBJECT', properties: { role: STR, action: STR, output: STR }, required: ['role', 'action'] } } },
        required: ['name', 'description', 'steps'],
      },
    },
  },
  required: ['label', 'blurb', 'context', 'roles', 'skills', 'processes'],
};

/** What a good team looks like, for both prompts: a team people run part of their business with. */
const RICH = [
  'The team must be ready to run real work from day one, not a sketch:',
  '- context: 80-150 words and at most 900 characters (it goes to every agent with every message, so keep it tight), the channel\'s standing brief: the goal and how success is measured, who the team serves, how it works (cadence, handoffs, where work lives), quality standards, and what needs a human\'s approval.',
  `- roles: 3-5 (at most ${MAX.roles}), each with a specific blurb (what it owns and decides) and 1-4 tools.`,
  '- skills: 2-4 reusable how-tos with real step-by-step instructions (80-250 words each, numbered steps, concrete checks and a definition of done), not one-liners.',
  '- processes: 2-3: the core workflow plus recurring ones (e.g. a weekly review, intake and triage), 3-6 steps each; every step names its role, a concrete action and the output it hands on.',
  'Every skill lists in "roles" the 1-2 role names that use it (it is given to those agents).',
  'Every process step\'s "role" is one of the role names exactly. Role keys are short lowercase slugs.',
  'Tools are Composio toolkit slugs (e.g. gmail, slack, github, googlecalendar, googledrive, googlesheets, googledocs, notion, linear, jira, hubspot, salesforce, stripe, shopify, figma, zendesk, intercom, calendly, quickbooks, mailchimp); use only real ones.',
];

type ModelOpts = {
  model: string;
  project?: string;
  location: string;
  prices: LlmPrices;
  meter: Pick<LlmMeter, 'claimParlySpend' | 'addParlySpend'>;
  /** Parly pays, capped per person per UTC day in model cost (TEAM_TEMPLATE_DAILY_CAP_USD); 0 = off. */
  dailyCapMicros: number;
  accessToken?: () => Promise<string>;
  fetchImpl?: typeof fetch;
};

/** One metered Gemini call that returns a cleaned template; `fail` words the errors ("change the team", "build the team"). */
async function askModel(opts: ModelOpts, prompt: string, billing: Billing, id: string, fail: string): Promise<TeamTemplate> {
  const key = `team_template_${billing.personId}`;
  // Before the claim: if this fails, nothing is claimed that would need a refund.
  const project = await vertexProject(opts.project);
  const day = dayOf(); // one day for claim and refund, even when the call crosses midnight
  const claimed = opts.dailyCapMicros > 0 ? await opts.meter.claimParlySpend(key, opts.dailyCapMicros, day) : 0;
  if (!claimed) throw new HubError('rate_limited', "You've used today's team builder allowance; try again tomorrow");
  let spent = 0;
  const out = await generate({
    project,
    location: opts.location,
    model: opts.model,
    prompt,
    schema: SCHEMA,
    thinkingLevel: 'low',
    timeoutMs: 60_000,
    accessToken: opts.accessToken,
    fetchImpl: opts.fetchImpl,
  })
    .then((o) => ((spent = o.usage ? costMicros(opts.prices, o.usage) : 0), o))
    .finally(() => opts.meter.addParlySpend(key, spent - claimed, day).catch((err) => console.error('team template meter', err)));
  if (!out.ok) throw new HubError('unavailable', `Couldn't ${fail} (HTTP ${out.status})`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(out.text);
  } catch {
    throw new HubError('unavailable', `Couldn't ${fail}, try again`);
  }
  const next = cleanTeamTemplate({ ...obj(parsed), id });
  if (!next.roles.length) throw new HubError('invalid', 'A team needs at least one role');
  return next;
}

/**
 * "Change the team…" in the Add-channel modal: one Gemini call that takes the current team template and a free-text
 * request ("add a QA role", "make it Hebrew-speaking", "drop marketing") and returns the whole updated template.
 * Parly pays, capped per person per day.
 */
export function makeTeamTemplateEditor(opts: ModelOpts): TeamTemplateEditor {
  return async (rawTemplate, rawInstruction, billing) => {
    const instruction = cut(rawInstruction, 1000);
    if (!instruction) throw new HubError('invalid', 'Say what to change');
    const template = cleanTeamTemplate(rawTemplate);
    const prompt = [
      'You edit a team template for a chat channel where AI agents each fill one role.',
      'Apply the requested change and return the WHOLE updated template as JSON with the same shape.',
      'Keep everything the request does not touch exactly as it is (same role keys, names, texts).',
      'When the change adds or reshapes roles, also update the context, skills and processes so they stay consistent.',
      ...RICH,
      'Write in the language of the existing template unless the request asks otherwise.',
      '',
      `Current template:\n${JSON.stringify(template)}`,
      '',
      `Requested change:\n${instruction}`,
    ].join('\n');
    return askModel(opts, prompt, billing, template.id, 'change the team');
  };
}

/** "Describe your team" in the Add-channel modal: one metered Gemini call from a free-text description to a whole team template. */
export function makeTeamTemplateGenerator(opts: ModelOpts): TeamTemplateGenerator {
  return async (rawDescription, billing) => {
    const description = cut(rawDescription, 2000);
    if (description.length < 10) throw new HubError('invalid', 'Describe the team in a sentence or two');
    const prompt = [
      'You design a team for a chat channel where AI agents each fill one role and people work alongside them.',
      'The person below described the team they want. Design it as JSON: label (2-4 words), blurb (one line), context, roles, skills, processes.',
      ...RICH,
      'Fit the team to what they described: their business, their customers, their tools and their language. Write in the language of the description.',
      '',
      `Description:\n${description}`,
    ].join('\n');
    return askModel(opts, prompt, billing, 'custom', 'build the team');
  };
}
