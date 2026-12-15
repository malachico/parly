import { generate } from '../lib/vertex.js';

/** An agent a channel post could be for: what the router reads to choose. */
interface RouteCandidate {
  id: string;
  name: string;
  description?: string;
  role?: string;
}

/**
 * Which of `candidates` a channel post (that names none of them) is for: their ids, or none. `undefined` when it can't
 * tell (an error, no answer in time): then everyone is woken, as without a router.
 */
export type Route = (text: string, candidates: RouteCandidate[], from?: { name: string; agent: boolean }, recent?: { name: string; text: string }[]) => Promise<Picked | undefined>;

/** The router's pick; with model routing on, also how hard the post is (`light` turns run on a cheaper model). */
export type Picked = string[] & { tier?: 'light' | 'heavy' };

const TIER_LINE =
  'Also say how hard answering it is, as tier: "light" for a quick answer, a lookup, a short reply or a simple single step; "heavy" for coding, planning, multi-step tool work, careful writing or anything unclear. When unsure, heavy.';

/** How long a post waits for the router before waking everyone: it runs before the post is stored, so it's send latency. */
const ROUTE_TIMEOUT_MS = 800;

/**
 * A router on Vertex's Flash model (the hub's own account, so no new key): a cheap call that reads the post and the
 * agents' names, roles and jobs, instead of every agent spending a model call to pass.
 * ponytail: Flash until Jev (TypeSafe's decision model) has access; same `Route`, swap the call.
 */
export function vertexRouter(opts: { project: string; location: string; model: string; accessToken?: () => Promise<string>; fetchImpl?: typeof fetch; timeoutMs?: number; withTier?: () => Promise<boolean> }): Route {
  return async (text, candidates, from, recent) => {
    const started = Date.now();
    // Model routing (feature flag): the same call also returns a tier. Off: prompt and schema exactly as before.
    const withTier = opts.withTier ? await opts.withTier().catch(() => false) : false;
    const prompt = withTier ? `${routePrompt(text, candidates, from, recent)}\n\n${TIER_LINE}` : routePrompt(text, candidates, from, recent);
    const schema = withTier
      ? { type: 'OBJECT', properties: { agents: { type: 'ARRAY', items: { type: 'STRING' } }, tier: { type: 'STRING', enum: ['light', 'heavy'] } }, required: ['agents', 'tier'] }
      : { type: 'OBJECT', properties: { agents: { type: 'ARRAY', items: { type: 'STRING' } } }, required: ['agents'] };
    try {
      const out = await generate({
        project: opts.project,
        location: opts.location,
        model: opts.model,
        prompt,
        // A pick, not an essay: little thinking (this is a step before anyone answers).
        thinkingLevel: 'low',
        schema,
        timeoutMs: opts.timeoutMs ?? ROUTE_TIMEOUT_MS,
        accessToken: opts.accessToken,
        fetchImpl: opts.fetchImpl,
      });
      if (!out.ok) {
        console.error(`channel route: ${opts.model} answered HTTP ${out.status} in ${Date.now() - started}ms`);
        return undefined;
      }
      const parsed = JSON.parse(out.text || '') as { agents?: unknown; tier?: unknown };
      if (!Array.isArray(parsed.agents)) return undefined;
      const known = new Set(candidates.map((c) => c.id));
      const picked: Picked = parsed.agents.filter((id): id is string => typeof id === 'string' && known.has(id));
      logPick(opts.model, picked, candidates, started, from);
      // Anything but an explicit light is heavy.
      if (withTier) picked.tier = parsed.tier === 'light' ? 'light' : 'heavy';
      return picked;
    } catch (err) {
      console.error(`channel route: no pick in ${Date.now() - started}ms (${(err as Error).name}), everyone wakes`);
      return undefined;
    }
  };
}

const agentLine = (c: RouteCandidate) => `- ${c.id}: ${c.name}${c.role ? ` (role here: ${c.role})` : ''}${c.description ? `. ${c.description.slice(0, 200)}` : ''}`;
// ponytail: the last few messages, each cut short; enough to see who asked what was answered.
const recentLines = (recent?: { name: string; text: string }[]) => (recent?.length ? ['The conversation just before it (oldest first):', ...recent.map((m) => `- ${m.name}: ${m.text.replace(/\s+/g, ' ').slice(0, 400)}`), ''] : []);

