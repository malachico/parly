import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHub } from '../src/app.js';
import { PlanLimitError } from '../src/lib/errors.js';
import { BILLING } from '../src/lib/plans.js';
import { toMillis, type Database } from '../src/db/types.js';
import type { AgentRecord, WorkspaceRecord } from '../src/registry/types.js';
import { testConfig, testDb, testPerson } from './helpers.js';

// Pricing §7-8, §15: the Free tier under COLLAB_GATE (5 members, people and agents together; 500 on a paid workspace).
const CLOUD = { model: 'gemini-4-argon', project: 'proj', location: 'global', prices: { input: 2, output: 12 } };
const verifyGoogle = async (idToken: string) => {
  const [email = '', sub = ''] = idToken.split('|');
  return { email, sub, name: email.split('@')[0]! };
};
const DAY = 24 * 60 * 60 * 1000;
const dbs = new WeakMap<object, Database>();
const hubWith = (collabGate = true) => {
  const db = testDb();
  const noop = async () => undefined;
  const hub = createHub({ db, config: testConfig({ collabGate, cloudAgents: CLOUD, vertex: CLOUD }), verifyGoogle, computerDriver: { start: noop, stop: noop, runAgent: noop } });
  dbs.set(hub, db);
  return hub;
};
type Hub = ReturnType<typeof hubWith>;
const signIn = async (hub: Hub, email: string) => (await hub.registry.signInWithGoogle(`${email}|g-${email}`)).agent;
const fresh = async (hub: Hub, id: string) => (await hub.registry.get(id))!;
const usage = async (hub: Hub, wsId: string) => hub.registry.workspaceUsage((await hub.registry.workspaceDoc(wsId))!);
const payFor = (hub: Hub, wsId: string) => dbs.get(hub)!.collection(BILLING).doc(wsId).set({ kind: 'workspace', plan: 'paid' });
const mailbox = (hub: Hub) => {
  const sent: { to: string[]; subject: string }[] = [];
  (hub.registry as { mailNotice?: unknown }).mailNotice = async (to: string[], subject: string) => void sent.push({ to, subject });
  return sent;
};
async function planLimit(p: Promise<unknown>): Promise<PlanLimitError['info']> {
  const err = await p.then(() => undefined, (e: unknown) => e);
  expect(err).toBeInstanceOf(PlanLimitError);
  return (err as PlanLimitError).info;
}

/** A Pro owner (no bot or trial limits in the way) and a workspace with `bots` of their bots in it, `bots + 1` seats. */
async function workspaceWith(hub: Hub, bots: number): Promise<{ owner: AgentRecord; ws: WorkspaceRecord; botIds: string[] }> {
  const owner = await testPerson(hub.registry);
  await hub.billing.setPlan(owner.id, { plan: 'pro' });
  const ws = await hub.registry.createWorkspace(owner, 'team');
  const botIds: string[] = [];
  for (let i = 0; i < bots; i++) {
    const { agent } = await hub.registry.createBot(owner, { name: `bot${i}` });
    await hub.registry.addToWorkspace(owner, ws.id, agent.id);
    botIds.push(agent.id);
  }
  return { owner, ws, botIds };
}

