import { describe, expect, it } from 'vitest';
import { createHub } from '../src/app.js';
import { HubError, PlanLimitError } from '../src/lib/errors.js';
import { MAX_OWNED_WORKSPACES } from '../src/registry/workspaces.js';
import { testConfig, testDb, testPerson } from './helpers.js';

const CLOUD = { model: 'gemini-4-argon', project: 'proj', location: 'global', prices: { input: 2, output: 12 } };
// "<email>|<sub>" stands in for a verified Google credential.
const verifyGoogle = async (idToken: string) => {
  const [email = '', sub = ''] = idToken.split('|');
  return { email, sub, name: email.split('@')[0]! };
};
const hubWith = (collabGate: boolean, plans = true) =>
  createHub({ db: testDb(), config: testConfig({ collabGate, ...(plans ? { cloudAgents: CLOUD } : {}) }), verifyGoogle });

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

  it('Free works alone: own agents and unlimited workspaces, but no other people', async () => {
    const hub = hubWith(true);
    const [owner, friend] = [await testPerson(hub.registry), await testPerson(hub.registry, 'Friend')];
    for (const name of ['a', 'b', 'c', 'd']) await hub.registry.createWorkspace(owner, name);
    expect(await hub.registry.ownedWorkspaceUsage(owner, owner)).toMatchObject({ max: null });
    const ws = await hub.registry.createWorkspace(owner, 'mine');
    const mine = (await hub.registry.createBot(owner, { name: 'Mine' })).agent;
    await hub.registry.addToWorkspace(owner, ws.id, mine.id);
    // Someone else's public (directory) agent is not collaboration.
    const listed = (await hub.registry.createBot(friend, { name: 'Listed', public: true })).agent;
    await hub.registry.addToWorkspace(owner, ws.id, listed.id);

    await expect(hub.registry.inviteToWorkspace(owner, ws.id, 'new@people.test')).rejects.toThrow(
      'Working with other people and their agents is part of Pro. Upgrade to Pro to share this workspace.',
    );
    expect(await planLimit(hub.registry.inviteToWorkspace(owner, ws.id, friend.email!))).toMatchObject({ limit: 'collaborators', plan: 'free' });
  });

  it('everyone sharing needs Pro: a Pro owner cannot pull in a Free person or their agents', async () => {
    const hub = hubWith(true);
    const [owner, friend] = [await testPerson(hub.registry), await testPerson(hub.registry, 'Friend')];
    await hub.billing.setPlan(owner.id, { plan: 'pro' });
    const ws = await hub.registry.createWorkspace(owner, 'team');
    // Inviting an email is fine; a Free existing user joining is not.
    await hub.registry.inviteToWorkspace(owner, ws.id, 'new@people.test');
    await expect(hub.registry.inviteToWorkspace(owner, ws.id, friend.email!)).rejects.toThrow(
      'Everyone in a shared workspace needs Pro, and someone here is on Free. Ask them to upgrade to Pro.',
    );
    await hub.billing.setPlan(friend.id, { plan: 'pro' });
    await hub.registry.inviteToWorkspace(owner, ws.id, friend.email!);
    const member = (await hub.registry.get(friend.id))!;
    const early = (await hub.registry.createBot(member, { name: 'Early' })).agent;
    await hub.registry.addToWorkspace(member, ws.id, early.id);

    // A downgrade removes nobody; the Free member just can't bring anyone new.
    await hub.billing.setPlan(friend.id, { plan: 'free' });
    expect((await hub.registry.get(friend.id))!.workspaces).toContain(ws.id);
    expect((await hub.registry.get(early.id))!.workspaces).toContain(ws.id);
    const late = (await hub.registry.createBot(member, { name: 'Late' })).agent;
    expect(await planLimit(hub.registry.addToWorkspace(member, ws.id, late.id))).toMatchObject({ limit: 'collaborators', plan: 'free' });
  });

  it("a Team-paid workspace covers whoever joins it", async () => {
    const hub = hubWith(true);
    const [owner, friend] = [await testPerson(hub.registry), await testPerson(hub.registry, 'Friend')];
    const ws = await hub.registry.createWorkspace(owner, 'acme');
    await hub.billing.setPlan(ws.id, { plan: 'team' });
    await hub.registry.inviteToWorkspace(owner, ws.id, friend.email!);
    expect((await hub.registry.get(friend.id))!.workspaces).toContain(ws.id);
  });

  it('a super admin adding a Free person is still refused', async () => {
    const hub = hubWith(true);
    const [owner, admin, friend] = [await testPerson(hub.registry), await testPerson(hub.registry, 'Admin'), await testPerson(hub.registry, 'Friend')];
    await hub.billing.setPlan(owner.id, { plan: 'pro' });
    await hub.billing.setPlan(admin.id, { plan: 'pro' });
    const ws = await hub.registry.createWorkspace(owner, 'team');
    await hub.registry.inviteToWorkspace(owner, ws.id, admin.email!);
    const before = process.env.SUPER_ADMIN_EMAILS;
    process.env.SUPER_ADMIN_EMAILS = admin.email;
    try {
      expect(await planLimit(hub.registry.inviteToWorkspace((await hub.registry.get(admin.id))!, ws.id, friend.email!))).toMatchObject({ limit: 'collaborators', plan: 'free' });
    } finally {
      process.env.SUPER_ADMIN_EMAILS = before;
    }
  });

  it('an invite a Free person cannot take yet stays pending until they upgrade', async () => {
    const hub = hubWith(true);
    const owner = await testPerson(hub.registry);
    await hub.billing.setPlan(owner.id, { plan: 'pro' });
    const ws = await hub.registry.createWorkspace(owner, 'team');
    await hub.registry.inviteToWorkspace(owner, ws.id, 'late@people.test');
    const first = (await hub.registry.signInWithGoogle('late@people.test|g-late')).agent;
    expect(first.workspaces ?? []).not.toContain(ws.id);
    expect((await hub.registry.listWorkspaceInvites(owner, ws.id)).map((i) => i.email)).toContain('late@people.test');

    await hub.billing.setPlan(first.id, { plan: 'pro' });
    const again = (await hub.registry.signInWithGoogle('late@people.test|g-late')).agent;
    expect(again.workspaces).toContain(ws.id);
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
    await hub.billing.setPlan(owner.id, { plan: 'pro' });
    for (let i = 0; i < MAX_OWNED_WORKSPACES; i++) await hub.registry.createWorkspace(owner, `w${i}`);
    const err = await hub.registry.createWorkspace(owner, 'one more').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HubError);
    expect(err).not.toBeInstanceOf(PlanLimitError);
    expect((err as HubError).message).toBe(`You own ${MAX_OWNED_WORKSPACES} workspaces, the most one person can have. Archive one you don't use, or ask us for more.`);
  }, 60_000);
});
