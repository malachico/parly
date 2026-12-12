import { describe, expect, it } from 'vitest';
import { createHub } from '../src/app.js';
import { periodOfWs } from '../src/billing/store.js';
import type { ComputerDriver } from '../src/computers/computers.js';
import { crew, testConfig, testDb } from './helpers.js';

// Pricing PR 6 (COLLAB_GATE): sign-up restrictions (§11) and the computer uptime meter (§3, §15).

const VERTEX = { model: 'gemini-test', project: 'p', location: 'global', prices: { input: 2, output: 12 } };
const MIN = 60_000;

async function setup(opts: { gate?: boolean; rate?: number } = {}) {
  const db = testDb();
  const calls: string[] = [];
  const driver: ComputerDriver = {
    start: async (id) => void calls.push(`start ${id}`),
    stop: async (id) => void calls.push(`stop ${id}`),
    runAgent: async (id, spec) => void calls.push(`run ${id} ${spec.agentId}`),
  };
  const gate = opts.gate ?? true;
  const hub = createHub({ db, config: testConfig({ vertex: VERTEX, cloudAgents: VERTEX, collabGate: gate, computerCreditsPerHour: opts.rate ?? 60 }), computerDriver: driver });
  const c = await crew(hub.registry, `pr6-${Math.random().toString(36).slice(2, 8)}`, []);
  await hub.billing.setPlan(c.owner.id, { plan: 'pro' });
  const agent = await hub.hire(c.owner, 'Atlas');
  const other = await hub.registry.createWorkspace(c.owner, 'second');
  const t0 = Date.now();
  // A ready computer, busy enough that the idle stop never fires.
  const ready = (at = t0) => db.collection('computers').doc(c.owner.id).set({ ownerId: c.owner.id, state: 'ready', stateAt: new Date(at).toISOString(), pendingAgents: [], lastActivityAt: new Date(at + 60 * MIN).toISOString() });
  const turn = (wsId: string, at = t0, conversationId = `conv-${wsId}`) => hub.llm.store.mintTurn({ agentId: agent.id, conversationId, wsId }, at);
  const used = async (wsId: string, at = t0) => ((await db.collection('usage').doc(`${wsId}_${periodOfWs(undefined, new Date(at))}`).get()).data()?.micros as number | undefined) ?? 0;
  const sweep = (min: number) => hub.computers.sweep(new Date(t0 + min * MIN));
  return { db, hub, ...c, agent, other, calls, t0, ready, turn, used, sweep };
}

describe('sign-up restrictions (§11)', () => {
  it('refuses password sign-up under the gate, allows it with the gate off', async () => {
    const input = { email: 'new@acme.dev', name: 'New', password: 'correct horse battery' };
    const gated = createHub({ db: testDb(), config: testConfig({ cloudAgents: VERTEX, collabGate: true, passwordLogin: { setupSecret: 's'.repeat(40) } }) });
    await expect(gated.registry.signUpWithPassword(input)).rejects.toThrow(/Sign up with Google/);
    const open = createHub({ db: testDb(), config: testConfig({ cloudAgents: VERTEX, passwordLogin: { setupSecret: 's'.repeat(40) } }) });
    await expect(open.registry.signUpWithPassword(input)).resolves.toBeTruthy();
  });

  it('rejects a disposable email domain under the gate only', async () => {
    const gated = createHub({ db: testDb(), config: testConfig({ cloudAgents: VERTEX, collabGate: true }) });
    await expect(gated.registry.personFor({ sub: 'g-1', email: 'x@mailinator.com', name: 'X' })).rejects.toThrow(/permanent email/);
    await expect(gated.registry.personFor({ sub: 'g-2', email: 'x@sub.mailinator.com', name: 'X' })).rejects.toThrow(/permanent email/);
    await expect(gated.registry.personFor({ sub: 'g-3', email: 'x@acme.dev', name: 'X' })).resolves.toMatchObject({ created: true });
    const open = createHub({ db: testDb(), config: testConfig({ cloudAgents: VERTEX }) });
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

  it('never wakes a computer for mail that mints no turn', async () => {
    const s = await setup();
    await s.hub.send(s.owner, { to: s.agent.id }, [{ text: 'hello' }]);
    await s.hub.wakeService.idle();
    expect(s.calls.filter((c) => c.startsWith('start'))).toEqual([]);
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

  it('gate off: nothing billed, no grace sleep, and mail still wakes the computer', async () => {
    const s = await setup({ gate: false });
    await s.ready();
    await s.turn(s.workspace.id);
    expect(await s.sweep(1)).toBe(0);
    expect(await s.sweep(20)).toBe(0);
    expect(await s.used(s.workspace.id)).toBe(0);
    expect(s.calls).toEqual([]);
    await s.db.collection('computers').doc(s.owner.id).delete();
    await s.hub.send(s.owner, { to: s.agent.id }, [{ text: 'hello' }]);
    await s.hub.wakeService.idle();
    expect(s.calls).toEqual([`start ${s.owner.id}`]);
  });
});
