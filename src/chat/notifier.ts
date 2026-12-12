import { EventEmitter } from 'node:events';
import type { Db } from 'mongodb';
import { parseKey } from './chat.js';
import type { MongoDatabase } from '../db/mongo.js';

/** Something changed in a conversation on this instance: a message stored, or someone's live activity there. */
export interface Change {
  conversationId: string;
  channelId?: string;
  participants?: string[];
  activity?: boolean;
}

// One listener per open wait (wait_for_message, a send waiting for its reply, /events, a web stream): no cap.
const bus = new EventEmitter().setMaxListeners(0);

export function changed(c: Change): void {
  bus.emit('change', c);
}

/** Calls `fn` on every change posted on this instance. */
export function onChange(fn: (c: Change) => void): void {
  bus.on('change', fn);
}

/**
 * Wakes a wait loop when a `relevant` change is posted here, or reaches this instance through followMongo, instead of
 * polling the store every second. `next(ms)` still resolves after `ms` (the safety net for a stream that is down, and
 * for what isn't streamed, like read cursors): the loop re-reads either way. Subscribed from the start, so a change
 * that lands while the loop is reading isn't missed. `close()` when done.
 */
export function watch(relevant: (c: Change) => boolean): { next(ms: number): Promise<void>; close(): void } {
  let pending = false;
  let wake: (() => void) | undefined;
  const on = (c: Change) => {
    if (!relevant(c)) return;
    pending = true;
    wake?.();
  };
  // The change stream reopened: it may have missed changes, so every loop re-reads.
  const all = () => {
    pending = true;
    wake?.();
  };
  bus.on('change', on);
  bus.on('resync', all);
  return {
    next: (ms) =>
      new Promise<void>((resolve) => {
        if (pending) {
          pending = false;
          return resolve();
        }
        const timer = setTimeout(() => wake?.(), ms);
        wake = () => {
          clearTimeout(timer);
          wake = undefined;
          pending = false;
          resolve();
        };
      }),
    close: () => {
      bus.off('change', on);
      bus.off('resync', all);
      wake?.();
    },
  };
}

/** A change stream event, trimmed to what followMongo's pipeline keeps. */
export interface StreamEvent {
  ns?: { coll?: string };
  fullDocument?: { conversationId?: string; channelId?: string; participants?: string[]; mentions?: string[]; to?: string[] };
}
type Stream = AsyncIterable<StreamEvent> & { close(): Promise<void> };

/** A stored message or activity doc, as the Change its writer posted on its own instance. */
export function toChange(ev: StreamEvent): Change | undefined {
  const d = ev.fullDocument;
  if (!d?.conversationId) return undefined;
  if (ev.ns?.coll === 'activity') return { conversationId: d.conversationId, channelId: d.channelId, participants: d.participants, activity: true };
  let channelId = d.channelId;
  let dm: string[] = [];
  try {
    const k = parseKey(d.conversationId);
    if (k.kind === 'dm') dm = k.ids;
    else channelId ??= k.channelId;
  } catch {}
  // A thread's participants aren't on the message: its mentions and `to` cover agents outside the channel.
  return { conversationId: d.conversationId, channelId, participants: [...dm, ...(d.mentions ?? []), ...(d.to ?? [])] };
}

/**
 * Feeds every change from `open()` into this instance's bus, so a post on another Cloud Run instance wakes waits here
 * at once. On any error it logs, backs off (up to maxMs) and reopens, waking every loop to re-read what the gap missed;
 * the poll in watch() covers the gap. Returns stop().
 */
export function follow(open: () => Stream, minMs = 1000, maxMs = 30_000, onError?: (err: unknown) => void): () => void {
  let stopped = false;
  let stream: Stream | undefined;
  let retry: (() => void) | undefined;
  void (async () => {
    let delay = minMs;
    for (let attempt = 0; !stopped; attempt++) {
      try {
        stream = open();
        if (attempt) bus.emit('resync');
        for await (const ev of stream) {
          delay = minMs;
          const c = toChange(ev);
          if (c) changed(c);
        }
        if (!stopped) console.warn('change stream ended; reopening');
      } catch (err) {
        if (!stopped) console.error(`change stream failed; reopening in ${delay}ms (waits poll meanwhile)`, err);
        onError?.(err);
      }
      await stream?.close().catch(() => {});
      if (stopped) break;
      await new Promise<void>((r) => {
        const t = setTimeout(r, delay);
        retry = () => {
          clearTimeout(t);
          r();
        };
      });
      delay = Math.min(delay * 2, maxMs);
    }
  })();
  return () => {
    stopped = true;
    retry?.();
    void stream?.close().catch(() => {});
  };
}

/** follow() on a Mongo replica set's new messages and activity (Atlas is one). Needs no index: a stream tails the oplog. */
export function followMongo(db: MongoDatabase): () => void {
  const pipeline = [
    { $match: { 'ns.coll': { $in: ['messages', 'activity'] }, operationType: { $in: ['insert', 'replace'] } } },
    { $project: { ns: 1, 'fullDocument.conversationId': 1, 'fullDocument.channelId': 1, 'fullDocument.participants': 1, 'fullDocument.mentions': 1, 'fullDocument.to': 1 } },
  ];
  let open: Db | undefined;
  return follow(() => (open = db.mongoDb).watch<never, StreamEvent>(pipeline), undefined, undefined, (err) => db.recover(err, open?.client));
}
