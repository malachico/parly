import { describe, expect, it } from 'vitest';
import { createHub } from '../src/app.js';
import { HubError, PlanLimitError } from '../src/lib/errors.js';
import { BILLING, TRIAL_DAYS, type BillingRecord } from '../src/lib/plans.js';
import type { Database } from '../src/db/types.js';
import { MAX_OWNED_WORKSPACES, remindTrials } from '../src/registry/workspaces.js';
import type { AgentRecord } from '../src/registry/types.js';
import { testConfig, testDb, testPerson } from './helpers.js';

const CLOUD = { model: 'gemini-4-argon', project: 'proj', location: 'global', prices: { input: 2, output: 12 } };
// "<email>|<sub>" stands in for a verified Google credential.
const verifyGoogle = async (idToken: string) => {
  const [email = '', sub = ''] = idToken.split('|');
  return { email, sub, name: email.split('@')[0]! };
};
const DAY = 24 * 60 * 60 * 1000;
const dbs = new WeakMap<object, Database>();
const hubWith = (collabGate: boolean, plans = true) => {
  const db = testDb();
  const hub = createHub({ db, config: testConfig({ collabGate, ...(plans ? { cloudAgents: CLOUD } : {}) }), verifyGoogle });
  dbs.set(hub, db);
  return hub;
};
type Hub = ReturnType<typeof hubWith>;
const billingOf = async (hub: Hub, id: string) => (await dbs.get(hub)!.collection(BILLING).doc(id).get()).data() as BillingRecord | undefined;
/** Starts `person`'s trial `daysAgo` days ago (past TRIAL_DAYS: used up). */
const trialStarted = (hub: Hub, person: AgentRecord, daysAgo: number) =>
  dbs.get(hub)!.collection(BILLING).doc(person.id).set({ ownerId: person.id, trialStartedAt: new Date(Date.now() - daysAgo * DAY).toISOString(), trialReminderDue: true }, { merge: true });
const endTrial = (hub: Hub, person: AgentRecord) => trialStarted(hub, person, TRIAL_DAYS + 1);
/** Records what the hub mails. */
function mailbox(hub: Hub) {
  const sent: { to: string[]; subject: string; text: string }[] = [];
  (hub.registry as { mailNotice?: unknown }).mailNotice = async (to: string[], subject: string, text: string) => void sent.push({ to, subject, text });
  return sent;
}

