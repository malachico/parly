import { Collection } from 'mongodb';
import { describe, expect, it, vi } from 'vitest';
import { createHub } from '../src/app.js';
import { periodOfWs } from '../src/billing/store.js';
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

describe('myWorkspaces batched reads', () => {
  const KEYS = ['name', 'participants', 'readOnly', 'graceUntil', 'creditsLeftUsd'];
  // Key order and absent-vs-undefined both matter to the web client, hence JSON text and not toEqual.
  const shape = (list: object[]) => JSON.stringify(list.map((w) => Object.fromEntries(Object.entries(w).filter(([k]) => KEYS.includes(k)))));
  const reads = async (fn: () => Promise<unknown>) => {
    const spies = (['find', 'findOne', 'countDocuments'] as const).map((m) => vi.spyOn(Collection.prototype, m));
    try {
      await fn();
      return spies.reduce((n, s) => n + s.mock.calls.length, 0);
    } finally {
      for (const s of spies) s.mockRestore();
    }
  };

  it('same output per viewer', async () => {
    const db = testDb();
    const hub = createHub({ db, config: testConfig({ cloudAgents: CLOUD }), verifyGoogle });
    const r = hub.registry;
    const [me, other, guest, gone] = await Promise.all([testPerson(r, 'Me'), testPerson(r, 'Other'), testPerson(r, 'Guest'), testPerson(r, 'Gone')]);
    const invite = (wsId: string, n: number, expiresAt = new Date(Date.now() + 86_400_000)) =>
      Promise.all(Array.from({ length: n }, (_, i) => db.collection('invites').doc(`${wsId}:p${i}-${expiresAt.getTime()}@x.test`).set({ workspaceId: wsId, email: `p${i}-${expiresAt.getTime()}@x.test`, invitedBy: me.id, invitedByName: 'Me', createdAt: new Date().toISOString(), expiresAt })));
    const bill = (wsId: string, data: object) => db.collection('billing').doc(wsId).set({ kind: 'workspace', ...data });

    // a: mine, no billing doc; a member, an archived member, one live and one expired invite.
    const a = await r.createWorkspace(me, 'a', { unchecked: true });
    await r.inviteToWorkspace(me, a.id, guest.email!);
    await r.inviteToWorkspace(me, a.id, gone.email!);
    await db.collection('agents').doc(gone.id).update({ archived: true });
    await invite(a.id, 1);
    await invite(a.id, 1, new Date(Date.now() - 1000));
    // b: mine, paid, with grants, usage and a top-up; two live invites.
    const b = await r.createWorkspace(me, 'b', { unchecked: true });
    await bill(b.id, { plan: 'paid', topupMicros: 2_000_000 });
    const period = periodOfWs({ plan: 'paid' });
    await db.collection('wsGrants').doc(`${b.id}|${period}`).set({ seatMicros: 5_000_000, provisionalMicros: 1_000_000 });
    await db.collection('usage').doc(`${b.id}_${period}`).set({ micros: 1_500_000 });
    await invite(b.id, 2);
    // c: someone else's, I am a member.
    const c = await r.createWorkspace(other, 'c', { unchecked: true });
    await r.inviteToWorkspace(other, c.id, me.email!);
    await r.inviteToWorkspace(other, c.id, guest.email!);
    await invite(c.id, 3);
    // d: mine, free, over the seat limit and inside its grace window.
    const d = await r.createWorkspace(me, 'd', { unchecked: true });
    await bill(d.id, { plan: 'free', graceUntil: '2999-01-01T00:00:00.000Z' });
    await invite(d.id, FREE_MEMBERS);
    // e: someone else's, free, lapsed and over the seat limit.
    const e = await r.createWorkspace(other, 'e', { unchecked: true });
    await r.inviteToWorkspace(other, e.id, me.email!);
    await bill(e.id, { plan: 'free', lapsedAt: '2020-01-01T00:00:00.000Z' });
    await invite(e.id, FREE_MEMBERS);
    // f: mine, public: guests and invites take no seat.
    const f = await r.createWorkspace(me, 'f', { unchecked: true });
    await r.inviteToWorkspace(me, f.id, guest.email!);
    await invite(f.id, 4);
    await db.collection('workspaces').doc(f.id).update({ public: true });

    const view = async (id: string) => shape(await myWorkspaces(hub, (await r.get(id))!));
    // The literals were captured from the per-workspace reads this replaced.
    expect(await view(me.id)).toBe('[{"name":"a","participants":{"count":3,"max":8,"plan":"free"},"creditsLeftUsd":3},{"name":"b","participants":{"count":3,"max":500,"plan":"paid"},"creditsLeftUsd":6.5},{"name":"c","participants":{"count":6,"max":8,"plan":"free"}},{"name":"d","participants":{"count":9,"max":8,"plan":"free"},"graceUntil":"2999-01-01T00:00:00.000Z","creditsLeftUsd":3},{"name":"e","participants":{"count":10,"max":8,"plan":"free"},"readOnly":true},{"name":"f","participants":{"count":1,"max":8,"plan":"free"},"creditsLeftUsd":3}]');
    expect(await view(guest.id)).toBe('[{"name":"a","participants":{"count":3,"max":8,"plan":"free"}},{"name":"c","participants":{"count":6,"max":8,"plan":"free"}},{"name":"f","participants":{"count":1,"max":8,"plan":"free"}}]');
    expect(await view(other.id)).toBe('[{"name":"c","participants":{"count":6,"max":8,"plan":"free"},"creditsLeftUsd":3},{"name":"e","participants":{"count":10,"max":8,"plan":"free"},"readOnly":true,"creditsLeftUsd":3}]');
    expect(await view(gone.id)).toBe('[{"name":"a","participants":{"count":3,"max":8,"plan":"free"}}]');
    expect(await view((await testPerson(r, 'Nobody')).id)).toBe('[]');
    // A super admin counts as an owner everywhere and sees no seat limit.
    const before = process.env.SUPER_ADMIN_EMAILS;
    process.env.SUPER_ADMIN_EMAILS = me.email;
    try {
      expect(await view(me.id)).toBe('[{"name":"a","participants":{"count":3,"max":null,"plan":"free"},"creditsLeftUsd":3},{"name":"b","participants":{"count":3,"max":null,"plan":"paid"},"creditsLeftUsd":6.5},{"name":"c","participants":{"count":6,"max":null,"plan":"free"},"creditsLeftUsd":3},{"name":"d","participants":{"count":9,"max":null,"plan":"free"},"graceUntil":"2999-01-01T00:00:00.000Z","creditsLeftUsd":3},{"name":"e","participants":{"count":10,"max":null,"plan":"free"},"readOnly":true,"creditsLeftUsd":3},{"name":"f","participants":{"count":1,"max":null,"plan":"free"},"creditsLeftUsd":3}]');
    } finally {
      if (before === undefined) delete process.env.SUPER_ADMIN_EMAILS;
      else process.env.SUPER_ADMIN_EMAILS = before;
    }
  });

  it('reads do not grow with the workspace count', async () => {
    const hub = createHub({ db: testDb(), config: testConfig({ cloudAgents: CLOUD }), verifyGoogle });
    const r = hub.registry;
    const count = async (n: number) => {
      const who = await testPerson(r, `P${n}`);
      for (let i = 0; i < n; i++) await r.createWorkspace(who, `w${i}`, { unchecked: true });
      return reads(() => myWorkspaces(hub, who));
    };
    expect(await count(5)).toBe(await count(2));
  });
});