/** The post, the agents and the conversation before it: what a router reads. */
function routePrompt(text: string, candidates: RouteCandidate[], from?: { name: string; agent: boolean }, recent?: { name: string; text: string }[]): string {
  const list = candidates.map(agentLine).join('\n');
  return [
    'A message was posted in a team chat (or a thread there) without naming anyone. These AI agents are in the channel:',
    list,
    '',
    "Which of them should answer it? Usually one: the one whose job or role it is, or who it's clearly meant for. Pick more only when each has its own part to do (they answer at the same time, so two for the same thing repeat each other). A short answer (\"2\", \"yes\") to an agent's question is for that agent. Pick none if it's small talk, thanks, or for the people. Answer with their ids.",
    '',
    // An agent's message is mostly an answer: it's for another agent only when it hands them something or asks them.
    ...(from?.agent
      ? [
          `It was written by ${from.name}, one of the AI agents here. Pick an agent only if this asks it something or hands it work; an answer, an update or thanks is for nobody. ` +
            `An open ask ("can someone review", "anyone free to…") is a handoff: pick the agent whose role fits (for example reviewer). People here do not answer agent posts, so "for the people" is not a reason to pick nobody on a request.`,
        ]
      : []),
    ...recentLines(recent),
    `Message: ${text.slice(0, 2000)}`,
  ].join('\n');
}

function logPick(model: string, picked: string[], candidates: RouteCandidate[], started: number, from?: { agent: boolean }, scores?: (number | undefined)[], ack?: number, light?: number | null) {
  // A pick of nobody is logged: that is the one people ask about ("why did no agent answer?"). With model routing on
  // (`light` asked, null when it got no score), every pick is, so the light bar can be tuned from logs. Who, not what
  // was said: the post's text stays out of the logs. The sender's kind and each score tell a dropped handoff from a
  // correctly ignored update.
  if (picked.length && light === undefined) return;
  const names = picked.map((id) => candidates.find((c) => c.id === id)!.name);
  const list = candidates.map((c, i) => (scores ? `${c.name} ${scores[i]?.toFixed(2) ?? '?'}` : c.name)).join(', ');
  const extra = `${ack === undefined ? '' : `; ack ${ack.toFixed(2)}`}${light === undefined ? '' : `; light ${light?.toFixed(2) ?? '?'}`}`;
  console.log(`channel route (${model}): [${names.join(', ')}] of ${candidates.length} (${list}${extra}) from ${from?.agent ? 'agent' : 'person'} in ${Date.now() - started}ms`);
}

/** What the Decisions API reads: the agents, the conversation and the message, no instructions (the questions ask). */
function decisionsInput(text: string, candidates: RouteCandidate[], from?: { name: string; agent: boolean }, recent?: { name: string; text: string }[]): string {
  return [
    'A message in a team chat (or a thread there). The AI agents in the channel:',
    ...candidates.map(agentLine),
    '',
    ...recentLines(recent),
    ...(from ? [`From: ${from.name} (${from.agent ? 'an AI agent' : 'a person'})`] : []),
    `Message: ${text.slice(0, 2000)}`,
  ].join('\n');
}

export type DecisionsOpts = { apiKey: string; model: string; fetchImpl?: typeof fetch; timeoutMs?: number };

/** One Decisions request: P(yes) for each question (by key), or undefined when it fails (logged as `what`). */
export async function decide(opts: DecisionsOpts, input: string, questions: Record<string, string>, what: string): Promise<Record<string, number | undefined> | undefined> {
  const started = Date.now();
  try {
    const res = await (opts.fetchImpl ?? fetch)('https://generativelanguage.googleapis.com/v1beta/decisions', {
      method: 'POST',
      headers: { 'x-goog-api-key': opts.apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: opts.model, input, questions: Object.fromEntries(Object.entries(questions).map(([k, q]) => [k, { type: 'noul', instructions: q }])) }),
      signal: AbortSignal.timeout(opts.timeoutMs ?? ROUTE_TIMEOUT_MS),
    });
    if (!res.ok) {
      console.error(`${what}: ${opts.model} answered HTTP ${res.status} in ${Date.now() - started}ms`);
      return undefined;
    }
    const { answers } = (await res.json()) as { answers?: Record<string, { noul?: unknown }> };
    if (!answers) return undefined;
    return Object.fromEntries(
      Object.keys(questions).map((k) => {
        const p = answers[k]?.noul;
        return [k, typeof p === 'number' ? p : undefined];
      }),
    );
  } catch (err) {
    console.error(`${what}: no answer in ${Date.now() - started}ms (${(err as Error).name})`);
    return undefined;
  }
}

