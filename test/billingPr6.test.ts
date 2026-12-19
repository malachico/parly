import { describe, expect, it } from 'vitest';
import { createHub } from '../src/app.js';
import { dmKey } from '../src/chat/chat.js';
import { periodOfWs } from '../src/billing/store.js';
import type { ComputerDriver } from '../src/computers/computers.js';
import { BILLING } from '../src/lib/plans.js';
import { crew, testConfig, testDb } from './helpers.js';

// Pricing PR 6: sign-up restrictions (§11) and the computer uptime meter (§3, §15).

const VERTEX = { model: 'gemini-test', project: 'p', location: 'global', prices: { input: 2, output: 12 } };
const MIN = 60_000;

async function setup(opts: { rate?: number } = {}) {
  const db = testDb();
  const calls: string[] = [];
  const driver: ComputerDriver = {
    start: async (id) => void calls.push(`start ${id}`),
    stop: async (id) => void calls.push(`stop ${id}`),
    runAgent: async (id, spec) => void calls.push(`run ${id} ${spec.agentId}`),
  };
  const hub = createHub({ db, config: testConfig({ vertex: VERTEX, cloudAgents: VERTEX, computerCreditsPerHour: opts.rate ?? 60 }), computerDriver: driver });
  const c = await crew(hub.registry, `pr6-${Math.random().toString(36).slice(2, 8)}`, []);
  await hub.billing.setPlan(c.owner.id, { plan: 'pro' });
  // Under the gate, a computer agent is hired from a paid workspace.
  await db.collection(BILLING).doc(c.workspace.id).set({ kind: 'workspace', plan: 'paid' });
  const agent = await hub.hire(c.owner, 'Atlas', c.workspace.id);
  // The meter tests start as before: no billing workspace, and the agent shares none with its owner (so a DM mints no turn).
  await hub.registry.removeFromWorkspace(c.owner, c.workspace.id, agent.id);
  await db.collection(BILLING).doc(c.workspace.id).delete();
  const other = await hub.registry.createWorkspace(c.owner, 'second');
  const t0 = Date.now();
  // A ready computer, last active `active` (defaults to when it came up; idle stop is 30 min).
  const ready = (at = t0, active = at) => db.collection('computers').doc(c.owner.id).set({ ownerId: c.owner.id, state: 'ready', stateAt: new Date(at).toISOString(), pendingAgents: [], lastActivityAt: new Date(active).toISOString() });
  const turn = (wsId: string, at = t0, conversationId = `conv-${wsId}`) => hub.llm.store.mintTurn({ agentId: agent.id, conversationId, wsId }, at);
  const used = async (wsId: string, at = t0) => ((await db.collection('usage').doc(`${wsId}_${periodOfWs(undefined, new Date(at))}`).get()).data()?.micros as number | undefined) ?? 0;
  const sweep = (min: number) => hub.computers.sweep(new Date(t0 + min * MIN));
  return { db, hub, ...c, agent, other, calls, t0, ready, turn, used, sweep };
}

describe('sign-up restrictions (§11)', () => {
  it('refuses password sign-up on a hub with plans, allows it self-hosted', async () => {
    const input = { email: 'new@acme.dev', name: 'New', password: 'correct horse battery' };
    const gated = createHub({ db: testDb(), config: testConfig({ cloudAgents: VERTEX, passwordLogin: { setupSecret: 's'.repeat(40) } }) });
    await expect(gated.registry.signUpWithPassword(input)).rejects.toThrow(/Sign up with Google/);
    const open = createHub({ db: testDb(), config: testConfig({ passwordLogin: { setupSecret: 's'.repeat(40) } }) });
    await expect(open.registry.signUpWithPassword(input)).resolves.toBeTruthy();
  });

  it('rejects a disposable email domain under the gate only', async () => {
    const gated = createHub({ db: testDb(), config: testConfig({ cloudAgents: VERTEX }) });
    await expect(gated.registry.personFor({ sub: 'g-1', email: 'x@mailinator.com', name: 'X' })).rejects.toThrow(/permanent email/);
    await expect(gated.registry.personFor({ sub: 'g-2', email: 'x@sub.mailinator.com', name: 'X' })).rejects.toThrow(/permanent email/);
    await expect(gated.registry.personFor({ sub: 'g-3', email: 'x@acme.dev', name: 'X' })).resolves.toMatchObject({ created: true });
    await expect(gated.registry.personFor({ sub: 'g-4', email: 'x@33mail.com', name: 'X' })).resolves.toMatchObject({ created: true }); // a forwarder reaches a real inbox
    const open = createHub({ db: testDb(), config: testConfig() });
    await expect(open.registry.personFor({ sub: 'g-1', email: 'x@mailinator.com', name: 'X' })).resolves.toMatchObject({ created: true });
  });
});

