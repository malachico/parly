import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { describe, expect, inject, it } from 'vitest';
import { Billing } from '../src/billing/billing.js';
import { migratePersonalCredits, migrationCsv, migrationTotals, unspentPerTopup } from '../src/billing/migratePersonal.js';
import { createMongoDb } from '../src/db/mongo.js';
import type { Database } from '../src/db/types.js';
import { Registry } from '../src/registry/registry.js';
import { testDb, testPerson } from './helpers.js';

// Billing PR 2 (docs/design/billing-one-balance.md §6 row 2): the personal balance moves to the home workspace.

const BOUGHT_1 = '2026-10-01T00:00:00.000Z';
const BOUGHT_2 = '2026-11-01T00:00:00.000Z';
const MIGRATED = '2026-12-20T00:00:00.000Z';
const LAPSED = '2026-12-01T00:00:00.000Z';

const doc = async (db: Database, col: string, id: string) => (await db.collection(col).doc(id).get()).data() as any;
const store = (db: Database) => new Billing(db, { apiKey: 'k', webhookSecret: 'w', environment: 'sandbox', prices: {} } as any).store;

/** A person who bought 10 then 5 credits-worth and has 8 left: the 5 is unspent, 3 of the 10 is. */
async function buyer(db: Database, txnSuffix = '') {
  const registry = new Registry(db);
  const person = await testPerson(registry);
  const ws = (await registry.homeWorkspace(person.id)) ?? (await registry.createWorkspace(person, 'home'));
  await db.collection('billing').doc(person.id).set({ ownerId: person.id, plan: 'free', extraMicros: 8_000_000 });
  await db.collection('paddleEvents').doc(`topup_txn_1${txnSuffix}`).set({ ownerId: person.id, micros: 10_000_000, scale: 1, at: BOUGHT_1 });
  await db.collection('paddleEvents').doc(`topup_txn_2${txnSuffix}`).set({ ownerId: person.id, micros: 5_000_000, scale: 1, at: BOUGHT_2 });
  return { registry, person, ws };
}

describe('unspentPerTopup', () => {
  it('assigns the balance to the newest purchases first', () => {
    const got = unspentPerTopup(
      [
        { id: 'a', micros: 10, at: BOUGHT_1 },
        { id: 'b', micros: 5, at: BOUGHT_2 },
      ],
      8,
    );
    expect(Object.fromEntries(got)).toEqual({ a: 3, b: 5 });
    expect(Object.fromEntries(unspentPerTopup([{ id: 'a', micros: 10 }], -4))).toEqual({ a: 0 });
  });
});

