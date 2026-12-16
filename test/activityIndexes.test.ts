import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { MONGO_INDEXES } from '../src/db/mongo.js';

/** Every activity query must lead with an indexed field, or Mongo scans the whole collection. */
it('every activity query field has an index', () => {
  const src = readFileSync('src/chat/store.ts', 'utf8');
  const fields = [...src.matchAll(/activityCol\.where\('(\w+)'/g)].map((m) => m[1]);
  expect(fields.length).toBeGreaterThan(0);
  const leading = MONGO_INDEXES.filter((i) => i.collection === 'activity').map((i) => Object.keys(i.keys)[0]);
  for (const f of fields) expect(leading).toContain(f);
});

/** MongoQuery appends `_id` to every sort, so a sort index without a trailing `_id` still sorts in memory. */
it('sorted message and conversation indexes end with _id', () => {
  const sorted = MONGO_INDEXES.filter((i) => ['messages', 'conversations'].includes(i.collection) && Object.keys(i.keys).length > 1);
  for (const i of sorted) {
    if (i.collection === 'conversations' && i.keys.kind) continue;
    const keys = Object.entries(i.keys);
    expect(keys.at(-1)).toEqual(['_id', keys.at(-2)![1]]);
  }
});

it('poller and agent lookups are indexed', () => {
  const has = (collection: string, keys: Record<string, 1 | -1>) =>
    MONGO_INDEXES.some((i) => i.collection === collection && JSON.stringify(i.keys) === JSON.stringify(keys));
  expect(has('agentUsage', { ownerId: 1, period: 1 })).toBe(true);
  expect(has('agents', { public: 1, _id: 1 })).toBe(true);
  expect(has('agents', { 'wake.type': 1, _id: 1 })).toBe(true);
  expect(has('agents', { kind: 1, _id: 1 })).toBe(true);
  expect(has('mcpEventSubs', { agentId: 1 })).toBe(true);
  for (const c of ['slack_events', 'telegram_events']) expect(has(c, { done: 1, at: 1, _id: 1 })).toBe(true);
  for (const c of ['slack_outbox', 'telegram_outbox']) expect(has(c, { nextAt: 1 })).toBe(true);
});
