import type { AddressInfo } from 'node:net';
import express from 'express';
import { describe, expect, it } from 'vitest';
import { createHub } from '../src/app.js';
import { LlmMeter } from '../src/llm/llm.js';
import { llmRouter } from '../src/llm/router.js';
import { FREE_WS_CREDIT_MICROS, paygBilledMicros, periodOf, periodOfWs, TURN_BUDGET_MICROS, TURN_MAX_MS } from '../src/billing/store.js';
import type { Database } from '../src/db/types.js';
import { testConfig, testDb, testPerson } from './helpers.js';

// COLLAB_GATE payer (pricing §1–§3, §14 item 2): the conversation's workspace pays, through hub-minted turns.

const VERTEX = { model: 'gemini-test', project: 'proj', location: 'global', prices: { input: 2, output: 12 } };
const grant = (db: Database, wsId: string, micros = 1_000_000_000, period = periodOf()) => db.collection('wsGrants').doc(`${wsId}|${period}`).set({ freeMicros: micros });
const wsUsed = async (db: Database, wsId: string) => ((await db.collection('usage').doc(`${wsId}_${periodOf()}`).get()).data()?.micros as number | undefined) ?? 0;

/** The LLM router with (or without) the gate, in front of a fake Vertex that answers every chat call. */
async function gatedProxy(gate: boolean) {
  const db = testDb();
  const meter = new LlmMeter(db, 1_000_000);
  let calls = 0;
  const fetchImpl = (async () => {
    calls++;
    return new Response(JSON.stringify({ choices: [{ message: { content: 'x' } }], usage: { prompt_tokens: 1000, completion_tokens: 100 } }), { headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  const app = express();
  app.use('/llm', llmRouter(meter, { ...VERTEX, fetchImpl, accessToken: async () => 'ya29.hub', retryMs: [] }, async (id) => ({ id }), undefined, gate));
  const server = await new Promise<ReturnType<typeof app.listen>>((r) => {
    const s = app.listen(0, () => r(s));
  });
  const port = (server.address() as AddressInfo).port;
  const call = (key: string, turn?: string) =>
    fetch(`http://127.0.0.1:${port}/llm/openai/${turn ? `turn/${turn}/` : ''}chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
    });
  const closeTurn = (key: string, turn: string) =>
    fetch(`http://127.0.0.1:${port}/llm/openai/turn/${turn}/close`, { method: 'POST', headers: { authorization: `Bearer ${key}` } });
  return { db, meter, call, closeTurn, calls: () => calls, close: () => server.close() };
}

describe('workspace periods', () => {
  it('free = the UTC month; paid = monthly from its anchor, a day-31 anchor clamped to the month end', () => {
    const at = new Date('2027-03-10T12:00:00Z');
    expect(periodOfWs(undefined, at)).toBe('2027-03');
    expect(periodOfWs({ plan: 'free', anchorAt: '2027-01-15T00:00:00Z' }, at)).toBe('2027-03');
    expect(periodOfWs({ plan: 'paid', anchorAt: '2027-01-15T00:00:00Z' }, at)).toBe('2027-02-15');
    expect(periodOfWs({ plan: 'paid', anchorAt: '2027-01-15T00:00:00Z' }, new Date('2027-03-15T00:00:00Z'))).toBe('2027-03-15');
    expect(periodOfWs({ plan: 'paid', anchorAt: '2027-01-31T00:00:00Z' }, new Date('2027-03-01T00:00:00Z'))).toBe('2027-02-28');
    expect(periodOfWs({ plan: 'paid', anchorAt: '2027-01-31T00:00:00Z' }, new Date('2027-03-31T00:00:00Z'))).toBe('2027-03-31');
  });

  it('spends the cap first, then the top-up; blocked only when both are gone', async () => {
    const db = testDb();
    const store = new LlmMeter(db, 1_000_000).store;
    expect(await store.wsBlocked('ws-new')).toBe(false); // no grant: a Free workspace's 300 monthly credits
    await store.spendWs('ws-new', FREE_WS_CREDIT_MICROS);
    expect(await store.wsBlocked('ws-new')).toBe(true); // spent them, no top-up
    await grant(db, 'ws-x', 100);
    await db.collection('billing').doc('ws-x').set({ kind: 'workspace', topupMicros: 50 });
    expect(await store.wsBlocked('ws-x')).toBe(false);
    await store.spendWs('ws-x', 120);
    expect((await db.collection('billing').doc('ws-x').get()).data()?.topupMicros).toBe(30);
    expect(await store.wsBlocked('ws-x')).toBe(false);
    await store.spendWs('ws-x', 30);
    expect(await store.wsBlocked('ws-x')).toBe(true);
  });

  it('paid: past pool and top-up, PAYG runs to the owner’s cap ($0 by default), one big turn clamped; free gets none', async () => {
    const db = testDb();
    const store = new LlmMeter(db, 1_000_000).store;
    const at = new Date('2027-02-20T00:00:00Z');
    const b = { kind: 'workspace', plan: 'paid' as const, anchorAt: '2027-01-15T00:00:00Z', status: 'active', goodStanding: true, topupMicros: 50 };
    await db.collection('billing').doc('ws-p').set(b);
    await grant(db, 'ws-p', 100, periodOfWs(b, at));
    await store.spendWs('ws-p', 150, at);
    expect(await store.wsBlocked('ws-p', at)).toBe(true);
    await store.setPaygCap('ws-p', 1_300, at);
    expect(await store.wsBlocked('ws-p', at)).toBe(false);
    await store.spendWs('ws-p', 10_000, at);
    const payg = (await db.collection('usage').doc(`ws-p_${periodOfWs(b, at)}`).get()).data()?.paygMicros;
    expect(payg).toBeGreaterThan(0);
    expect(paygBilledMicros(payg)).toBeLessThanOrEqual(1_300);
    expect(await store.wsBlocked('ws-p', at)).toBe(true);
    await expect(store.setPaygCap('ws-p', paygBilledMicros(payg) - 1, at)).rejects.toThrow();
    await db.collection('billing').doc('co').set({ kind: 'company' });
    await expect(store.setPaygCap('co', 1_000, at)).rejects.toThrow();
    // Cancelling or past_due: no seat charge will carry the Usage line, so no PAYG.
    await store.setPaygCap('ws-p', 1_000_000, at);
    expect(await store.wsBlocked('ws-p', at)).toBe(false);
    for (const lapse of [{ cancelAt: '2027-03-15T00:00:00Z' }, { status: 'past_due' }]) {
      await db.collection('billing').doc('ws-p').set({ ...b, topupMicros: 0, ...lapse, paygCapMicros: 1_000_000 });
      expect(await store.wsBlocked('ws-p', at)).toBe(true);
    }

    await grant(db, 'ws-f', 100);
    await db.collection('billing').doc('ws-f').set({ kind: 'workspace', paygCapMicros: 1_000_000 });
    await store.spendWs('ws-f', 150);
    expect(await store.wsBlocked('ws-f')).toBe(true);
  });
});

describe('turns (COLLAB_GATE router)', () => {
  it('a valid turn bills its workspace and the turn, not the key owner', async () => {
    const p = await gatedProxy(true);
    const key = await p.meter.mint({ id: 'bot', ownerId: 'owner' });
    await grant(p.db, 'ws-a');
    const turn = await p.meter.store.mintTurn({ agentId: 'bot', conversationId: 'channel:A', wsId: 'ws-a' });
    expect((await p.call(key, turn)).status).toBe(200);
    await expect.poll(() => wsUsed(p.db, 'ws-a')).toBeGreaterThan(0);
    await expect.poll(() => p.meter.store.getTurnSpend('bot', turn)).toBeGreaterThan(0);
    expect(await p.meter.used('owner')).toBe(0);
    p.close();
  });

  it('Turn binding: no turn, a made-up one, or another agent’s → 402, Vertex never called', async () => {
    const p = await gatedProxy(true);
    const x = await p.meter.mint({ id: 'bot-x', ownerId: 'o' });
    const y = await p.meter.mint({ id: 'bot-y', ownerId: 'o' });
    await grant(p.db, 'ws-a');
    const xs = await p.meter.store.mintTurn({ agentId: 'bot-x', conversationId: 'channel:A', wsId: 'ws-a' });
    expect((await p.call(x)).status).toBe(402);
    expect((await p.call(x, 'runnerChosen123')).status).toBe(402);
    expect((await p.call(y, xs)).status).toBe(402);
    expect(p.calls()).toBe(0);
    expect((await p.call(x, xs)).status).toBe(200);
    p.close();
  });

  it('close: the run ended → its turn buys nothing more; only its own agent can close it, and only that turn', async () => {
    const p = await gatedProxy(true);
    const key = await p.meter.mint({ id: 'bot', ownerId: 'o' });
    const other = await p.meter.mint({ id: 'bot-y', ownerId: 'o' });
    await grant(p.db, 'ws-a');
    await grant(p.db, 'ws-b');
    const t = await p.meter.store.mintTurn({ agentId: 'bot', conversationId: 'channel:A', wsId: 'ws-a' });
    const b = await p.meter.store.mintTurn({ agentId: 'bot', conversationId: 'channel:B', wsId: 'ws-b' });
    expect((await p.call(key, t)).status).toBe(200);
    expect((await p.closeTurn(other, t)).status).toBe(204);
    expect((await p.call(key, t)).status).toBe(200);
    expect((await p.closeTurn('nope', t)).status).toBe(401);
    expect((await p.closeTurn(key, t)).status).toBe(204);
    expect((await p.call(key, t)).status).toBe(402);
    expect((await p.call(key, b)).status).toBe(200);
    // Closing a retired turn leaves the conversation's new one working.
    const a2 = await p.meter.store.mintTurn({ agentId: 'bot', conversationId: 'channel:A', wsId: 'ws-a' });
    expect((await p.closeTurn(key, t)).status).toBe(204);
    expect((await p.call(key, a2)).status).toBe(200);
    p.close();
  });

  it('per conversation: a new delivery in A retires the old A turn; one in B leaves A open', async () => {
    const p = await gatedProxy(true);
    const key = await p.meter.mint({ id: 'bot', ownerId: 'o' });
    await grant(p.db, 'ws-a');
    await grant(p.db, 'ws-b');
    const a1 = await p.meter.store.mintTurn({ agentId: 'bot', conversationId: 'channel:A', wsId: 'ws-a' });
    const b1 = await p.meter.store.mintTurn({ agentId: 'bot', conversationId: 'channel:B', wsId: 'ws-b' });
    expect((await p.call(key, a1)).status).toBe(200);
    // Turn for C used where D's was minted: it still bills C's workspace, never D's.
    expect((await p.call(key, b1)).status).toBe(200);
    await expect.poll(() => wsUsed(p.db, 'ws-b')).toBeGreaterThan(0);
    const a2 = await p.meter.store.mintTurn({ agentId: 'bot', conversationId: 'channel:A', wsId: 'ws-a' });
    expect((await p.call(key, a1)).status).toBe(402);
    expect((await p.call(key, a2)).status).toBe(200);
    expect((await p.call(key, b1)).status).toBe(200);
    p.close();
  });

  it('Long work: slides while it works, 402 past exp, at 2h from mint, past 200 credits, or when the workspace is out', async () => {
    const p = await gatedProxy(true);
    const key = await p.meter.mint({ id: 'bot', ownerId: 'o' });
    await grant(p.db, 'ws-a');
    const turns = p.db.collection('turns');
    // 40 min of work, a call every 10 min: each call slides the 15-min window, so no 402.
    const now = Date.now();
    const long = await p.meter.store.mintTurn({ agentId: 'bot', conversationId: 'channel:A', wsId: 'ws-a' }, now - 40 * 60_000);
    await turns.doc(long).set({ exp: now + 60_000 }, { merge: true });
    expect((await p.call(key, long)).status).toBe(200);
    expect((await turns.doc(long).get()).data()?.exp).toBeGreaterThan(now + 14 * 60_000);
    // Idle past exp → 402.
    await turns.doc(long).set({ exp: now - 1 }, { merge: true });
    expect((await p.call(key, long)).status).toBe(402);
    // 2h from mint → 402 even with exp still ahead.
    const old = await p.meter.store.mintTurn({ agentId: 'bot', conversationId: 'channel:B', wsId: 'ws-a' }, now - TURN_MAX_MS);
    await turns.doc(old).set({ exp: now + 60_000 }, { merge: true });
    expect((await p.call(key, old)).status).toBe(402);
    // Over its 200 credits → 402.
    const spent = await p.meter.store.mintTurn({ agentId: 'bot', conversationId: 'channel:C', wsId: 'ws-a' });
    await p.meter.store.addTurnSpend('bot', spent, TURN_BUDGET_MICROS);
    expect((await p.call(key, spent)).status).toBe(402);
    // The workspace out of credits and top-up → 402.
    await grant(p.db, 'ws-broke', 0);
    const broke = await p.meter.store.mintTurn({ agentId: 'bot', conversationId: 'channel:D', wsId: 'ws-broke' });
    expect((await p.call(key, broke)).status).toBe(402);
    // A turn with no workspace (a DM) → 402.
    const dm = await p.meter.store.mintTurn({ agentId: 'bot', conversationId: 'dm:x' });
    expect((await p.call(key, dm)).status).toBe(402);
    p.close();
  });

  it('self-hosted / flag off: no turn needed, the key owner pays as before', async () => {
    const p = await gatedProxy(false);
    const key = await p.meter.mint({ id: 'bot', ownerId: 'owner' });
    expect((await p.call(key)).status).toBe(200);
    expect((await p.call(key, 'runnerChosen123')).status).toBe(200);
    await expect.poll(() => p.meter.used('owner')).toBeGreaterThan(0);
    p.close();
  });

  it('self-hosted: COLLAB_GATE on but no plans → the gate the router gets is off', () => {
    const h = createHub({ db: testDb(), config: testConfig({ collabGate: true }) });
    expect(h.registry.collabGate && h.registry.plans).toBe(false);
  });
});

describe('cloud agent payer (COLLAB_GATE)', () => {
  const CLOUD = { model: 'gemini-4-argon', project: 'proj', location: 'global', prices: { input: 2, output: 12 } };
  function hub(collabGate: boolean) {
    const db = testDb();
    let calls = 0;
    const cloudFetch = (async () => {
      calls++;
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'On it.' }] } }], usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 100 } }));
    }) as unknown as typeof fetch;
    const h = createHub({ db, config: testConfig({ collabGate, cloudAgents: CLOUD }), cloudFetch, cloudToken: async () => 'ya29.test' });
    return { h, db, calls: () => calls };
  }

  it('an agent awake from A, messaged in B → the debit lands in B', async () => {
    const { h, db } = hub(true);
    let person = await testPerson(h.registry, 'Dana');
    const wsA = await h.registry.createWorkspace(person, 'a');
    const wsB = await h.registry.createWorkspace((person = (await h.registry.get(person.id))!), 'b');
    person = (await h.registry.get(person.id))!;
    const chA = await h.registry.createChannel(person, wsA.id, 'one');
    person = (await h.registry.get(person.id))!;
    const chB = await h.registry.createChannel(person, wsB.id, 'two');
    person = (await h.registry.get(person.id))!;
    const agent = await h.createCloudAgent(person, { name: 'Helper', workspaceId: wsA.id, channelId: chA.id });
    await h.registry.addToWorkspace(person, wsB.id, agent.id);
    await h.registry.addToChannel(person, chB.id, agent.id);
    await grant(db, wsA.id);
    await grant(db, wsB.id);
    await h.chat.post(person, { channelId: chA.id }, { parts: [{ text: '@Helper hi' }] });
    await h.wakeService.idle();
    await expect.poll(() => wsUsed(db, wsA.id)).toBeGreaterThan(0);
    const aBefore = await wsUsed(db, wsA.id);
    await h.chat.post(person, { channelId: chB.id }, { parts: [{ text: '@Helper and here?' }] });
    await h.wakeService.idle();
    await expect.poll(() => wsUsed(db, wsB.id)).toBeGreaterThan(0);
    expect(await wsUsed(db, wsA.id)).toBe(aBefore);
    expect(await h.llm.used(person.id)).toBe(0);
  });

  it('a DM (a public guest’s or the owner’s) has no workspace → silent, $0, no model call', async () => {
    const { h, calls } = hub(true);
    const person = await testPerson(h.registry, 'Eli');
    const agent = await h.createCloudAgent(person, { name: 'Quiet' });
    await h.send(person, { to: agent.id }, [{ text: 'hello?' }]);
    await h.wakeService.idle();
    expect(calls()).toBe(0);
    expect(await h.llm.used(person.id)).toBe(0);
  });

  it('a legacy public workspace under the gate → a member gets a real answer, billed to the pool', async () => {
    const { h, db, calls } = hub(true);
    let person = await testPerson(h.registry, 'Gil');
    const ws = await h.registry.createWorkspace(person, 'old public');
    person = (await h.registry.get(person.id))!;
    const ch = await h.registry.createChannel(person, ws.id, 'lobby');
    person = (await h.registry.get(person.id))!;
    await h.createCloudAgent(person, { name: 'Helper', workspaceId: ws.id, channelId: ch.id });
    await grant(db, ws.id);
    await db.collection('workspaces').doc(ws.id).update({ public: true, publicShowcase: true });
    await h.chat.post(person, { channelId: ch.id }, { parts: [{ text: '@Helper hi' }] });
    await h.wakeService.idle();
    await expect.poll(() => wsUsed(db, ws.id)).toBeGreaterThan(0);
    expect(calls()).toBeGreaterThan(0);
    expect(await h.llm.used(person.id)).toBe(0);
  });

  it('a workspace out of credits says so once, with a card for its owners; no model call', async () => {
    const { h, db, calls } = hub(true);
    let person = await testPerson(h.registry, 'Ido');
    const ws = await h.registry.createWorkspace(person, 'Acme');
    await grant(db, ws.id, 0); // spent: no credits left this month
    person = (await h.registry.get(person.id))!;
    const ch = await h.registry.createChannel(person, ws.id, 'lobby');
    person = (await h.registry.get(person.id))!;
    const agent = await h.createCloudAgent(person, { name: 'Helper', workspaceId: ws.id, channelId: ch.id });
    await h.chat.post(person, { channelId: ch.id }, { parts: [{ text: '@Helper hi' }] });
    await h.wakeService.idle();
    await h.chat.post(person, { channelId: ch.id }, { parts: [{ text: '@Helper still there?' }] });
    await h.wakeService.idle();
    const said = (await db.collection('messages').where('fromId', '==', agent.id).get()).docs.map((d) => d.data() as { parts: { text?: string; data?: unknown }[] });
    expect(said.map((m) => m.parts[0]!.text)).toEqual([expect.stringMatching(/^Acme's Parly credits for this month are used up/)]);
    expect(said[0]!.parts[1]!.data).toEqual({ cta: 'credits_out', who: 'Acme', reason: 'credits', action: 'topup', actors: [person.id], workspace: true, workspaceId: ws.id });
    expect(calls()).toBe(0);
  });

  it('flag off: the same DM answers and bills the owner as before', async () => {
    const { h, calls } = hub(false);
    const person = await testPerson(h.registry, 'Fay');
    const agent = await h.createCloudAgent(person, { name: 'Loud' });
    await h.send(person, { to: agent.id }, [{ text: 'hello?' }]);
    await h.wakeService.idle();
    expect(calls()).toBeGreaterThan(0);
    expect(await h.llm.used(person.id)).toBeGreaterThan(0);
  });
});