describe('migratePersonalCredits', () => {
  it('a dry run reports the move and writes nothing', async () => {
    const db = testDb();
    const { person, ws } = await buyer(db);
    const rows = await migratePersonalCredits(db, { now: () => MIGRATED });
    expect(rows).toEqual([expect.objectContaining({ personId: person.id, status: 'moved', target: ws.id, extraMicros: 8_000_000, repointedTopups: 2, flagged: false })]);
    expect(await doc(db, 'billing', person.id)).toMatchObject({ extraMicros: 8_000_000 });
    expect((await doc(db, 'billing', person.id)).migratedAt).toBeUndefined();
    expect(await doc(db, 'billing', ws.id)).toBeUndefined();
    expect(await doc(db, 'paddleEvents', 'topup_txn_1')).toMatchObject({ ownerId: person.id, micros: 10_000_000 });
  });

  it('a dry run takes no transaction locks, so it is read-only on a live database', async () => {
    const db = testDb();
    const { person, ws } = await buyer(db);
    await db.collection('billing').doc(ws.id).set({ ownerId: ws.id, kind: 'workspace', plan: 'free', topupMicros: 0 });
    const raw = (db as any).mongoDb;
    const locksBefore = await raw.collection('_txlocks').countDocuments();
    await migratePersonalCredits(db);
    expect(await raw.collection('_txlocks').countDocuments()).toBe(locksBefore);
    for (const col of ['billing', 'agents', 'workspaces', 'paddleEvents']) {
      expect(await raw.collection(col).countDocuments({ _txLock: { $exists: true } }), col).toBe(0);
    }
    expect((await doc(db, 'billing', person.id)).migratedAt).toBeUndefined();
  });

  it('takes the move time per person, so a workspace that lapses mid-run still gets the credit as live', async () => {
    const db = testDb();
    const a = await buyer(db, 'a');
    const b = await buyer(db, 'b');
    const second = a.person.id > b.person.id ? a : b;
    const suffix = second === a ? 'a' : 'b';
    const runStart = Date.parse(MIGRATED);
    const hour = 3_600_000;
    // The second person's workspace lapses after the run starts but before that person is migrated.
    const lapsedMidRun = new Date(runStart + 1.5 * hour).toISOString();
    await db.collection('billing').doc(second.ws.id).set({ ownerId: second.ws.id, kind: 'workspace', plan: 'free', frozenAt: lapsedMidRun, frozenTopupMicros: 2_000_000 });
    let calls = 0;
    await migratePersonalCredits(db, { apply: true, now: () => new Date(runStart + ++calls * hour).toISOString() });

    expect((await doc(db, 'paddleEvents', `topup_txn_2${suffix}`)).at > lapsedMidRun).toBe(true);
    await store(db).handleAdjustmentEvent('a1', 'adjustment.updated', undefined, 'adj_1', `txn_2${suffix}`, 'approved', 'refund', 5_000_000, '2026-12-22T00:00:00.000Z');
    expect(await doc(db, 'billing', second.ws.id)).toMatchObject({ topupMicros: 3_000_000, frozenTopupMicros: 2_000_000 });
  });

  it('takes the move time after reading the workspace, so a lapse just before the read leaves the credit live', async () => {
    const db = testDb();
    const { ws } = await buyer(db);
    let time = Date.parse(MIGRATED);
    const lapsedAt = new Date(time + 1_000).toISOString();
    const runTransaction = db.runTransaction.bind(db);
    let lapsed = false;
    const lapseBeforeFirstRead = async () => {
      if (lapsed) return;
      lapsed = true;
      await db.collection('billing').doc(ws.id).set({ ownerId: ws.id, kind: 'workspace', plan: 'free', frozenAt: lapsedAt, frozenTopupMicros: 2_000_000 });
      time += 2_000;
    };
    db.runTransaction = ((fn: (tx: any) => Promise<unknown>) =>
      runTransaction((tx: any) => {
        const get = tx.get.bind(tx);
        tx.get = async (target: unknown) => {
          await lapseBeforeFirstRead();
          return get(target);
        };
        return fn(tx);
      })) as typeof db.runTransaction;
    await migratePersonalCredits(db, { apply: true, now: () => new Date(time).toISOString() });
    db.runTransaction = runTransaction;

    expect(lapsed).toBe(true);
    expect((await doc(db, 'paddleEvents', 'topup_txn_2')).at > lapsedAt).toBe(true);
    await store(db).handleAdjustmentEvent('a1', 'adjustment.updated', undefined, 'adj_1', 'txn_2', 'approved', 'refund', 5_000_000, '2026-12-22T00:00:00.000Z');
    expect(await doc(db, 'billing', ws.id)).toMatchObject({ topupMicros: 3_000_000, frozenTopupMicros: 2_000_000 });
  });

  it('moves the balance to the home workspace and re-points top-ups at their unspent part; a second run changes nothing', async () => {
    const db = testDb();
    const { person, ws } = await buyer(db);
    await db.collection('billing').doc(ws.id).set({ ownerId: ws.id, kind: 'workspace', plan: 'free', topupMicros: 1_000_000 });

    const first = await migratePersonalCredits(db, { apply: true, now: () => MIGRATED });
    expect(first[0]).toMatchObject({ status: 'moved', target: ws.id });
    const after = {
      ws: await doc(db, 'billing', ws.id),
      person: await doc(db, 'billing', person.id),
      t1: await doc(db, 'paddleEvents', 'topup_txn_1'),
      t2: await doc(db, 'paddleEvents', 'topup_txn_2'),
    };
    expect(after.ws).toMatchObject({ kind: 'workspace', plan: 'free', topupMicros: 9_000_000 });
    expect(after.person).toMatchObject({ extraMicros: 0, migratedAt: MIGRATED, migratedTo: ws.id, migratedMicros: 8_000_000 });
    expect(after.t1).toMatchObject({ ownerId: ws.id, micros: 3_000_000, scale: 1, at: MIGRATED });
    expect(after.t2).toMatchObject({ ownerId: ws.id, micros: 5_000_000, scale: 1, at: MIGRATED });

    const second = await migratePersonalCredits(db, { apply: true, now: () => '2026-12-21T00:00:00.000Z' });
    expect(second).toEqual([expect.objectContaining({ personId: person.id, status: 'already', target: ws.id })]);
    expect(await doc(db, 'billing', ws.id)).toEqual(after.ws);
    expect(await doc(db, 'billing', person.id)).toEqual(after.person);
    expect(await doc(db, 'paddleEvents', 'topup_txn_1')).toEqual(after.t1);
  });

  it('a refund after the move debits the workspace, also when the workspace lapsed before the move', async () => {
    const db = testDb();
    const { ws } = await buyer(db);
    await db.collection('billing').doc(ws.id).set({ ownerId: ws.id, kind: 'workspace', plan: 'free', frozenAt: LAPSED, frozenTopupMicros: 2_000_000 });
    await migratePersonalCredits(db, { apply: true, now: () => MIGRATED });

    await store(db).handleAdjustmentEvent('a1', 'adjustment.updated', undefined, 'adj_1', 'txn_2', 'approved', 'refund', 5_000_000, '2026-12-22T00:00:00.000Z');
    expect(await doc(db, 'billing', ws.id)).toMatchObject({ topupMicros: 3_000_000, frozenTopupMicros: 2_000_000 });
    // The spent part of the older purchase is not clawed back twice.
    await store(db).handleAdjustmentEvent('a2', 'adjustment.updated', undefined, 'adj_2', 'txn_1', 'approved', 'refund', 10_000_000, '2026-12-22T00:00:00.000Z');
    expect(await doc(db, 'billing', ws.id)).toMatchObject({ topupMicros: 0, frozenTopupMicros: 2_000_000 });
  });

  it('holds a person who owns no workspace, and a record that is not a person, writing nothing', async () => {
    const db = testDb();
    const { person } = await buyer(db);
    await db.collection('agents').doc(person.id).set({ workspaces: [] }, { merge: true });
    await db.collection('billing').doc('ghost').set({ ownerId: 'ghost', plan: 'paid', extraMicros: 1_000_000, paddleSubscriptionId: 'sub_9' });

    const rows = await migratePersonalCredits(db, { apply: true, now: () => MIGRATED });
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ personId: person.id, status: 'held', heldReason: 'no-owned-workspace' }),
        expect.objectContaining({ personId: 'ghost', status: 'held', heldReason: 'not-a-person', flagged: true }),
      ]),
    );
    expect(await doc(db, 'billing', person.id)).toEqual({ ownerId: person.id, plan: 'free', extraMicros: 8_000_000 });
    expect(await doc(db, 'paddleEvents', 'topup_txn_1')).toMatchObject({ ownerId: person.id, micros: 10_000_000 });
    expect(migrationTotals(rows)).toMatchObject({ records: 2, moved: 0, held: 2, heldMicros: 9_000_000, flagged: ['ghost'] });
    expect(migrationCsv(rows).split('\n')[0]).toBe('personId,plan,extraMicros,paddleSubscriptionId,status,target,heldReason,repointedTopups,flagged');
  });

  it('holds a person whose home workspace id carries a legacy pool record', async () => {
    const db = testDb();
    const { person, ws } = await buyer(db);
    await db.collection('billing').doc(ws.id).set({ ownerId: ws.id, kind: 'company', extraMicros: 4_000_000 });
    const rows = await migratePersonalCredits(db, { apply: true, now: () => MIGRATED });
    expect(rows.find((r) => r.personId === person.id)).toMatchObject({ status: 'held', heldReason: 'workspace-record-not-workspace', target: ws.id });
    expect(await doc(db, 'billing', ws.id)).toEqual({ ownerId: ws.id, kind: 'company', extraMicros: 4_000_000 });
  });
});