// A person's post wakes a runner-up too only if it scores at least SECOND_MIN and within SECOND_GAP of the top.
const SECOND_MIN = 0.8;
const SECOND_GAP = 0.1;

const ACK = 'Is this message only a status update, acknowledgement or thanks that needs no reply from anyone?';
const LIGHT =
  'Is answering this message light work: a quick answer, a lookup, a short reply or a simple single step, with no coding, planning, multi-step tool work or careful writing?';

/**
 * A router on Gemini's Decisions API (gemini-decision-1, AI Studio key, no output tokens): one yes/no question per
 * agent in one request. A person's post wakes the likeliest agent, plus the runner-up only when it scores >= 0.8 and
 * within 0.1 of the top. An agent's post wakes every agent with P(yes) >= `agentThreshold`. An agent's message also
 * gets `ack`: a plain update or thanks (P >= `ackThreshold`) wakes nobody.
 * With model routing on (`withTier`), the same request also asks `light`: the turn runs light only when
 * P >= `lightThreshold` (a high bar; a missing score is heavy).
 */
export function decisionsRouter(
  opts: DecisionsOpts & { agentThreshold?: number; ackThreshold?: number; lightThreshold?: number; withTier?: () => Promise<boolean> },
): Route {
  return async (text, candidates, from, recent) => {
    const started = Date.now();
    // Keys must match [A-Za-z0-9_-]{1,64}; agent ids may not, so ask by position.
    const questions: Record<string, string> = Object.fromEntries(candidates.map((c, i) => [`a${i}`, `Should ${c.name} (id ${c.id}) answer this message?`]));
    if (from?.agent) questions.ack = ACK;
    const withTier = opts.withTier ? await opts.withTier().catch(() => false) : false;
    if (withTier) questions.light = LIGHT;
    const p = await decide(opts, decisionsInput(text, candidates, from, recent), questions, 'channel route');
    if (!p) return undefined;
    const scores = candidates.map((_, i) => p[`a${i}`]);
    if (from?.agent && (p.ack ?? 0) >= (opts.ackThreshold ?? 0.7)) {
      logPick(opts.model, [], candidates, started, from, scores, p.ack, withTier ? (p.light ?? null) : undefined);
      return [];
    }
    let picked: string[];
    if (from?.agent) picked = candidates.filter((_, i) => (scores[i] ?? 0) >= (opts.agentThreshold ?? 0.5)).map((c) => c.id);
    else {
      // A person's post wakes one agent: the likeliest, even below 0.5, so a person is never left unheard. A runner-up
      // also wakes only when it's nearly as sure and sure in itself (two for the same thing repeat each other).
      const ranked = candidates.map((c, i) => ({ id: c.id, s: scores[i] })).filter((r): r is { id: string; s: number } => r.s !== undefined).sort((a, b) => b.s - a.s);
      const [top, next] = ranked;
      picked = top ? [top.id] : [];
      if (top && next && next.s >= SECOND_MIN && top.s - next.s <= SECOND_GAP) picked.push(next.id);
    }
    logPick(opts.model, picked, candidates, started, from, scores, p.ack, withTier ? (p.light ?? null) : undefined);
    const out: Picked = picked;
    if (withTier) out.tier = (p.light ?? 0) >= (opts.lightThreshold ?? 0.8) ? 'light' : 'heavy';
    return out;
  };
}

/** `recent` is read only when model routing is on. */
export type TierOf = (text: string, recent?: () => Promise<{ name: string; text: string }[]>) => Promise<'light' | 'heavy' | undefined>;

/**
 * The tier alone, for turns that skip the router (a DM, an @mention): one Decisions question, `light`. Undefined with
 * model routing off; heavy when the call fails or P < `lightThreshold`.
 */
export function decisionsTier(opts: DecisionsOpts & { lightThreshold?: number; withTier: () => Promise<boolean> }): TierOf {
  return async (text, recent) => {
    if (!(await opts.withTier().catch(() => false))) return undefined;
    const started = Date.now();
    const p = await decide(opts, [...recentLines(await recent?.()), `Message: ${text.slice(0, 2000)}`].join('\n'), { light: LIGHT }, 'tier');
    const tier = (p?.light ?? 0) >= (opts.lightThreshold ?? 0.8) ? 'light' : 'heavy';
    console.log(`tier (${opts.model}): ${tier} (light ${p?.light?.toFixed(2) ?? '?'}) in ${Date.now() - started}ms`);
    return tier;
  };
}
