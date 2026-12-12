import { expect, it } from 'vitest';
import { MongoTopologyClosedError } from 'mongodb';
import { createMongoDb } from '../src/db/mongo.js';
import { testDb } from './helpers.js';

// Its own pool (distinct URI), so the shared test client is left alone; the database is this run's (dropped at the end).
// The env swap keeps it on the test-only no-TLS rule (CI Mongo is host `mongo`, plain TCP); `local` is fixed at construction.
const ownDb = (app: string) => {
  const dbName = (testDb() as unknown as { mongoDb: { databaseName: string } }).mongoDb.databaseName;
  const previous = process.env.TEST_MONGODB_URI!;
  const uri = `${previous}${previous.includes('?') ? '&' : '?'}appName=${app}`;
  process.env.TEST_MONGODB_URI = uri;
  try { return createMongoDb(uri, dbName); } finally { process.env.TEST_MONGODB_URI = previous; }
};

it('a closed topology gets a fresh client, and the next call succeeds', async () => {
  const db = ownDb('recover');
  try {
    // Past serverSelectionTimeoutMS, so a slow first connect fails as a driver error, not a lost race with the timer.
    await db.ping(15_000);
    const before = db.client;
    // The 2026-12-12 state: a topology closed but still attached, so every op throws MongoTopologyClosedError.
    await (before as unknown as { topology: { close(): Promise<void> } }).topology.close();
    await expect(db.execute(() => db.mongoDb.collection('x').findOne({}))).rejects.toThrow(/MongoTopologyClosedError/);
    expect(db.client).not.toBe(before);
    await expect(db.execute(() => db.mongoDb.collection('x').findOne({}))).resolves.toBeNull();
    await db.ping(15_000);
  } finally {
    await db.terminate();
  }
});

it('a client closed by terminate() stays closed', async () => {
  const db = ownDb('terminated');
  await db.ping(15_000);
  await db.terminate();
  const closed = db.client;
  for (let i = 0; i < 2; i++) {
    await expect(db.execute(() => db.mongoDb.collection('x').insertOne({ late: true }))).rejects.toThrow(/MongoNotConnectedError/);
  }
  // Even an in-flight op that saw the topology close during shutdown does not bring the client back.
  db.recover(new MongoTopologyClosedError(), closed);
  expect(db.client).toBe(closed);
});
