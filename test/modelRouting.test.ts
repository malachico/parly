import { describe, expect, it, vi } from 'vitest';
import { createHub } from '../src/app.js';
import { vertexRouter } from '../src/chat/router.js';
import { threadKey } from '../src/chat/chat.js';
import { HEAVY_MODEL, LIGHT_MODEL, MODEL_PRICES, pricesFor } from '../src/lib/llmCost.js';
import { AI_MARKUP } from '../src/billing/store.js';
import type { Database } from '../src/db/types.js';
import { testConfig, testDb, testPerson } from './helpers.js';

const CLOUD = { model: 'gemini-4-argon', project: 'proj', location: 'global', prices: { input: 2, output: 12 } };

/**
 * A hub whose fake Gemini answers per model: `light` decides what flash-lite does (an answer, an empty reply, an HTTP
 * error), everything else answers. Records the model of every call.
 */
function routedHub(light: () => Response | 'answer' = () => 'answer', cloud: typeof CLOUD & { maxRounds?: number; thinkingLevel?: 'low' } = CLOUD) {
  const models: string[] = [];
  const configs: unknown[] = [];
  const ok = (text: string) => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }], usageMetadata: { promptTokenCount: 10_000, candidatesTokenCount: 0 } }));
  const cloudFetch = (async (url: string, init?: RequestInit) => {
    const model = /models\/([^:]+):/.exec(url)![1]!;
    models.push(model);
    configs.push(JSON.parse(String(init?.body ?? '{}')).generationConfig);
    if (model === LIGHT_MODEL) {
      const r = light();
      return r === 'answer' ? ok(`light says hi`) : r;
    }
    return ok(`${model} says hi`);
  }) as typeof fetch;
  const db = testDb();
  const hub = createHub({ db, config: testConfig({ cloudAgents: cloud }), cloudFetch, cloudToken: async () => 'ya29.test' });
  return { hub, db, models, configs };
}

/** The meter rows for an agent: model, tier and spend. */
async function rows(db: Database, agentId: string) {
  return (await db.collection('agentUsage').where('agentId', '==', agentId).get()).docs.map((d) => d.data() as Record<string, unknown>);
}

async function teamOfTwo(hub: ReturnType<typeof createHub>) {
  let person = await testPerson(hub.registry, 'Ori');
  const ws = await hub.registry.createWorkspace(person, 'routing-co');
  person = (await hub.registry.get(person.id))!;
  const team = await hub.registry.createChannel(person, ws.id, 'team');
  person = (await hub.registry.get(person.id))!;
  const scout = await hub.createCloudAgent(person, { name: 'Scout', workspaceId: ws.id });
  const helper = await hub.createCloudAgent(person, { name: 'Helper', workspaceId: ws.id });
  for (const a of [scout, helper]) await hub.registry.addToChannel(person, team.id, a.id);
  return { person: (await hub.registry.get(person.id))!, ws, team, scout, helper };
}

/** A channel post the router gives to Scout, judged `tier`. */
async function routedPost(hub: ReturnType<typeof createHub>, t: Awaited<ReturnType<typeof teamOfTwo>>, tier: 'light' | 'heavy') {
  hub.chat.route = async () => Object.assign([t.scout.id], { tier });
  const { message } = await hub.send(t.person, { channel: t.team.id }, [{ text: 'what time is it in Tokyo?' }]);
  await hub.wakeService.idle();
  return message.id;
}

/** Scout's answer in the post's thread. */
async function lastFrom(hub: ReturnType<typeof createHub>, t: Awaited<ReturnType<typeof teamOfTwo>>, postId: string) {
  const page = await hub.chat.page(t.person, threadKey(t.team.id, postId), 10);
  return page.messages.filter((m) => m.fromId === t.scout.id).at(-1)?.parts[0]?.text;
}