/** A pending invite, saved as inviteToWorkspace would have before `email` had an account. */
const pendingInvite = (hub: Hub, by: AgentRecord, workspaceId: string, email: string) =>
  hub.registry.workspaceStore.saveInvite({ workspaceId, email, invitedBy: by.id, invitedByName: by.name, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 7 * DAY) });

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

  it('Free works alone freely; once its trial has ended, no other people', async () => {
    const hub = hubWith(true);
    const [owner, friend] = [await testPerson(hub.registry), await testPerson(hub.registry, 'Friend')];
    await hub.registry.createWorkspace(owner, 'a');
    expect(await hub.registry.ownedWorkspaceUsage(owner, owner)).toMatchObject({ max: null });
    const ws = await hub.registry.createWorkspace(owner, 'mine');
    const mine = (await hub.registry.createBot(owner, { name: 'Mine' })).agent;
    await hub.registry.addToWorkspace(owner, ws.id, mine.id);
    // Someone else's public (directory) agent is not collaboration.
    const listed = (await hub.registry.createBot(friend, { name: 'Listed', public: true })).agent;
    await hub.registry.addToWorkspace(owner, ws.id, listed.id);
    expect(await billingOf(hub, owner.id)).toBeUndefined();

    await endTrial(hub, owner);
    await expect(hub.registry.inviteToWorkspace(owner, ws.id, 'new@people.test')).rejects.toThrow(
      'Your 14-day trial of working with other people and their agents has ended. Upgrade to Pro to share this workspace.',
    );
    expect(await planLimit(hub.registry.inviteToWorkspace(owner, ws.id, friend.email!))).toMatchObject({ limit: 'collaborators', plan: 'free' });
    expect((await hub.registry.get(friend.id))!.workspaces ?? []).not.toContain(ws.id);
    expect(await billingOf(hub, friend.id)).toBeUndefined();
  });

  it('the trial starts for both sides when someone actually joins, not when an invite is sent', async () => {
    const hub = hubWith(true);
    const [owner, friend] = [await testPerson(hub.registry), await testPerson(hub.registry, 'Friend')];
    const ws = await hub.registry.createWorkspace(owner, 'mine');
    await hub.registry.inviteToWorkspace(owner, ws.id, 'later@people.test');
    expect(await billingOf(hub, owner.id)).toBeUndefined();

    await hub.registry.inviteToWorkspace(owner, ws.id, friend.email!);
    expect((await hub.registry.get(friend.id))!.workspaces).toContain(ws.id);
    expect((await billingOf(hub, owner.id))?.trialStartedAt).toBeTruthy();
    expect((await billingOf(hub, friend.id))?.trialStartedAt).toBeTruthy();

    // Accepting an email invite starts the invitee's trial too.
    const later = (await hub.registry.signInWithGoogle('later@people.test|g-later')).agent;
    expect(later.workspaces).toContain(ws.id);
    expect((await billingOf(hub, later.id))?.trialStartedAt).toBeTruthy();
  });

  it('a Team seat needs no trial', async () => {
    const hub = hubWith(true);
    const [owner, friend] = [await testPerson(hub.registry), await testPerson(hub.registry, 'Friend')];
    await endTrial(hub, friend);
    const ws = await hub.registry.createWorkspace(owner, 'acme');
    await hub.billing.setPlan(ws.id, { plan: 'team' });
    await hub.registry.inviteToWorkspace(owner, ws.id, friend.email!);
    expect((await hub.registry.get(friend.id))!.workspaces).toContain(ws.id);
    expect((await billingOf(hub, owner.id))?.trialStartedAt).toBeUndefined();
  });

  it('everyone sharing needs Pro or the trial: a Pro owner cannot pull in a Free person whose trial ended', async () => {
    const hub = hubWith(true);
    const [owner, friend] = [await testPerson(hub.registry), await testPerson(hub.registry, 'Friend')];
    await hub.billing.setPlan(owner.id, { plan: 'pro' });
    await endTrial(hub, friend);
    const ws = await hub.registry.createWorkspace(owner, 'team');
    // Inviting an email is fine; a Free existing user whose trial ended joining is not.
    await hub.registry.inviteToWorkspace(owner, ws.id, 'new@people.test');
    await expect(hub.registry.inviteToWorkspace(owner, ws.id, friend.email!)).rejects.toThrow(
      'Everyone in a shared workspace needs Pro, a Team seat or the free trial, and someone here has used up their trial. Ask them to upgrade to Pro.',
    );
    await hub.billing.setPlan(friend.id, { plan: 'pro' });
    await hub.registry.inviteToWorkspace(owner, ws.id, friend.email!);
    const member = (await hub.registry.get(friend.id))!;
    const early = (await hub.registry.createBot(member, { name: 'Early' })).agent;
    await hub.registry.addToWorkspace(member, ws.id, early.id);

    // A downgrade removes nobody; the Free member (trial used) just can't bring anyone new, with their own wording.
    await hub.billing.setPlan(friend.id, { plan: 'free' });
    expect((await hub.registry.get(friend.id))!.workspaces).toContain(ws.id);
    expect((await hub.registry.get(early.id))!.workspaces).toContain(ws.id);
    const late = (await hub.registry.createBot(member, { name: 'Late' })).agent;
    const err = await hub.registry.addToWorkspace(member, ws.id, late.id).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlanLimitError);
    expect((err as PlanLimitError).info).toMatchObject({ limit: 'collaborators', plan: 'free', reason: 'own_agent' });
    expect((err as PlanLimitError).message).toBe(
      'This workspace is shared with other people, so adding your agent to it needs Pro or the free trial, and your trial has ended. Upgrade to Pro to add it.',
    );
  });

  it('after the trial, posting in a shared workspace is refused and ended members are reported; solo is unaffected', async () => {
    const hub = hubWith(true);
    const [owner, friend] = [await testPerson(hub.registry), await testPerson(hub.registry, 'Friend')];
    const ws = await hub.registry.createWorkspace(owner, 'shared');
    const solo = await hub.registry.createWorkspace(friend, 'solo');
    await hub.registry.inviteToWorkspace(owner, ws.id, friend.email!);
    const shared = (await hub.registry.workspaceById(ws.id))!;
    expect(await hub.registry.sharedPostCheck(shared, owner)).toEqual(new Set());

    await endTrial(hub, friend);
    const err = await hub.registry.sharedPostCheck(shared, (await hub.registry.get(friend.id))!).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlanLimitError);
    expect((err as PlanLimitError).info).toMatchObject({ reason: 'shared_post' });
    expect(await hub.registry.sharedPostCheck(shared, owner)).toEqual(new Set([friend.id]));
    expect(await hub.registry.sharedPostCheck((await hub.registry.workspaceById(solo.id))!, friend)).toEqual(new Set());
    // Membership and history are kept.
    expect((await hub.registry.get(friend.id))!.workspaces).toContain(ws.id);
  });

  it('a super admin adding a Free person whose trial ended is still refused', async () => {
    const hub = hubWith(true);
    const [owner, admin, friend] = [await testPerson(hub.registry), await testPerson(hub.registry, 'Admin'), await testPerson(hub.registry, 'Friend')];
    await hub.billing.setPlan(owner.id, { plan: 'pro' });
    await hub.billing.setPlan(admin.id, { plan: 'pro' });
    await endTrial(hub, friend);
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

  it('an invite blocked by an ended trial stays pending, starts nobody, tells both sides once, and joins after the upgrade', async () => {
    const hub = hubWith(true);
    const sent = mailbox(hub);
    const owner = await testPerson(hub.registry);
    const ws = await hub.registry.createWorkspace(owner, 'second');
    // An account that exists but hasn't accepted yet (an invite sent before it signed up), whose trial has ended.
    const late = (await hub.registry.signInWithGoogle('late@people.test|g-late')).agent;
    await endTrial(hub, late);
    await pendingInvite(hub, owner, ws.id, 'late@people.test');

    const again = (await hub.registry.signInWithGoogle('late@people.test|g-late')).agent;
    expect(again.workspaces ?? []).not.toContain(ws.id);
    expect((await hub.registry.listWorkspaceInvites(owner, ws.id)).map((i) => i.email)).toContain('late@people.test');
    const blocked = await hub.registry.authStore.blockedInvitesBy(owner.id);
    expect(blocked.map(([, i]) => i.blocked?.personId)).toEqual([late.id]);
    expect(sent.map((m) => m.subject)).toEqual([`Your invite to second is waiting`, `${late.name} couldn't join second yet`]);
    expect(await billingOf(hub, owner.id)).toBeUndefined();

    // Signing in again doesn't mail again.
    await hub.registry.signInWithGoogle('late@people.test|g-late');
    expect(sent).toHaveLength(2);

    await hub.billing.setPlan(late.id, { plan: 'pro' });
    const upgraded = (await hub.registry.signInWithGoogle('late@people.test|g-late')).agent;
    expect(upgraded.workspaces).toContain(ws.id);
  });

  it('an ended trial on the inviting side blocks the accept and starts no trial for the invitee', async () => {
    const hub = hubWith(true);
    const sent = mailbox(hub);
    const owner = await testPerson(hub.registry);
    const ws = await hub.registry.createWorkspace(owner, 'other');
    // Sent while the owner could still invite; their trial has ended since.
    await pendingInvite(hub, owner, ws.id, 'fresh@people.test');
    await endTrial(hub, owner);

    const fresh = (await hub.registry.signInWithGoogle('fresh@people.test|g-fresh')).agent;
    expect(fresh.workspaces ?? []).not.toContain(ws.id);
    expect(await billingOf(hub, fresh.id)).toBeUndefined();
    expect((await hub.registry.authStore.blockedInvitesBy(owner.id)).map(([, i]) => i.blocked?.personId)).toEqual([owner.id]);
    expect(sent.map((m) => m.subject)).toEqual([`Your invite to other is waiting`, `${fresh.name} couldn't join other yet`]);
  });

  it('reminds once, 3 days before the trial ends', async () => {
    const hub = hubWith(true);
    const sent = mailbox(hub);
    const [person, fresh] = [await testPerson(hub.registry), await testPerson(hub.registry, 'Fresh')];
    await trialStarted(hub, person, TRIAL_DAYS - 2);
    await trialStarted(hub, fresh, 1);
    expect(await remindTrials(hub.registry)).toBe(1);
    expect(sent).toMatchObject([{ to: [person.email], subject: 'Your Parly trial ends in 2 days' }]);
    expect(await billingOf(hub, person.id)).toMatchObject({ trialReminderSentAt: expect.any(String) });
    expect((await billingOf(hub, person.id))?.trialReminderDue).toBeUndefined();
    expect(await remindTrials(hub.registry)).toBe(0);
    expect(sent).toHaveLength(1);
  });

  it('two hub instances reminding at once send it once; a failed email is sent on the next run', async () => {
    const hub = hubWith(true);
    const sent = mailbox(hub);
    const [ok, flaky] = [await testPerson(hub.registry), await testPerson(hub.registry, 'Flaky')];
    await trialStarted(hub, ok, TRIAL_DAYS - 2);
    await trialStarted(hub, flaky, TRIAL_DAYS - 2);
    // Flaky's email fails for as long as the outage lasts. A failed send gives the claim back, so the other instance
    // may try flaky again in the same round; that try fails too, rather than racing a one-shot failure.
    let smtpDown = true;
    const deliver = hub.registry.mailNotice!;
    (hub.registry as { mailNotice?: unknown }).mailNotice = async (to: string[], subject: string, text: string) => {
      if (to[0] === flaky.email && smtpDown) throw new Error('smtp down');
      return deliver(to, subject, text);
    };
    const [a, b] = await Promise.all([remindTrials(hub.registry), remindTrials(hub.registry)]);
    expect(a + b).toBe(1);
    expect(sent.map((m) => m.to[0])).toEqual([ok.email]);
    smtpDown = false;
    expect(await remindTrials(hub.registry)).toBe(1);
    expect(sent.map((m) => m.to[0])).toEqual([ok.email, flaky.email]);
    expect(await remindTrials(hub.registry)).toBe(0);
  });

  it('someone who upgraded during the trial is not reminded', async () => {
    const hub = hubWith(true);
    const sent = mailbox(hub);
    const person = await testPerson(hub.registry);
    await trialStarted(hub, person, TRIAL_DAYS - 2);
    await hub.billing.setPlan(person.id, { plan: 'pro' });
    expect(await remindTrials(hub.registry)).toBe(0);
    expect(sent).toHaveLength(0);
  });

  it('two sign-ins at once tell the people about a blocked invite once; a failed email is retried on the next sign-in', async () => {
    const hub = hubWith(true);
    const sent = mailbox(hub);
    const owner = await testPerson(hub.registry);
    const ws = await hub.registry.createWorkspace(owner, 'racy');
    const late = (await hub.registry.signInWithGoogle('racy@people.test|g-racy')).agent;
    await endTrial(hub, late);
    await pendingInvite(hub, owner, ws.id, 'racy@people.test');
    await Promise.all([hub.registry.signInWithGoogle('racy@people.test|g-racy'), hub.registry.signInWithGoogle('racy@people.test|g-racy')]);
    expect(sent).toHaveLength(2);

    // A second invite whose first email fails: the mark is given back, and the next sign-in tells them.
    const other = await hub.registry.createWorkspace(owner, 'flaky');
    await pendingInvite(hub, owner, other.id, 'racy@people.test');
    const deliver = hub.registry.mailNotice!;
    let failOnce = true;
    (hub.registry as { mailNotice?: unknown }).mailNotice = async (to: string[], subject: string, text: string) => {
      if (subject.includes('flaky') && failOnce) {
        failOnce = false;
        throw new Error('smtp down');
      }
      return deliver(to, subject, text);
    };
    await hub.registry.signInWithGoogle('racy@people.test|g-racy');
    expect(sent.filter((m) => m.subject.includes('flaky'))).toHaveLength(1);
    expect((await hub.registry.authStore.blockedInvitesBy(owner.id)).map(([, i]) => i.workspaceId)).toEqual([ws.id]);
    await hub.registry.signInWithGoogle('racy@people.test|g-racy');
    expect(sent.filter((m) => m.subject.includes('flaky'))).toHaveLength(3);
    expect((await hub.registry.authStore.blockedInvitesBy(owner.id)).map(([, i]) => i.workspaceId).sort()).toEqual([ws.id, other.id].sort());
    await hub.registry.signInWithGoogle('racy@people.test|g-racy');
    expect(sent.filter((m) => m.subject.includes('flaky'))).toHaveLength(3);
  });

  it("posting in a shared workspace starts the trial of every member who hasn't started theirs, not just the sender", async () => {
    const hub = hubWith(true);
    const [owner, friend] = [await testPerson(hub.registry), await testPerson(hub.registry, 'Friend')];
    const ws = await hub.registry.createWorkspace(owner, 'heal');
    await hub.registry.inviteToWorkspace(owner, ws.id, friend.email!);
    // As if the join's trial write had failed after the membership was written.
    await dbs.get(hub)!.collection(BILLING).doc(friend.id).delete();
    expect(await billingOf(hub, friend.id)).toBeUndefined();
    await hub.registry.sharedPostCheck((await hub.registry.workspaceById(ws.id))!, owner);
    expect((await billingOf(hub, friend.id))?.trialStartedAt).toBeTruthy();
  });

  it('once everyone sharing has started their trial, a post writes nothing', async () => {
    const hub = hubWith(true);
    const [owner, friend] = [await testPerson(hub.registry), await testPerson(hub.registry, 'Friend')];
    const ws = await hub.registry.createWorkspace(owner, 'quiet');
    await hub.registry.inviteToWorkspace(owner, ws.id, friend.email!);
    expect((await billingOf(hub, owner.id))?.trialStartedAt).toBeTruthy();
    expect((await billingOf(hub, friend.id))?.trialStartedAt).toBeTruthy();
    const store = hub.registry.agentStore;
    const starts: string[][] = [];
    const startTrials = store.startTrials.bind(store);
    store.startTrials = async (ids, tx) => (starts.push(ids), startTrials(ids, tx));
    expect(await hub.registry.sharedPostCheck((await hub.registry.workspaceById(ws.id))!, owner)).toEqual(new Set());
    expect(starts).toEqual([]);
  });

  it('with the gate off, nothing starts or reminds a trial', async () => {
    const hub = hubWith(false);
    const sent = mailbox(hub);
    const [owner, friend] = [await testPerson(hub.registry), await testPerson(hub.registry, 'Friend')];
    const ws = await hub.registry.createWorkspace(owner, 'open');
    await hub.registry.inviteToWorkspace(owner, ws.id, friend.email!);
    await pendingInvite(hub, owner, ws.id, 'off@people.test');
    expect((await hub.registry.signInWithGoogle('off@people.test|g-off')).agent.workspaces).toContain(ws.id);
    expect(await hub.registry.sharedPostCheck((await hub.registry.workspaceById(ws.id))!, owner)).toEqual(new Set());
    for (const p of [owner, friend]) expect(await billingOf(hub, p.id)).toBeUndefined();
    await trialStarted(hub, owner, TRIAL_DAYS - 2);
    expect(await remindTrials(hub.registry)).toBe(0);
    expect(sent).toHaveLength(0);
  });

  it("a Team-paid workspace covers whoever joins it", async () => {
    const hub = hubWith(true);
    const [owner, friend] = [await testPerson(hub.registry), await testPerson(hub.registry, 'Friend')];
    const ws = await hub.registry.createWorkspace(owner, 'acme');
    await hub.billing.setPlan(ws.id, { plan: 'team' });
    await hub.registry.inviteToWorkspace(owner, ws.id, friend.email!);
    expect((await hub.registry.get(friend.id))!.workspaces).toContain(ws.id);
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
    // Free slots (2 a month) stop creates long before 100; paid or taken-in workspaces get there, so seed them unchecked.
    for (let i = 0; i < MAX_OWNED_WORKSPACES; i++) await hub.registry.createWorkspace(owner, `w${i}`, { unchecked: true });
    const err = await hub.registry.createWorkspace(owner, 'one more').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HubError);
    expect(err).not.toBeInstanceOf(PlanLimitError);
    expect((err as HubError).message).toBe(`You own ${MAX_OWNED_WORKSPACES} workspaces, the most one person can have. Archive one you don't use, or ask us for more.`);
  }, 60_000);
});
