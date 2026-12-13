import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { createHub } from '../src/app.js';
import { MemoryFileStore } from '../src/files/store.js';
import { Billing } from '../src/billing/billing.js';
import { GRACE_MS, migrateBilling } from '../src/billing/migrate.js';
import { homeWorkspaceName } from '../src/registry/workspaces.js';
import { crew, testConfig, testDb, testPerson } from './helpers.js';

// Pricing §12: legacy Pro / Team pools → per-workspace billing.

const CLOUD = { model: 'gemini-4-argon', project: 'proj', location: 'global', prices: { input: 2, output: 12 } };
const NOW = new Date('2027-01-10T00:00:00Z');

async function setup() {
  const db = testDb();
  const hub = createHub({ db, config: testConfig({ collabGate: true, cloudAgents: CLOUD }), fileStore: new MemoryFileStore() });
  const bill = (id: string) => db.collection('billing').doc(id);
  const agent = (id: string) => db.collection('agents').doc(id);

  // Pro person: home workspace (1 member) plus a bigger crew workspace; credit goes home.
  const big = await crew(hub.registry, 'big', ['b1', 'b2', 'b3', 'b4']);
  // Free caps adds at 8, so grow it while paid, then drop the doc to look legacy: 9 members.
  await bill(big.workspace.id).set({ kind: 'workspace', plan: 'paid' });
  for (const name of ['b5', 'b6', 'b7', 'b8']) {
    const { agent: a } = await hub.registry.createBot(big.owner, { name });
    await hub.registry.addToWorkspace(big.owner, big.workspace.id, a.id);
  }
  await bill(big.workspace.id).delete();
  const pro = big.owner;
  const home = await hub.registry.createWorkspace(pro, homeWorkspaceName(pro.name));
  await bill(pro.id).set({ plan: 'pro', paddleCustomerId: 'ctm_pro', paddleSubscriptionId: 'sub_pro', extraMicros: 5_000_000 });

  // Team pool, everyone in its workspace → paid.
  const solo = await crew(hub.registry, 'solo', ['s1']);
  await bill(solo.workspace.id).set({ kind: 'company', plan: 'team', owners: [solo.owner.id], paddleCustomerId: 'ctm_solo', paddleSubscriptionId: 'sub_solo', extraMicros: 3_000_000 });
  await agent(solo.members[0]!.id).update({ billingAccountId: solo.workspace.id });

  // Team pool with a member outside its workspace → manual.
  const multi = await crew(hub.registry, 'multi', ['m1']);
  const outsider = await testPerson(hub.registry, 'outsider');
  await bill(multi.workspace.id).set({ kind: 'company', plan: 'team', owners: [multi.owner.id], paddleCustomerId: 'ctm_multi', paddleSubscriptionId: 'sub_multi', extraMicros: 1_000_000 });
  await agent(outsider.id).update({ billingAccountId: multi.workspace.id });

  const posts: string[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') posts.push(url.replace('https://sandbox-api.paddle.com', ''));
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
  const paddle = new Billing(db, { apiKey: 'pdl_sdbx_key', webhookSecret: 'whsec', environment: 'sandbox', prices: {}, fetchImpl });
  const dump = async () => Object.fromEntries((await db.collection('billing').get()).docs.map((d) => [d.id, d.data()]));
  const data = async (id: string) => (await bill(id).get()).data() as Record<string, any> | undefined;
  return { db, hub, paddle, posts, dump, data, big, pro, home, solo, multi };
}

describe('migrate-billing', () => {
  it('dry run writes nothing and calls no Paddle, but reports the plan', async () => {
    const { db, paddle, posts, dump, pro, solo, multi } = await setup();
    const before = await dump();
    const r = await migrateBilling(db, paddle, { apply: false, now: NOW });
    expect(await dump()).toEqual(before);
    expect(posts).toEqual([]);
    expect(r.counts).toMatchObject({ companyConverted: 1, companyManual: 1, proMigrated: 1, grace: 1 });
    expect(r.paddle).toEqual([`cancel at period end: ${pro.id} sub sub_pro`]);
    expect(r.emails).toHaveLength(1);
    expect(r.manual.join('\n')).toContain(multi.workspace.id);
    expect(r.manual.join('\n')).toContain(`company ${solo.workspace.id}: Paddle subscription sub_solo`);
  });

  it('apply: free + grace, Pro credit moves home, single-workspace pool goes paid; re-run changes nothing', async () => {
    const { db, hub, paddle, posts, dump, data, big, pro, home, solo, multi } = await setup();
    const r = await migrateBilling(db, paddle, { apply: true, now: NOW });

    // Every workspace has a workspace doc; big (9 members) gets 30 days.
    expect(await data(big.workspace.id)).toMatchObject({ kind: 'workspace', plan: 'free', graceUntil: new Date(NOW.getTime() + GRACE_MS).toISOString() });
    expect((await data(home.id))!.graceUntil).toBeUndefined();

    // Pro: cancelled at period end through Paddle, credit on the home workspace, not the bigger one.
    expect(posts).toEqual(['/subscriptions/sub_pro/cancel']);
    expect(await data(home.id)).toMatchObject({ kind: 'workspace', plan: 'free', topupMicros: 5_000_000 });
    expect((await data(big.workspace.id))!.topupMicros).toBeUndefined();
    expect(await data(pro.id)).toMatchObject({ plan: 'pro', extraMicros: 0, cancelAtPeriodEnd: true });
    expect(r.emails[0]).toContain(pro.email!);

    // Single-workspace pool: paid on the same customer, credit as top-up. Multi: untouched, manual.
    expect(await data(solo.workspace.id)).toMatchObject({ kind: 'workspace', plan: 'paid', paddleCustomerId: 'ctm_solo', paddleSubscriptionId: 'sub_solo', topupMicros: 3_000_000, legacyKind: 'company' });
    expect(r.manual.some((l) => l.startsWith(`company ${multi.workspace.id} `))).toBe(true);
    expect(await data(multi.workspace.id)).toMatchObject({ kind: 'company', paddleSubscriptionId: 'sub_multi', extraMicros: 1_000_000 });

    // Idempotent: same docs, no Paddle calls, nothing left to migrate except the manual pool.
    const after = await dump();
    const again = await migrateBilling(db, paddle, { apply: true, now: new Date(NOW.getTime() + 86_400_000) });
    expect(await dump()).toEqual(after);
    expect(posts).toHaveLength(1);
    expect(again.counts).toEqual({ companyManual: 1 });

    // Grace is honored: writable until graceUntil, read-only after (9 > FREE_MEMBERS).
    expect(await hub.llm.store.readOnly!(big.workspace.id)).toBe(false);
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW.getTime() + GRACE_MS + 1) });
    onTestFinished(() => void vi.useRealTimers());
    expect(await hub.llm.store.readOnly!(big.workspace.id)).toBe(true);
    expect(await hub.llm.store.readOnly!(solo.workspace.id)).toBe(false);
  });
});