describe('computer uptime meter (§3)', () => {
  it('splits each minute evenly between the workspaces of overlapping turns', async () => {
    const s = await setup();
    await s.ready();
    await s.turn(s.workspace.id);
    await s.turn(s.other.id);
    expect(await s.sweep(1)).toBe(0);
    expect(await s.used(s.workspace.id)).toBe(5_000);
    expect(await s.used(s.other.id)).toBe(5_000);
    await s.sweep(1); // the same minute again bills nothing more
    await s.sweep(2);
    expect(await s.used(s.workspace.id)).toBe(10_000);
    expect(await s.used(s.other.id)).toBe(10_000);
  });

  it('with no open turn, bills the last workspace for a 15 min grace, then sleeps', async () => {
    const s = await setup();
    await s.ready();
    await s.turn(s.other.id, s.t0 - 30 * MIN, 'older');
    const id = await s.turn(s.workspace.id);
    await s.hub.llm.store.closeTurn(id);
    expect(await s.sweep(5)).toBe(0);
    expect(await s.sweep(14)).toBe(0);
    expect(await s.used(s.workspace.id)).toBe(20_000);
    expect(await s.used(s.other.id)).toBe(0);
    expect(await s.sweep(16)).toBe(1);
    expect(s.calls).toEqual([`stop ${s.owner.id}`]);
    expect(await s.used(s.workspace.id)).toBe(20_000);
  });

  it('a computer up with no turn at all sleeps 15 min after it came up', async () => {
    const s = await setup();
    await s.ready();
    expect(await s.sweep(10)).toBe(0);
    expect(await s.sweep(15)).toBe(1);
    expect(s.calls).toEqual([`stop ${s.owner.id}`]);
  });

  it('activity on the computer keeps it up past the 15 min with no turn', async () => {
    const s = await setup();
    await s.ready(s.t0, s.t0 + 10 * MIN);
    expect(await s.sweep(20)).toBe(0);
    expect(await s.sweep(25)).toBe(1);
  });

  it('a failed uptime charge is retried next sweep, once', async () => {
    const s = await setup();
    await s.ready();
    await s.turn(s.workspace.id);
    const spend = s.hub.llm.store.spendWs.bind(s.hub.llm.store);
    s.hub.llm.store.spendWs = async () => { throw new Error('db down'); };
    await s.sweep(1);
    expect(await s.used(s.workspace.id)).toBe(0);
    s.hub.llm.store.spendWs = spend;
    await s.sweep(1); // retry of minute 1, plus minute 1 again (deduped)
    expect(await s.used(s.workspace.id)).toBe(10_000);
  });

  it('retries stop at the first failure and keep the rest', async () => {
    const s = await setup();
    await s.ready();
    await s.turn(s.workspace.id);
    const spend = s.hub.llm.store.spendWs.bind(s.hub.llm.store);
    let calls = 0;
    s.hub.llm.store.spendWs = async () => { calls++; throw new Error('db down'); };
    await s.sweep(1);
    await s.sweep(2);
    calls = 0;
    await s.sweep(3); // one retry fails, so the other waits: one retry call plus minute 3
    expect(calls).toBe(2);
    s.hub.llm.store.spendWs = spend;
    await s.sweep(3);
    expect(await s.used(s.workspace.id)).toBe(30_000);
  });

  it('slideTurn after closeTurn keeps the close time', async () => {
    const s = await setup();
    const id = await s.turn(s.workspace.id);
    await s.hub.llm.store.closeTurn(id);
    const closed = (await s.db.collection('turns').doc(id).get()).data()?.exp;
    await s.hub.llm.store.slideTurn(id, s.t0 + 60 * MIN);
    expect((await s.db.collection('turns').doc(id).get()).data()?.exp).toBe(closed);
  });

  it('never wakes a computer for mail that mints no turn', async () => {
    const s = await setup();
    await s.hub.send(s.owner, { to: s.agent.id }, [{ text: 'hello' }]);
    await s.hub.wakeService.idle();
    expect(s.calls.filter((c) => c.startsWith('start'))).toEqual([]);
    // the skip is remembered: a later sweep with no new mail reads newFor once, not again in turnFor
    let reruns = 0;
    const newFor = s.hub.chat.newFor.bind(s.hub.chat);
    s.hub.chat.newFor = async (a) => (reruns++, newFor(a));
    await s.hub.wakeService.wake(s.agent.id);
    expect(reruns).toBe(1);
  });

  it('a DM whose agent left its billing workspace neither wakes the computer nor mints a turn', async () => {
    const s = await setup();
    const dm = dmKey(s.owner.id, s.agent.id);
    const { waker } = s.hub.wakeService as unknown as { waker: { fire: (a: unknown, text: string) => Promise<unknown> } };
    const agentNow = async () => (await s.hub.registry.get(s.agent.id))!;
    const turnIds = async () => {
      const agent = await agentNow();
      return (await s.hub.inboxView(agent, await s.hub.chat.newFor(agent)) as { turnId?: string }[]).map((m) => m.turnId);
    };
    await s.hub.registry.addToWorkspace(s.owner, s.workspace.id, s.agent.id);
    await s.hub.send(s.owner, { to: s.agent.id }, [{ text: 'hello' }]);
    await s.hub.wakeService.idle();
    expect(await waker.fire(await agentNow(), 'hi')).toEqual({});
    expect(await turnIds()).toEqual([expect.any(String)]);

    // The message is left unread, then one side is removed: the DM keeps its tag.
    await s.hub.registry.removeFromWorkspace(s.owner, s.workspace.id, s.agent.id);
    expect((await s.hub.chat.store.conversation(dm))?.billingWsId).toBe(s.workspace.id);
    expect(await waker.fire(await agentNow(), 'hi')).toEqual({ skipped: true });
    expect(await turnIds()).toEqual([undefined]);
  });

  it("a hosted agent's turn in a person room bills the opener's pick, not the room workspace", async () => {
    const s = await setup();
    const room = (await s.hub.rooms.create(s.owner, { goal: 'Agree', invite: 'guest@example.com', side: 'Us', bots: [s.agent.id], brief: '', billWsId: s.other.id })).room;
    await s.hub.send(s.owner, { channel: room.shared }, [{ text: 'hello' }]);
    const agent = (await s.hub.registry.get(s.agent.id))!;
    const views = (await s.hub.inboxView(agent, await s.hub.chat.newFor(agent))) as { turnId?: string }[];
    const turnId = views.find((v) => v.turnId)?.turnId;
    expect(turnId).toBeDefined();
    expect((await s.db.collection('turns').doc(turnId!).get()).data()?.wsId).toBe(s.other.id);
  });

  it('a skipped wake does not hold back a second message in the same conversation', async () => {
    const s = await setup();
    const waker = (s.hub.wakeService as unknown as { waker: { fire: (...a: unknown[]) => Promise<unknown> } }).waker;
    const fire = waker.fire.bind(waker);
    let fires = 0;
    waker.fire = async (...a) => (fires++, fire(...a));
    await s.hub.send(s.owner, { to: s.agent.id }, [{ text: 'hello' }]);
    await s.hub.wakeService.idle();
    await s.hub.wakeService.wake(s.agent.id); // a sweep with nothing new: the skip holds
    expect(fires).toBe(1);
    await s.hub.send(s.owner, { to: s.agent.id }, [{ text: 'again' }]);
    await s.hub.wakeService.idle();
    expect(fires).toBe(2);
  });

  it('a skipped wake does not hold back the next mail that mints a turn', async () => {
    const s = await setup();
    await s.hub.send(s.owner, { to: s.agent.id }, [{ text: 'hello' }]);
    await s.hub.wakeService.idle();
    const ch = await s.hub.registry.createChannel(s.owner, s.workspace.id, 'pr6-wake');
    const owner = (await s.hub.registry.get(s.owner.id))!;
    await s.hub.registry.addToWorkspace(owner, s.workspace.id, s.agent.id);
    await s.hub.registry.addToChannel(owner, ch.id, s.agent.id);
    await s.hub.send(s.owner, { channel: ch.id }, [{ text: '@Atlas look' }]);
    await s.hub.wakeService.idle();
    expect(s.calls).toContain(`start ${s.owner.id}`);
  });

  it('records nothing with COMPUTER_CREDITS_PER_HOUR unset', async () => {
    const s = await setup({ rate: 0 });
    await s.ready();
    await s.turn(s.workspace.id);
    await s.sweep(1);
    expect(await s.used(s.workspace.id)).toBe(0);
  });

});
