import { describe, expect, it } from 'vitest';
import { createHub } from '../src/app.js';
import { managementActor } from '../src/hub/managementActor.js';
import { PlanLimitError } from '../src/lib/errors.js';
import { FREE_MEMBERS } from '../src/registry/workspaces.js';
import { myWorkspaces } from '../src/rest/helpers.js';
import { testConfig, testDb, testPerson } from './helpers.js';

const CLOUD = { model: 'gemini-4-argon', project: 'proj', location: 'global', prices: { input: 2, output: 12 } };
// "<email>|<sub>" stands in for a verified Google credential.
const verifyGoogle = async (idToken: string) => {
  const [email = '', sub = ''] = idToken.split('|');
  return { email, sub, name: email.split('@')[0]! };
};
const billed = () => createHub({ db: testDb(), config: testConfig({ cloudAgents: CLOUD }), verifyGoogle });

async function planLimit(p: Promise<unknown>): Promise<PlanLimitError['info']> {
  const err = await p.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(PlanLimitError);
  return (err as PlanLimitError).info;
}

describe('plan limits', () => {
  it("a delegated local bot creates workspaces as its owner, under the owner's Free cap", async () => {
    const hub = billed();
    const person = await testPerson(hub.registry);
    const bot = (await hub.registry.createBot(person, { name: 'Local', follow: true })).agent;
    const { person: actor } = await managementActor(hub.registry, bot, { ownerId: person.id }, 'createWorkspace');
    expect(actor.id).toBe(person.id);
    expect((await hub.registry.createWorkspace(actor, 'a')).ownerId).toBe(person.id);
    await hub.registry.createWorkspace(actor, 'b');
    expect(await planLimit(hub.registry.createWorkspace(actor, 'c'))).toMatchObject({ limit: 'workspaces', count: 2, max: 2 });
  });

  it('Free counts only owned workspaces: joined ones never block creating or joining', async () => {
    const hub = billed();
    const person = await testPerson(hub.registry);
    const other = await testPerson(hub.registry, 'Other');
    await hub.registry.createWorkspace(person, 'mine');
    const theirs = await hub.registry.createWorkspace(other, 'theirs');
    await hub.registry.inviteToWorkspace(other, theirs.id, person.email!);
    expect((await hub.registry.get(person.id))!.workspaces).toContain(theirs.id);
    expect((await hub.registry.ownedWorkspaceUsage(person)).count).toBe(1);
    await hub.registry.createWorkspace(person, 'c');
    const third = await hub.registry.createWorkspace(other, 'third');
    await hub.registry.inviteToWorkspace(other, third.id, person.email!);
    expect((await hub.registry.get(person.id))!.workspaces).toContain(third.id);
    expect(await planLimit(hub.registry.createWorkspace(person, 'd'))).toMatchObject({ limit: 'workspaces', count: 2, max: 2 });
  });

  it('super admins and self-hosted hubs have no limits', async () => {
    const hub = billed();
    const admin = await testPerson(hub.registry, 'Admin');
    const before = process.env.SUPER_ADMIN_EMAILS;
    process.env.SUPER_ADMIN_EMAILS = admin.email;
    try {
      for (const name of ['a', 'b', 'c']) await hub.registry.createWorkspace(admin, name);
    } finally {
      process.env.SUPER_ADMIN_EMAILS = before;
    }

    const selfHosted = createHub({ db: testDb(), config: testConfig() });
    const person = await testPerson(selfHosted.registry);
    const ws = await selfHosted.registry.createWorkspace(person, 'a');
    for (const name of ['b', 'c']) await selfHosted.registry.createWorkspace(person, name);
    await selfHosted.billing.setPlan(person.id, { plan: 'free', maxParticipants: 1 });
    const bot = (await selfHosted.registry.createBot(person, { name: 'Bot' })).agent;
    await selfHosted.registry.addToWorkspace(person, ws.id, bot.id);
    expect(await selfHosted.registry.workspaceUsage(ws)).toMatchObject({ count: 2, max: null });
    expect(await selfHosted.registry.ownedWorkspaceUsage(person)).toMatchObject({ count: 3, max: null });
  });
  it('two parallel adds for the last seat: exactly one wins', async () => {
    const hub = billed();
    const owner = await testPerson(hub.registry);
    const ws = await hub.registry.createWorkspace(owner, 'team');
    for (let i = 2; i < FREE_MEMBERS; i++) await hub.registry.addToWorkspace(owner, ws.id, (await hub.registry.createBot(owner, { name: `F${i}` })).agent.id);
    const [b1, b2] = [(await hub.registry.createBot(owner, { name: 'B1' })).agent, (await hub.registry.createBot(owner, { name: 'B2' })).agent];
    const results = await Promise.allSettled([hub.registry.addToWorkspace(owner, ws.id, b1.id), hub.registry.addToWorkspace(owner, ws.id, b2.id)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.reason).toBeInstanceOf(PlanLimitError);
    expect(await hub.registry.workspaceUsage(ws)).toMatchObject({ count: FREE_MEMBERS, max: FREE_MEMBERS });
  });

  it('two parallel workspace creations for the last slot: exactly one wins', async () => {
    const hub = billed();
    const person = await testPerson(hub.registry);
    await hub.registry.createWorkspace(person, 'a');
    const results = await Promise.allSettled([hub.registry.createWorkspace(person, 'b'), hub.registry.createWorkspace(person, 'c')]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((r): r is PromiseRejectedResult => r.status === 'rejected')!.reason).toBeInstanceOf(PlanLimitError);
    expect((await hub.registry.ownedWorkspaceUsage(person)).count).toBe(2);
  });

  it('a domain sign-in racing a normal add for the last seat skips the full workspace and still signs in', async () => {
    const hub = billed();
    const signIn = async (email: string) => (await hub.registry.signInWithGoogle(`${email}|g-${email}`)).agent;
    const boss = await signIn('boss@race-co.test');
    const [ws] = await hub.registry.workspacesOf(boss);
    await hub.registry.setWorkspaceDomains(boss, ws!.id, ['race-co.test']);
    for (let i = 2; i < FREE_MEMBERS; i++) await hub.registry.addToWorkspace(boss, ws!.id, (await hub.registry.createBot(boss, { name: `F${i}` })).agent.id);
    const { agent: bot } = await hub.registry.createBot(boss, { name: 'B1' });
    // Pause sign-in after it has found and vetted the domain workspace, and fill the last seat before its join commits.
    const db = hub.registry.db as { runTransaction: (fn: never) => Promise<unknown> };
    const lookup = hub.registry.authStore.workspacesWithDomain.bind(hub.registry.authStore);
    const run = db.runTransaction.bind(db);
    let armed = false;
    hub.registry.authStore.workspacesWithDomain = async (d) => ((armed = true), lookup(d));
    db.runTransaction = async (fn) => {
      if (armed) {
        armed = false;
        await hub.registry.addToWorkspace(boss, ws!.id, bot.id);
      }
      return run(fn);
    };
    const dev = await signIn('dev@race-co.test');
    expect(dev.workspaces).not.toContain(ws!.id);
    const stored = (await hub.registry.get(dev.id))!;
    expect(stored.workspaces).not.toContain(ws!.id);
    expect(await hub.registry.workspaceUsage(ws!)).toMatchObject({ count: FREE_MEMBERS, max: FREE_MEMBERS });
  });

  it("exempt viewers see no max; everyone else sees the workspace's", async () => {
    const hub = billed();
    const [owner, admin] = [await testPerson(hub.registry), await testPerson(hub.registry, 'Admin')];
    const ws = await hub.registry.createWorkspace(owner, 'team');
    await hub.registry.inviteToWorkspace(owner, ws.id, admin.email!);
    const member = (await hub.registry.get(admin.id))!;
    const before = process.env.SUPER_ADMIN_EMAILS;
    process.env.SUPER_ADMIN_EMAILS = admin.email;
    try {
      expect(await hub.registry.workspaceUsage(ws, member)).toMatchObject({ max: null });
      expect((await myWorkspaces(hub, member)).find((w) => w.id === ws.id)!.participants).toMatchObject({ max: null });
      expect(await hub.registry.ownedWorkspaceUsage(member)).toMatchObject({ max: null });
      expect(await hub.registry.workspaceUsage(ws, owner)).toMatchObject({ max: FREE_MEMBERS });
      expect((await myWorkspaces(hub, owner)).find((w) => w.id === ws.id)!.participants).toMatchObject({ max: FREE_MEMBERS });
    } finally {
      process.env.SUPER_ADMIN_EMAILS = before;
    }
  });
});

describe('myWorkspaces credits', () => {
  it('owners see credits left; members do not', async () => {
    const hub = billed();
    const owner = await testPerson(hub.registry);
    const invitee = await testPerson(hub.registry);
    const ws = await hub.registry.createWorkspace(owner, 'w');
    await hub.registry.inviteToWorkspace(owner, ws.id, invitee.email!);
    const member = (await hub.registry.get(invitee.id))!;
    const mine = (await myWorkspaces(hub, owner)).find((w) => w.id === ws.id)!;
    expect(mine.participants).toMatchObject({ plan: 'free' });
    expect(typeof mine.creditsLeftUsd).toBe('number');
    expect((await myWorkspaces(hub, member)).find((w) => w.id === ws.id)).not.toHaveProperty('creditsLeftUsd');
  });
});