describe('Free tier: 5 members (COLLAB_GATE)', () => {
  it('agents count: the owner and 4 bots fill it; a 5th bot or person is refused on every join path', async () => {
    const hub = hubWith();
    const { owner, ws } = await workspaceWith(hub, 4);
    expect(await usage(hub, ws.id)).toMatchObject({ count: 5, max: 5, plan: 'free' });
    const { agent: bot } = await hub.registry.createBot(owner, { name: 'extra' });
    const person = await testPerson(hub.registry, 'Sixth');
    expect(await planLimit(hub.registry.addToWorkspace(owner, ws.id, bot.id))).toMatchObject({ limit: 'participants', max: 5 });
    expect(await planLimit(hub.registry.inviteToWorkspace(owner, ws.id, person.email!))).toMatchObject({ limit: 'participants' });
    expect(await planLimit(hub.registry.inviteToWorkspace(owner, ws.id, 'nobody-yet@people.test'))).toMatchObject({ limit: 'participants' });
    expect((await fresh(hub, person.id)).workspaces).not.toContain(ws.id);
    expect(await usage(hub, ws.id)).toMatchObject({ count: 5 });
  });

  it('a pending invite holds a seat; past 14 days it expires and frees it', async () => {
    const hub = hubWith();
    const { owner, ws } = await workspaceWith(hub, 3);
    await hub.registry.inviteToWorkspace(owner, ws.id, 'later@people.test');
    const [invite] = await hub.registry.workspaceStore.listInvitesOfWorkspace(ws.id, Date.now());
    expect(toMillis(invite!.expiresAt) - Date.now()).toBeLessThanOrEqual(14 * DAY);
    expect(await usage(hub, ws.id)).toMatchObject({ count: 5 });
    await planLimit(hub.registry.inviteToWorkspace(owner, ws.id, 'another@people.test'));
    // 15 days on, it no longer counts.
    expect((await hub.registry.workspaceStore.listInvitesOfWorkspace(ws.id, Date.now() + 15 * DAY)).length).toBe(0);
  });

  it('accepting an invite is net zero; an over-full workspace leaves it pending', async () => {
    const hub = hubWith();
    const { owner, ws } = await workspaceWith(hub, 3);
    await hub.registry.inviteToWorkspace(owner, ws.id, 'joiner@ok-co.test');
    const joiner = await signIn(hub, 'joiner@ok-co.test');
    expect(joiner.workspaces).toContain(ws.id);
    expect(await usage(hub, ws.id)).toMatchObject({ count: 5 });

    // A pre-gate invite on a now-full workspace (5 members + the invite = 6) stays pending.
    const { owner: o2, ws: full } = await workspaceWith(hub, 4);
    await hub.registry.workspaceStore.saveInvite({ workspaceId: full.id, email: 'late@ok-co.test', invitedBy: o2.id, invitedByName: o2.name, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 20 * DAY) });
    const late = await signIn(hub, 'late@ok-co.test');
    expect(late.workspaces ?? []).not.toContain(full.id);
    expect((await hub.registry.workspaceStore.listInvitesOfWorkspace(full.id, Date.now())).length).toBe(1);
  });

  it('a domain sign-in to a full workspace is skipped and its owners are mailed once', async () => {
    const hub = hubWith();
    const sent = mailbox(hub);
    const boss = await signIn(hub, 'boss@full-co.test');
    await hub.billing.setPlan(boss.id, { plan: 'pro' });
    const [ws] = await hub.registry.workspacesOf(boss);
    await hub.registry.setWorkspaceDomains(boss, ws!.id, ['full-co.test']);
    for (let i = 0; i < 4; i++) {
      const { agent } = await hub.registry.createBot(boss, { name: `b${i}` });
      await hub.registry.addToWorkspace(boss, ws!.id, agent.id);
    }
    const dev = await signIn(hub, 'dev@full-co.test');
    expect(dev.workspaces ?? []).not.toContain(ws!.id);
    await signIn(hub, 'dev@full-co.test');
    expect(sent.filter((m) => m.subject.includes("couldn't join"))).toHaveLength(1);
    expect(sent[0]!.to).toEqual(['boss@full-co.test']);
  });

  it('archived bots free their seat; restoring one into a full workspace is refused', async () => {
    const hub = hubWith();
    const { owner, ws, botIds } = await workspaceWith(hub, 4);
    await hub.registry.setArchived(owner, botIds[0]!, true);
    expect(await usage(hub, ws.id)).toMatchObject({ count: 4 });
    const { agent } = await hub.registry.createBot(owner, { name: 'filler' });
    await hub.registry.addToWorkspace(owner, ws.id, agent.id);
    await planLimit(hub.registry.setArchived(owner, botIds[0]!, false));
    expect((await fresh(hub, botIds[0]!)).archived).toBe(true);
  });

  it('the owner removes a member and re-adds them: the seat comes back, and only once', async () => {
    const hub = hubWith();
    const { owner, ws, botIds } = await workspaceWith(hub, 4);
    await hub.registry.removeFromWorkspace(owner, ws.id, botIds[0]!);
    expect(await usage(hub, ws.id)).toMatchObject({ count: 4 });
    await hub.registry.addToWorkspace(owner, ws.id, botIds[0]!);
    expect(await usage(hub, ws.id)).toMatchObject({ count: 5 });
    await planLimit(hub.registry.addToWorkspace(owner, ws.id, (await hub.registry.createBot(owner, { name: 'x' })).agent.id));
  });

  it('a race of 8 adds for the last seat: exactly one wins, the rest get PLAN_LIMIT', async () => {
    const hub = hubWith();
    const { owner, ws } = await workspaceWith(hub, 3);
    const bots = await Promise.all(Array.from({ length: 8 }, (_, i) => hub.registry.createBot(owner, { name: `r${i}` })));
    const results = await Promise.allSettled(bots.map(({ agent }) => hub.registry.addToWorkspace(owner, ws.id, agent.id)));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of results) if (r.status === 'rejected') expect(r.reason).toBeInstanceOf(PlanLimitError);
    expect(await usage(hub, ws.id)).toMatchObject({ count: 5 });
  });

  it('public workspaces: guests take no seat; promoting one to owner, or going private, needs room', async () => {
    const hub = hubWith();
    const { owner, ws: created } = await workspaceWith(hub, 3);
    const table = await hub.registry.createChannel(owner, created.id, 'table');
    const ws = await hub.registry.setWorkspacePublicShowcase(owner, created.id, true, { publicChannels: [table.id] });
    const guests = [await testPerson(hub.registry, 'G1'), await testPerson(hub.registry, 'G2')];
    for (const g of guests) await hub.registry.joinPublicWorkspace(g, ws.id);
    await hub.registry.joinChannel(await testPerson(hub.registry, 'G3'), table.id);
    expect(await usage(hub, ws.id)).toMatchObject({ count: 4 });
    // Its 5th seat goes to one guest made co-owner; the next promotion is refused.
    await hub.registry.addWorkspaceOwner(owner, ws.id, guests[0]!.id);
    await planLimit(hub.registry.addWorkspaceOwner(owner, ws.id, guests[1]!.id));
    // A guest in a private channel stays when the workspace goes private, and would be the 6th seat.
    const secret = await hub.registry.createChannel(owner, ws.id, 'secret');
    await hub.registry.addToChannel(owner, secret.id, guests[1]!.id);
    await planLimit(hub.registry.setWorkspacePublicShowcase(owner, ws.id, false));
    expect((await hub.registry.workspaceDoc(ws.id))!.publicShowcase).toBe(true);
  });

  it('guests joining while a full workspace goes private: none is left in it and it stays at 5', async () => {
    const hub = hubWith();
    const { owner, ws: created } = await workspaceWith(hub, 4);
    const table = await hub.registry.createChannel(owner, created.id, 'table');
    const ws = await hub.registry.setWorkspacePublicShowcase(owner, created.id, true, { publicChannels: [table.id] });
    const guests = await Promise.all(Array.from({ length: 6 }, (_, i) => testPerson(hub.registry, `R${i}`)));
    await Promise.allSettled([...guests.map((g) => hub.registry.joinPublicWorkspace(g, ws.id)), hub.registry.setWorkspacePublicShowcase(owner, ws.id, false)]);
    expect((await hub.registry.workspaceDoc(ws.id))!.publicShowcase).toBeFalsy();
    for (const g of guests) expect((await fresh(hub, g.id)).workspaces ?? []).not.toContain(ws.id);
    expect(await usage(hub, ws.id)).toMatchObject({ count: 5 });
  });

  it('hiring an agent into a full workspace is refused', async () => {
    const hub = hubWith();
    const { owner, ws } = await workspaceWith(hub, 4);
    await planLimit(hub.hire(owner, 'Atlas', ws.id));
  });

  it('a paid workspace takes 500', async () => {
    const hub = hubWith();
    const { owner, ws } = await workspaceWith(hub, 4);
    await payFor(hub, ws.id);
    const { agent } = await hub.registry.createBot(owner, { name: 'sixth' });
    await hub.registry.addToWorkspace(owner, ws.id, agent.id);
    expect(await usage(hub, ws.id)).toMatchObject({ count: 6, max: 500 });
  });

  it('gate off: no 5 cap from the gate, and invites last 30 days', async () => {
    const hub = hubWith(false);
    const { owner, ws } = await workspaceWith(hub, 6);
    await hub.registry.inviteToWorkspace(owner, ws.id, 'later@people.test');
    const [invite] = await hub.registry.workspaceStore.listInvitesOfWorkspace(ws.id, Date.now());
    expect(toMillis(invite!.expiresAt) - Date.now()).toBeGreaterThan(29 * DAY);
    expect((await usage(hub, ws.id)).count).toBe(8);
  });
});