describe('model routing', () => {
  it('flag off: one model (CLOUD_AGENT_MODEL) at its prices, whatever the router says, and no model or tier on the meter', async () => {
    const { hub, db, models } = routedHub();
    const t = await teamOfTwo(hub);
    await routedPost(hub, t, 'light');
    expect(models).toEqual(['gemini-4-argon']);
    const [row] = await rows(db, t.scout.id);
    // 10k tokens in at $2/M (2 micros a token), marked up.
    expect(row).toMatchObject({ micros: 20_000 * AI_MARKUP });
    expect(row).not.toHaveProperty('model');
    expect(row).not.toHaveProperty('tier');
  });

  it('flag on: a channel post the router calls light runs on flash-lite, billed at its price, with model and tier on the meter', async () => {
    const { hub, db, models } = routedHub();
    await hub.flags.set('model-routing', true);
    const t = await teamOfTwo(hub);
    const post = await routedPost(hub, t, 'light');
    expect(models).toEqual([LIGHT_MODEL]);
    expect(await lastFrom(hub, t, post)).toBe('light says hi');
    expect(await rows(db, t.scout.id)).toMatchObject([{ model: LIGHT_MODEL, tier: 'light', lightCalls: 1, micros: 1_000 * AI_MARKUP }]);
  });

  it('a light text answer on the last round stands: no step-cap escalation, billed light', async () => {
    // maxRounds 1: the first round is the last, where the model must answer in text.
    const { hub, db, models, configs } = routedHub(undefined, { ...CLOUD, maxRounds: 1, thinkingLevel: 'low' });
    await hub.flags.set('model-routing', true);
    const t = await teamOfTwo(hub);
    const post = await routedPost(hub, t, 'light');
    expect(models).toEqual([LIGHT_MODEL]);
    expect(await lastFrom(hub, t, post)).toBe('light says hi');
    expect(await rows(db, t.scout.id)).toMatchObject([{ model: LIGHT_MODEL, tier: 'light', lightCalls: 1 }]);
    // Thinking config goes to hydrogen only.
    expect(configs).toEqual([undefined]);
  });

  it('flag on: heavy posts, and DMs and @mentions with no tier score, run on hydrogen', async () => {
    const { hub, db, models } = routedHub();
    await hub.flags.set('model-routing', true);
    const t = await teamOfTwo(hub);
    await routedPost(hub, t, 'heavy');
    expect(models).toEqual([HEAVY_MODEL]);
    expect(await rows(db, t.scout.id)).toMatchObject([{ model: HEAVY_MODEL, tier: 'heavy', heavyCalls: 1, micros: 15_000 * AI_MARKUP }]);
    // A mention: the router doesn't run, and with no tierOf there's no score.
    models.length = 0;
    await hub.send(t.person, { channel: t.team.id }, [{ text: '@Scout quick one' }]);
    await hub.wakeService.idle();
    expect(models).toEqual([HEAVY_MODEL]);
    models.length = 0;
    await hub.send(t.person, { to: t.helper.id }, [{ text: 'hi' }]);
    await hub.wakeService.idle();
    expect(models).toEqual([HEAVY_MODEL]);
  });

  it('flag on: a DM or @mention the hub scores light runs flash-lite; a client-sent meta.tier is ignored', async () => {
    const { hub, models } = routedHub();
    await hub.flags.set('model-routing', true);
    const t = await teamOfTwo(hub);
    // No score: a client saying "light" still runs heavy.
    await hub.chat.post(t.person, { dm: t.scout.id }, { parts: [{ text: 'hi' }], meta: { tier: 'light' } });
    await hub.wakeService.idle();
    expect(models).toEqual([HEAVY_MODEL]);
    hub.chat.tierOf = async () => 'light';
    models.length = 0;
    await hub.send(t.person, { to: t.scout.id }, [{ text: 'thanks!' }]);
    await hub.wakeService.idle();
    expect(models).toEqual([LIGHT_MODEL]);
    models.length = 0;
    await hub.send(t.person, { channel: t.team.id }, [{ text: '@Scout thanks!' }]);
    await hub.wakeService.idle();
    expect(models).toEqual([LIGHT_MODEL]);
  });

  it.each([
    ['an empty reply', () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '' }] } }], usageMetadata: { promptTokenCount: 10_000 } }))],
    ['an API error', () => new Response('no such model', { status: 404 })],
    ['a server error', () => new Response('overloaded', { status: 503 })],
  ])('a light turn that fails hard (%s) runs once more on hydrogen; only that attempt is billed', async (_why, fail) => {
    const warn = vi.spyOn(console, 'warn');
    const { hub, db, models } = routedHub(fail);
    await hub.flags.set('model-routing', true);
    const t = await teamOfTwo(hub);
    const post = await routedPost(hub, t, 'light');
    expect(models).toEqual([LIGHT_MODEL, HEAVY_MODEL]);
    expect(await lastFrom(hub, t, post)).toBe(`${HEAVY_MODEL} says hi`);
    expect(await rows(db, t.scout.id)).toMatchObject([{ model: HEAVY_MODEL, tier: 'heavy', heavyCalls: 1, micros: 15_000 * AI_MARKUP }]);
    expect((await rows(db, t.scout.id))[0]).not.toHaveProperty('lightCalls');
    expect(warn.mock.calls.flat().join('\n')).toMatch(/escalating gemini-3\.5-flash-lite → gemini-4-hydrogen/);
    warn.mockRestore();
  });

  it('an agent pinned to light runs flash-lite even in a DM, and never escalates; heavy pins hydrogen; auto clears it', async () => {
    const { hub, models } = routedHub(() => new Response('no such model', { status: 404 }));
    await hub.flags.set('model-routing', true);
    const t = await teamOfTwo(hub);
    expect((await hub.registry.setModelTier(t.person, t.scout.id, 'light')).modelTier).toBe('light');
    await hub.send(t.person, { to: t.scout.id }, [{ text: 'hi' }]);
    await hub.wakeService.idle();
    expect(models).toEqual([LIGHT_MODEL]);
    models.length = 0;
    await hub.registry.setModelTier(t.person, t.scout.id, 'heavy');
    await routedPost(hub, t, 'light');
    expect(models).toEqual([HEAVY_MODEL]);
    expect((await hub.registry.setModelTier(t.person, t.scout.id, 'auto')).modelTier).toBeUndefined();
    expect((await hub.registry.get(t.scout.id))!.modelTier).toBeUndefined();
    // A pin does nothing with the flag off.
    await hub.registry.setModelTier(t.person, t.scout.id, 'light');
    await hub.flags.set('model-routing', false);
    models.length = 0;
    await hub.send(t.person, { to: t.scout.id }, [{ text: 'hi again' }]);
    await hub.wakeService.idle();
    expect(models).toEqual(['gemini-4-argon']);
  });

  it("only a cloud agent's owner sets its model", async () => {
    const { hub } = routedHub();
    const t = await teamOfTwo(hub);
    const stranger = await testPerson(hub.registry, 'Stranger');
    await expect(hub.registry.setModelTier(stranger, t.scout.id, 'light')).rejects.toThrow(/owner/);
    await expect(hub.registry.setModelTier(t.person, t.person.id, 'light')).rejects.toThrow();
  });
});

