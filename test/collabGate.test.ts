import { describe, expect, it } from 'vitest';
import { createHub } from '../src/app.js';
import { HubError, PlanLimitError } from '../src/lib/errors.js';
import { BILLING, type BillingRecord } from '../src/lib/plans.js';
import type { Database } from '../src/db/types.js';
import { FREE_MEMBERS, FREE_SLOTS, MAX_OWNED_WORKSPACES } from '../src/registry/workspaces.js';
import { testConfig, testDb, testPerson } from './helpers.js';

const CLOUD = { model: 'gemini-4-argon', project: 'proj', location: 'global', prices: { input: 2, output: 12 } };
// "<email>|<sub>" stands in for a verified Google credential.
const verifyGoogle = async (idToken: string) => {
  const [email = '', sub = ''] = idToken.split('|');
  return { email, sub, name: email.split('@')[0]! };
};
const dbs = new WeakMap<object, Database>();
const hubWith = (collabGate: boolean, plans = true) => {
  const db = testDb();
  const hub = createHub({ db, config: testConfig({ collabGate, ...(plans ? { cloudAgents: CLOUD } : {}) }), verifyGoogle });
  dbs.set(hub, db);
  return hub;
};
type Hub = ReturnType<typeof hubWith>;
const billingOf = async (hub: Hub, id: string) => (await dbs.get(hub)!.collection(BILLING).doc(id).get()).data() as BillingRecord | undefined;

async function planLimit(p: Promise<unknown>): Promise<PlanLimitError['info']> {
  const err = await p.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(PlanLimitError);
  return (err as PlanLimitError).info;
}