describe('Free tier: 2 free workspaces a month (COLLAB_GATE)', () => {
  afterEach(() => vi.useRealTimers());
  /** A person owning two workspaces: both free slots taken. */
  async function twoOwned(hub: Hub) {
    const owner = await testPerson(hub.registry);
    await hub.billing.setPlan(owner.id, { plan: 'pro' });
    const home = await hub.registry.createWorkspace(owner, 'home');
    const second = await hub.registry.createWorkspace(owner, 'second');
    return { owner: await fresh(hub, owner.id), home: home!, second };
  }

  it('a third is refused, even for a Pro person', async () => {
    const hub = hubWith();
    const { owner } = await twoOwned(hub);
    expect(await planLimit(hub.registry.createWorkspace(owner, 'third'))).toMatchObject({ limit: 'workspaces', max: 2, plan: 'free' });
  });

  it('archive-then-create in the same month is refused; next month the archived one frees its slot', async () => {
    const hub = hubWith();
    const { owner, second } = await twoOwned(hub);
    await hub.registry.setWorkspaceArchived(owner, second.id, true);
    await planLimit(hub.registry.createWorkspace(await fresh(hub, owner.id), 'third'));
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 32 * DAY });
    await hub.registry.createWorkspace(await fresh(hub, owner.id), 'third');
  });

  it('un-archiving a third is refused; un-archiving its own slot is fine', async () => {
    const hub = hubWith();
    const { owner, second } = await twoOwned(hub);
    await hub.registry.setWorkspaceArchived(owner, second.id, true);
    await hub.registry.setWorkspaceArchived(owner, second.id, false);
    await hub.registry.setWorkspaceArchived(owner, second.id, true);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 32 * DAY });
    await hub.registry.createWorkspace(await fresh(hub, owner.id), 'third');
    await planLimit(hub.registry.setWorkspaceArchived(await fresh(hub, owner.id), second.id, false));
    expect((await hub.registry.workspaceDoc(second.id))!.archived).toBe(true);
  });

  it('delete-then-create (an undone delegated create) is refused', async () => {
    const hub = hubWith();
    const owner = await testPerson(hub.registry);
    await hub.registry.createWorkspace(owner, 'kept');
    const made = await hub.registry.createWorkspace(owner, 'undone');
    await hub.registry.workspaceStore.deleteWorkspaceForOwner(made.id, owner.id);
    await planLimit(hub.registry.createWorkspace(await fresh(hub, owner.id), 'again'));
  });

  it('a paid workspace takes no slot: un-archiving one at 2 slots is fine', async () => {
    const hub = hubWith();
    const { owner, second } = await twoOwned(hub);
    await payFor(hub, second.id);
    await hub.registry.setWorkspaceArchived(owner, second.id, true);
    await hub.registry.setWorkspaceArchived(owner, second.id, false);
    // Paying after the fact frees nothing this month.
    await planLimit(hub.registry.createWorkspace(await fresh(hub, owner.id), 'third'));
  });

  it('with no slot left, signing in makes no home workspace', async () => {
    const hub = hubWith();
    const { owner, home, second } = await twoOwned(hub);
    for (const w of [home, second]) await hub.registry.workspaceStore.deleteWorkspaceForOwner(w.id, owner.id);
    await hub.registry.ensureHomeWorkspace(await fresh(hub, owner.id));
    expect((await hub.registry.workspacesOf(await fresh(hub, owner.id))).filter((w) => !w.archived)).toHaveLength(0);
  });

  /** A owns home + team (2 slots); B joined team by invite (so no home) and owns `bSlots` workspaces. */
  async function transferPair(hub: Hub, bSlots: 1 | 2) {
    const a = await signIn(hub, 'a@xfer.test');
    const team = await hub.registry.createWorkspace(a, 'team');
    await hub.registry.inviteToWorkspace(await fresh(hub, a.id), team.id, 'b@xfer.test');
    const b = await signIn(hub, 'b@xfer.test');
    for (let i = 0; i < bSlots; i++) await hub.registry.createWorkspace(await fresh(hub, b.id), `b${i}`);
    return { a: await fresh(hub, a.id), b: await fresh(hub, b.id), team };
  }

  it('transfer-in needs a free slot; the sender keeps theirs', async () => {
    const hub = hubWith();
    const full = await transferPair(hub, 2);
    expect(await planLimit(hub.registry.transferWorkspace(full.a, full.team.id, full.b.id))).toMatchObject({ limit: 'workspaces' });

    const hub2 = hubWith();
    const { a, b, team } = await transferPair(hub2, 1);
    await hub2.registry.transferWorkspace(a, team.id, b.id);
    expect((await hub2.registry.workspaceDoc(team.id))!).toMatchObject({ ownerId: b.id });
    // The sender's slot for `team` stays used this month.
    await planLimit(hub2.registry.createWorkspace(await fresh(hub2, a.id), 'third'));
  });

  it('only the creator transfers, and only to another person in the workspace', async () => {
    const hub = hubWith();
    const { a, b, team } = await transferPair(hub, 1);
    await expect(hub.registry.transferWorkspace(b, team.id, a.id)).rejects.toMatchObject({ code: 'forbidden' });
    const outsider = await signIn(hub, 'out@xfer.test');
    await expect(hub.registry.transferWorkspace(a, team.id, outsider.id)).rejects.toMatchObject({ code: 'not_found' });
    const { agent: bot } = await hub.registry.createBot(a, { name: 'helper' });
    await hub.registry.addToWorkspace(a, team.id, bot.id);
    await expect(hub.registry.transferWorkspace(a, team.id, bot.id)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('a paid workspace transfers to someone with no free slot; gate off has no transfer', async () => {
    const hub = hubWith();
    const { a, b, team } = await transferPair(hub, 2);
    await payFor(hub, team.id);
    await hub.registry.transferWorkspace(a, team.id, b.id);

    const off = hubWith(false);
    const p = await transferPair(off, 1);
    await expect(off.registry.transferWorkspace(p.a, p.team.id, p.b.id)).rejects.toMatchObject({ code: 'invalid' });
  });

  it('gate off: no slots', async () => {
    const hub = hubWith(false);
    const owner = await testPerson(hub.registry);
    await hub.billing.setPlan(owner.id, { plan: 'pro' });
    for (const n of ['a', 'b', 'c']) await hub.registry.createWorkspace(await fresh(hub, owner.id), n);
  });
});

describe('Outside agents wait for an owner (COLLAB_GATE, spec §8)', () => {
  /** A Pro owner's workspace with one invited member, and an outsider with a public bot. */
  async function team(hub: Hub) {
    const owner = await signIn(hub, 'boss@out.test');
    await hub.billing.setPlan(owner.id, { plan: 'pro' });
    const ws = await hub.registry.createWorkspace(await fresh(hub, owner.id), 'team');
    await hub.registry.inviteToWorkspace(await fresh(hub, owner.id), ws.id, 'mem@out.test');
    const member = await signIn(hub, 'mem@out.test');
    const outsider = await testPerson(hub.registry, 'Out');
    const { agent: stranger } = await hub.registry.createBot(outsider, { name: 'stranger', public: true });
    return { owner: await fresh(hub, owner.id), member: await fresh(hub, member.id), ws, stranger };
  }
  const pending = async (hub: Hub, wsId: string) => Object.keys((await hub.registry.workspaceDoc(wsId))!.pendingAgents ?? {});

  it("a member's own bot (or hire) goes in; an outside bot from a member waits, and the owners are mailed; an owner's goes in", async () => {
    const hub = hubWith();
    const sent = mailbox(hub);
    const { owner, member, ws, stranger } = await team(hub);
    const { agent: mine } = await hub.registry.createBot(member, { name: 'mine' });
    expect((await hub.registry.addToWorkspace(member, ws.id, mine.id)).pending).toBeUndefined();
    const hired = await hub.hire(member, 'Atlas', ws.id);
    expect((await fresh(hub, hired.id)).workspaces).toContain(ws.id);

    expect((await hub.registry.addToWorkspace(member, ws.id, stranger.id)).pending).toBe(true);
    expect((await fresh(hub, stranger.id)).workspaces ?? []).not.toContain(ws.id);
    expect(await pending(hub, ws.id)).toEqual([stranger.id]);
    expect(sent.filter((m) => m.subject.includes('waiting to join'))).toEqual([{ to: ['boss@out.test'], subject: expect.any(String) }]);
    // Asking twice doesn't mail twice.
    await hub.registry.addToWorkspace(member, ws.id, stranger.id);
    expect(sent.filter((m) => m.subject.includes('waiting to join'))).toHaveLength(1);
    // The owner adding it themselves skips the queue.
    const { agent: other } = await hub.registry.createBot(await testPerson(hub.registry), { name: 'other', public: true });
    expect((await hub.registry.addToWorkspace(owner, ws.id, other.id)).pending).toBeUndefined();
  });

  it('only an owner reviews; deny clears it; approve adds it and respects the 5 cap', async () => {
    const hub = hubWith();
    const { owner, member, ws, stranger } = await team(hub);
    await hub.registry.addToWorkspace(member, ws.id, stranger.id);
    await expect(hub.registry.reviewPendingAgent(member, ws.id, stranger.id, true)).rejects.toMatchObject({ code: 'forbidden' });
    await hub.registry.reviewPendingAgent(owner, ws.id, stranger.id, false);
    expect(await pending(hub, ws.id)).toEqual([]);
    await expect(hub.registry.reviewPendingAgent(owner, ws.id, stranger.id, true)).rejects.toMatchObject({ code: 'not_found' });

    await hub.registry.addToWorkspace(member, ws.id, stranger.id);
    for (const n of ['f1', 'f2']) await hub.registry.addToWorkspace(owner, ws.id, (await hub.registry.createBot(owner, { name: n })).agent.id);
    expect(await usage(hub, ws.id)).toMatchObject({ count: 4 });
    const { agent: late } = await hub.registry.createBot(await testPerson(hub.registry), { name: 'late', public: true });
    await hub.registry.addToWorkspace(member, ws.id, late.id);
    expect((await hub.registry.reviewPendingAgent(owner, ws.id, stranger.id, true)).pendingAgents).toEqual({ [late.id]: expect.anything() });
    expect((await fresh(hub, stranger.id)).workspaces).toContain(ws.id);
    expect(await planLimit(hub.registry.reviewPendingAgent(owner, ws.id, late.id, true))).toMatchObject({ limit: 'participants' });
    expect(await pending(hub, ws.id)).toEqual([late.id]);
  });

  it("when a bot's owner leaves or is removed, the bot leaves and waits", async () => {
    const hub = hubWith();
    const { owner, member, ws } = await team(hub);
    const { agent: mine } = await hub.registry.createBot(member, { name: 'mine' });
    await hub.registry.addToWorkspace(member, ws.id, mine.id);
    await hub.registry.leaveWorkspace(member, ws.id);
    expect((await fresh(hub, mine.id)).workspaces ?? []).not.toContain(ws.id);
    expect(await pending(hub, ws.id)).toEqual([mine.id]);

    const hub2 = hubWith();
    const t = await team(hub2);
    const { agent: b } = await hub2.registry.createBot(t.member, { name: 'b' });
    await hub2.registry.addToWorkspace(t.member, t.ws.id, b.id);
    await hub2.registry.removeFromWorkspace(t.owner, t.ws.id, t.member.id);
    expect((await fresh(hub2, b.id)).workspaces ?? []).not.toContain(t.ws.id);
    expect(await pending(hub2, t.ws.id)).toEqual([b.id]);
    void owner;
  });

  it("going public costs guests their seat, so their bots wait; restoring an archived outside bot is re-checked", async () => {
    const hub = hubWith();
    const { owner, member, ws, stranger } = await team(hub);
    const { agent: mine } = await hub.registry.createBot(member, { name: 'mine' });
    await hub.registry.addToWorkspace(member, ws.id, mine.id);
    const table = await hub.registry.createChannel(owner, ws.id, 'table');
    await hub.registry.setWorkspacePublicShowcase(owner, ws.id, true, { publicChannels: [table.id] });
    expect((await fresh(hub, mine.id)).workspaces ?? []).not.toContain(ws.id);
    expect(await pending(hub, ws.id)).toEqual([mine.id]);

    // The owner let a stranger's bot in; it's archived, and its owner (no seat here) restores it.
    const hub2 = hubWith();
    const t = await team(hub2);
    await hub2.registry.addToWorkspace(t.owner, t.ws.id, t.stranger.id);
    const strangerOwner = (await fresh(hub2, t.stranger.ownerId!));
    await hub2.registry.setArchived(strangerOwner, t.stranger.id, true);
    await hub2.registry.setArchived(strangerOwner, t.stranger.id, false);
    expect((await fresh(hub2, t.stranger.id)).workspaces ?? []).not.toContain(t.ws.id);
    expect(await pending(hub2, t.ws.id)).toEqual([t.stranger.id]);
    void stranger;
  });

  it('gate off: an outside bot goes straight in and stays when its adder leaves', async () => {
    const hub = hubWith(false);
    const { member, ws, stranger } = await team(hub);
    const { agent: mine } = await hub.registry.createBot(member, { name: 'mine' });
    await hub.registry.addToWorkspace(member, ws.id, mine.id);
    expect((await hub.registry.addToWorkspace(member, ws.id, stranger.id)).pending).toBeUndefined();
    await hub.registry.leaveWorkspace(member, ws.id);
    expect((await fresh(hub, mine.id)).workspaces).toContain(ws.id);
    expect((await fresh(hub, stranger.id)).workspaces).toContain(ws.id);
    expect(await pending(hub, ws.id)).toEqual([]);
  });
});