describe('scripts/migrate-personal-credits.ts', () => {
  const collectionsAndIndexes = async (db: Database) => {
    const mongo = (db as any).mongoDb;
    const names: string[] = (await mongo.listCollections({}, { nameOnly: true }).toArray()).map((c: { name: string }) => c.name).sort();
    return Promise.all(names.map(async (name) => ({ name, indexes: (await mongo.collection(name).indexes()).map((i: { name: string }) => i.name).sort() })));
  };

  it('builds missing indexes only with --apply', async () => {
    const uri = process.env.TEST_MONGODB_URI!;
    const name = `test_${inject('testDbRun')}_migrate_script`;
    const db = createMongoDb(uri, name, { buildIndexes: false });
    const run = (...args: string[]) =>
      promisify(execFile)('node_modules/.bin/tsx', ['scripts/migrate-personal-credits.ts', ...args], { env: { ...process.env, MONGODB_URI: uri, MONGODB_DB: name } });
    try {
      const { person } = await buyer(db);
      const before = await collectionsAndIndexes(db);
      expect(before.flatMap((c) => c.indexes).every((index) => index === '_id_')).toBe(true);

      const dry = await run();
      expect(dry.stdout).toContain(person.id);
      expect(JSON.parse(dry.stderr)).toMatchObject({ mode: 'dry-run', moved: 1 });
      expect(await collectionsAndIndexes(db)).toEqual(before);

      expect(JSON.parse((await run('--apply')).stderr)).toMatchObject({ mode: 'apply', moved: 1 });
      expect((await collectionsAndIndexes(db)).flatMap((c) => c.indexes)).toContain('paddleSubscriptionId_1');
    } finally {
      await db.terminate();
    }
  }, 60_000);
});
