import { expect, it } from 'vitest';
import { followMongo, watch } from '../src/chat/notifier.js';
import type { MongoDatabase } from '../src/db/mongo.js';
import { testDb } from './helpers.js';

it("a message written by another instance wakes this one's waits through the change stream", async () => {
  const db = testDb() as MongoDatabase;
  const w = watch((c) => c.conversationId === 'channel:far' && c.channelId === 'far');
  const stop = followMongo(db.mongoDb);
  try {
    // A raw write, as another instance's store makes it: no changed() on this bus. Retried, since the stream opens lazily.
    let woke = false;
    void w.next(30_000).then(() => { woke = true; });
    for (let i = 0; i < 50 && !woke; i++) {
      await db.mongoDb.collection<{ _id: string }>('messages').insertOne({ _id: `m${i}`, conversationId: 'channel:far', channelId: 'far' } as never);
      await new Promise((r) => setTimeout(r, 200));
    }
    expect(woke).toBe(true);
  } finally {
    stop();
    w.close();
  }
});