describe('collaboration gate (COLLAB_GATE)', () => {
  it('off by default: Free invites people as on main', async () => {
    const hub = hubWith(false);
    expect(hub.registry.collabGate).toBe(false);
    const [owner, friend] = [await testPerson(hub.registry), await testPerson(hub.registry, 'Friend')];
    const ws = await hub.registry.createWorkspace(owner, 'mine');
    await hub.registry.inviteToWorkspace(owner, ws.id, friend.email!);
    expect((await hub.registry.get(friend.id))!.workspaces).toContain(ws.id);
    expect(await hub.registry.ownedWorkspaceUsage(owner, owner)).toMatchObject({ max: 2 });
  });

  it('Free: 6 seats, people and agents alike; live invites hold one; the 7th is refused', async () => {
    const hub = hubWith(true);
    const owner = await testPerson(hub.registry);
    const friend = await testPerson(hub.registry, 'Friend');
    const ws = await hub.registry.createWorkspace(owner, 'six');
    await hub.registry.inviteToWorkspace(owner, ws.id, friend.email!);
    for (const n of ['b1', 'b2']) await hub.registry.addToWorkspace(owner, ws.id, (await hub.registry.createBot(owner, { name: n })).agent.id);
    await hub.registry.inviteToWorkspace(owner, ws.id, 'later1@people.test');
    await hub.registry.inviteToWorkspace(owner, ws.id, 'later2@people.test');
    expect(await hub.registry.workspaceUsage((await hub.registry.workspaceDoc(ws.id))!)).toMatchObject({ count: FREE_MEMBERS, max: FREE_MEMBERS, plan: 'free' });
    expect(await planLimit(hub.registry.inviteToWorkspace(owner, ws.id, 'seventh@people.test'))).toMatchObject({ limit: 'participants', count: 6, max: 6, plan: 'free' });
    expect(await planLimit(hub.registry.addToWorkspace(owner, ws.id, (await hub.registry.createBot(owner, { name: 'b3' })).agent.id))).toMatchObject({ limit: 'participants', max: 6 });
  });

  it('no trial: Free people collaborate with nothing started on either account', async () => {
    const hub = hubWith(true);
    const [owner, friend] = [await testPerson(hub.registry), await testPerson(hub.registry, 'Friend')];
    const ws = await hub.registry.createWorkspace(owner, 'shared');
    await hub.registry.inviteToWorkspace(owner, ws.id, friend.email!);
    expect((await hub.registry.get(friend.id))!.workspaces).toContain(ws.id);
    for (const p of [owner, friend]) expect((await billingOf(hub, p.id)) ?? {}).not.toHaveProperty('trialStartedAt');
  });

  it(`a person holds at most ${FREE_SLOTS} free workspaces; the next create is refused`, async () => {
    const hub = hubWith(true);
    const owner = await testPerson(hub.registry);
    for (let i = 0; i < FREE_SLOTS; i++) await hub.registry.createWorkspace(owner, `w${i}`);
    expect(await planLimit(hub.registry.createWorkspace(owner, 'one too many'))).toMatchObject({ limit: 'workspaces', max: FREE_SLOTS, plan: 'free' });
  });

  it("a Team-paid workspace covers whoever joins it", async () => {
    const hub = hubWith(true);
    const [owner, friend] = [await testPerson(hub.registry), await testPerson(hub.registry, 'Friend')];
    const ws = await hub.registry.createWorkspace(owner, 'acme');
    await dbs.get(hub)!.collection(BILLING).doc(ws.id).set({ kind: 'workspace', plan: 'paid' });
    await hub.registry.inviteToWorkspace(owner, ws.id, friend.email!);
    expect((await hub.registry.get(friend.id))!.workspaces).toContain(ws.id);
  });

  it('public workspaces are off: no new showcase, no joining a legacy one, no self-join of its channels', async () => {
    const hub = hubWith(true);
    const [owner, visitor] = [await testPerson(hub.registry), await testPerson(hub.registry, 'Visitor')];
    const ws = await hub.registry.createWorkspace(owner, 'old showcase');
    const ch = await hub.registry.createChannel((await hub.registry.get(owner.id))!, ws.id, 'open');
    await expect(hub.registry.setWorkspacePublicShowcase(owner, ws.id, true)).rejects.toMatchObject({ code: 'forbidden' });
    // A workspace made public before the gate stays as it was (no migration); nobody new gets in.
    const db = dbs.get(hub)!;
    await db.collection('workspaces').doc(ws.id).update({ public: true, publicShowcase: true });
    await db.collection('channels').doc(ch.id).update({ publicFromSeq: 0 });
    await expect(hub.registry.joinPublicWorkspace(visitor, ws.id)).rejects.toMatchObject({ code: 'forbidden' });
    await expect(hub.registry.joinChannel(visitor, ch.id)).rejects.toBeInstanceOf(HubError);
    expect((await hub.registry.get(visitor.id))!.workspaces ?? []).not.toContain(ws.id);
    // Turning it off still works.
    await hub.registry.setWorkspacePublicShowcase(owner, ws.id, false);
  });

  it('hubs without plans (self-hosted) have no gate', async () => {
    const hub = hubWith(true, false);
    const [owner, friend] = [await testPerson(hub.registry), await testPerson(hub.registry, 'Friend')];
    const ws = await hub.registry.createWorkspace(owner, 'mine');
    await hub.registry.inviteToWorkspace(owner, ws.id, friend.email!);
    expect((await hub.registry.get(friend.id))!.workspaces).toContain(ws.id);
  });

  it('fair use: at most 100 owned workspaces on any plan, a "ask us" refusal and no upgrade offer', async () => {
    const hub = hubWith(true);
    const owner = await testPerson(hub.registry);
    // Free slots (2 a month) stop creates long before 100; paid or taken-in workspaces get there, so seed them unchecked.
    for (let i = 0; i < MAX_OWNED_WORKSPACES; i++) await hub.registry.createWorkspace(owner, `w${i}`, { unchecked: true });
    const err = await hub.registry.createWorkspace(owner, 'one more').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HubError);
    expect(err).not.toBeInstanceOf(PlanLimitError);
    expect((err as HubError).message).toBe(`You own ${MAX_OWNED_WORKSPACES} workspaces, the most one person can have. Archive one you don't use, or ask us for more.`);
  }, 60_000);
});