describe('model prices', () => {
  it('bills a known model at its price, and an unknown one at hydrogen rates with a warning, never $0', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(pricesFor(LIGHT_MODEL)).toEqual({ input: 0.1, output: 0.4 });
    expect(pricesFor(HEAVY_MODEL)).toEqual({ input: 1.5, output: 7.5 });
    expect(warn).not.toHaveBeenCalled();
    expect(pricesFor('gemini-9-mystery')).toEqual(MODEL_PRICES[HEAVY_MODEL]);
    expect(warn.mock.calls[0]![0]).toMatch(/no price for model gemini-9-mystery/);
    warn.mockRestore();
  });
});

describe('the router with model routing', () => {
  it('asks for a tier only with the flag on; anything but "light" is heavy', async () => {
    const sent: { prompt: string; schema: unknown }[] = [];
    let answer: unknown = { agents: ['a'] };
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      sent.push({ prompt: body.contents[0].parts[0].text, schema: body.generationConfig.responseSchema });
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(answer) }] } }] }));
    }) as unknown as typeof fetch;
    let on = false;
    const route = vertexRouter({ project: 'p', location: 'global', model: 'flash', accessToken: async () => 't', fetchImpl, withTier: async () => on });
    const cands = [{ id: 'a', name: 'A' }];

    const off = await route('hi', cands);
    expect(off).toEqual(['a']);
    expect(off!.tier).toBeUndefined();
    expect(sent[0]!.prompt).not.toMatch(/tier/);
    expect(JSON.stringify(sent[0]!.schema)).not.toMatch(/tier/);

    on = true;
    answer = { agents: ['a'], tier: 'light' };
    expect((await route('hi', cands))!.tier).toBe('light');
    expect(sent[1]!.prompt).toMatch(/tier/);
    expect(JSON.stringify(sent[1]!.schema)).toMatch(/"tier"/);
    answer = { agents: ['a'], tier: 'medium' };
    expect((await route('hi', cands))!.tier).toBe('heavy');
  });
});
