import { describe, expect, it } from 'vitest';
import { decisionsRouter, decisionsTier } from '../src/chat/router.js';

describe('decisionsRouter', () => {
  it("wakes every agent it answers yes for on an agent's post, and everyone when it fails", async () => {
    let body: { model: string; input: string; questions: Record<string, { type: string }> } | undefined;
    let next = () => new Response(JSON.stringify({ answers: { a0: { type: 'noul', noul: 0.9 }, a1: { type: 'noul', noul: 0.1 }, a2: { type: 'noul', noul: 0.7 } } }));
    const fetchImpl = (async (_u: string, init: RequestInit) => {
      body = JSON.parse(String(init.body));
      return next();
    }) as unknown as typeof fetch;
    const route = decisionsRouter({ apiKey: 'k', model: 'gemini-decision-1', fetchImpl });
    const cands = ['a', 'b', 'c'].map((id) => ({ id, name: id.toUpperCase() }));
    expect(await route('plan and ship it', cands, { name: 'D', agent: true })).toEqual(['a', 'c']);
    expect(body!.model).toBe('gemini-decision-1');
    expect(Object.values(body!.questions).map((q) => q.type)).toEqual(['noul', 'noul', 'noul', 'noul']); // + the ack question
    expect(body!.input).toContain('Message: plan and ship it');
    next = () => new Response('{"error":{"code":"safety"}}', { status: 400 });
    expect(await route('hi', cands)).toBeUndefined();
  });

  it("gives a person's post to the likeliest agent when none passes, and an agent's to nobody", async () => {
    const fetchImpl = (async () => new Response(JSON.stringify({ answers: { a0: { noul: 0.2 }, a1: { noul: 0.4 } } }))) as unknown as typeof fetch;
    const route = decisionsRouter({ apiKey: 'k', model: 'gemini-decision-1', fetchImpl });
    const cands = ['a', 'b'].map((id) => ({ id, name: id.toUpperCase() }));
    expect(await route('can someone look?', cands, { name: 'Pat', agent: false })).toEqual(['b']);
    expect(await route('done, thanks', cands, { name: 'A', agent: true })).toEqual([]);
  });

  it("uses agentThreshold for an agent's post", async () => {
    const fetchImpl = (async () => new Response(JSON.stringify({ answers: { a0: { noul: 0.6 }, a1: { noul: 0.4 } } }))) as unknown as typeof fetch;
    const route = decisionsRouter({ apiKey: 'k', model: 'gemini-decision-1', fetchImpl, agentThreshold: 0.7 });
    const cands = ['a', 'b'].map((id) => ({ id, name: id.toUpperCase() }));
    expect(await route('can you check?', cands, { name: 'C', agent: true })).toEqual([]);
  });

  it("skips an agent's plain update (ack) and never asks it for a person's post", async () => {
    let body: { questions: Record<string, unknown> } | undefined;
    let ack = 0.9;
    const fetchImpl = (async (_u: string, init: RequestInit) => {
      body = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ answers: { a0: { noul: 0.8 }, a1: { noul: 0.1 }, ack: { noul: ack } } }));
    }) as unknown as typeof fetch;
    const route = decisionsRouter({ apiKey: 'k', model: 'gemini-decision-1', fetchImpl });
    const cands = ['a', 'b'].map((id) => ({ id, name: id.toUpperCase() }));
    expect(await route('deployed, all green', cands, { name: 'B', agent: true })).toEqual([]);
    expect(Object.keys(body!.questions)).toEqual(['a0', 'a1', 'ack']);
    ack = 0.3;
    expect(await route('A, can you review?', cands, { name: 'B', agent: true })).toEqual(['a']);
    expect(await route('thanks', cands, { name: 'Pat', agent: false })).toEqual(['a']);
    expect(Object.keys(body!.questions)).toEqual(['a0', 'a1']);
  });

  it("wakes one agent for a person's post, and a runner-up only when it's close and high", async () => {
    let answers: Record<string, number> = {};
    const fetchImpl = (async () => new Response(JSON.stringify({ answers: Object.fromEntries(Object.entries(answers).map(([k, v]) => [k, { noul: v }])) }))) as unknown as typeof fetch;
    const route = decisionsRouter({ apiKey: 'k', model: 'gemini-decision-1', fetchImpl });
    const cands = ['a', 'b', 'c'].map((id) => ({ id, name: id.toUpperCase() }));
    const pat = { name: 'Pat', agent: false };
    answers = { a0: 0.7, a1: 0.9, a2: 0.6 }; // two used to pass 0.5: now only the top
    expect(await route('how should cloud agents work?', cands, pat)).toEqual(['b']);
    answers = { a0: 0.95, a1: 0.9, a2: 0.88 }; // close and high: top two, never three
    expect(await route('review and deploy this', cands, pat)).toEqual(['a', 'b']);
    answers = { a0: 0.75, a1: 0.8, a2: 0.1 }; // close but the runner-up isn't high enough
    expect(await route('anyone?', cands, pat)).toEqual(['b']);
    answers = { a0: 0.99, a1: 0.85, a2: 0.1 }; // high but not close
    expect(await route('anyone?', cands, pat)).toEqual(['a']);
  });

  it('asks light only with model routing on, and runs light only at P >= 0.8', async () => {
    let body: { questions: Record<string, unknown> } | undefined;
    let light: number | undefined = 0.9;
    const fetchImpl = (async (_u: string, init: RequestInit) => {
      body = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ answers: { a0: { noul: 0.8 }, a1: { noul: 0.1 }, ...(light === undefined ? {} : { light: { noul: light } }) } }));
    }) as unknown as typeof fetch;
    const cands = ['a', 'b'].map((id) => ({ id, name: id.toUpperCase() }));
    const pat = { name: 'Pat', agent: false };

    const off = await decisionsRouter({ apiKey: 'k', model: 'gemini-decision-1', fetchImpl, withTier: async () => false })('capital of France?', cands, pat);
    expect(Object.keys(body!.questions)).toEqual(['a0', 'a1']);
    expect(off).toEqual(['a']);
    expect(off!.tier).toBeUndefined();

    const route = decisionsRouter({ apiKey: 'k', model: 'gemini-decision-1', fetchImpl, withTier: async () => true });
    const picked = await route('capital of France?', cands, pat);
    expect(Object.keys(body!.questions)).toEqual(['a0', 'a1', 'light']);
    expect([...picked!]).toEqual(['a']);
    expect(picked!.tier).toBe('light');
    light = 0.6;
    expect((await route('plan the migration', cands, pat))!.tier).toBe('heavy');
    light = undefined;
    expect((await route('plan the migration', cands, pat))!.tier).toBe('heavy');
  });
});

describe('decisionsTier', () => {
  it('scores light only with model routing on, light at P >= 0.8, heavy otherwise', async () => {
    let on = false;
    let light: number | undefined = 0.9;
    let asked: string[] = [];
    const fetchImpl = (async (_u: string, init: RequestInit) => {
      asked = Object.keys(JSON.parse(init.body as string).questions);
      return new Response(JSON.stringify({ answers: light === undefined ? {} : { light: { noul: light } } }));
    }) as unknown as typeof fetch;
    const tierOf = decisionsTier({ apiKey: 'k', model: 'gemini-decision-1', fetchImpl, withTier: async () => on });
    expect(await tierOf('thanks!')).toBeUndefined();
    on = true;
    expect(await tierOf('thanks!', async () => [{ name: 'Pat', text: 'done?' }])).toBe('light');
    expect(asked).toEqual(['light']);
    light = 0.6;
    expect(await tierOf('plan the migration')).toBe('heavy');
    light = undefined;
    expect(await tierOf('plan the migration')).toBe('heavy');
  });
});
