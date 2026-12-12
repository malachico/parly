import { describe, expect, it } from 'vitest';
import { follow, type StreamEvent, toChange, watch } from '../src/chat/notifier.js';

/** A fake change stream: yields `events`, then fails (`fail`) or waits until closed. */
function fake(events: StreamEvent[], fail: boolean) {
  let closed: () => void = () => {};
  const done = new Promise<void>((r) => { closed = r; });
  return {
    async *[Symbol.asyncIterator]() {
      for (const e of events) yield e;
      if (fail) throw new Error('stream lost');
      await done;
    },
    close: async () => closed(),
  };
}
const ev = (conversationId: string): StreamEvent => ({ ns: { coll: 'messages' }, fullDocument: { conversationId } });
const woke = (w: ReturnType<typeof watch>) => Promise.race([w.next(10_000).then(() => true), new Promise((r) => setTimeout(() => r(false), 200))]);

describe('notifier change stream', () => {
  it('maps stored docs to the Change their writer posts', () => {
    expect(toChange({ ns: { coll: 'messages' }, fullDocument: { conversationId: 'dm:a_b', mentions: ['c'] } })).toEqual({ conversationId: 'dm:a_b', channelId: undefined, participants: ['a', 'b', 'c'] });
    expect(toChange(ev('thread:ch:p1'))).toMatchObject({ channelId: 'ch' });
    expect(toChange({ ns: { coll: 'activity' }, fullDocument: { conversationId: 'channel:ch', channelId: 'ch' } })).toMatchObject({ channelId: 'ch', activity: true });
    expect(toChange({ ns: { coll: 'messages' }, fullDocument: {} })).toBeUndefined();
  });

  it('wakes waits on each event, reopens after an error with a resync, and stops for good', async () => {
    const w = watch((c) => c.conversationId === 'channel:x');
    let opens = 0;
    const stop = follow(() => {
      opens++;
      return opens === 1 ? fake([ev('channel:x')], true) : fake([], false);
    }, 1, 1);
    expect(await woke(w)).toBe(true); // the event
    expect(await woke(w)).toBe(true); // the resync after the reopen
    expect(opens).toBe(2);
    expect(await woke(w)).toBe(false); // the second stream is quiet
    stop();
    await new Promise((r) => setTimeout(r, 20));
    expect(opens).toBe(2);
    w.close();
  });
});

describe('reconnectIfClosed', () => {
  it('reconnects only after MongoTopologyClosedError', async () => {
    const { MongoTopologyClosedError, MongoError } = await import('mongodb');
    const { reconnectIfClosed } = await import('../src/db/mongo.js');
    let calls = 0;
    const client = { connect: async () => { calls++; return undefined as never; } };
    reconnectIfClosed(client, new MongoError('no primary'));
    reconnectIfClosed(client, new Error('x'));
    expect(calls).toBe(0);
    reconnectIfClosed(client, new MongoTopologyClosedError());
    expect(calls).toBe(1);
  });
});
