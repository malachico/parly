import { randomBytes } from 'node:crypto';
import { MongoClient } from 'mongodb';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext { testDbRun: string }
}

/** Fails fast when the test replica set is not reachable; drops this run's databases at the end. */
export default async function setup(project: TestProject) {
  const uri = process.env.TEST_MONGODB_URI;
  if (!uri) throw new Error('TEST_MONGODB_URI is not set. Start a disposable MongoDB replica set (see docs/development.md "Testing").');
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5_000 });
  try { await client.db().command({ ping: 1 }); }
  catch (error) { await client.close(); throw new Error('Test MongoDB replica set is not reachable', { cause: error }); }
  // Unique per run, so concurrent runs (or CI shards) sharing one server never collide.
  const run = randomBytes(4).toString('hex');
  project.provide('testDbRun', run);
  return async () => {
    try {
      const { databases } = await client.db().admin().listDatabases({ nameOnly: true });
      // allSettled: one slow or pending drop must not fail a green suite.
      await Promise.allSettled(databases.filter((d) => d.name.startsWith(`test_${run}_`)).map((d) => client.db(d.name).dropDatabase()));
    } finally { await client.close(); }
  };
}
