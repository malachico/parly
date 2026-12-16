import { describe, expect, it } from 'vitest';
import { accountFlags, dayBuckets, funnel, mrrCents, weekBuckets, type AccountInput } from '../src/admin/dashboard.js';

const now = Date.parse('2026-12-16T12:00:00Z');
const DAY = 86_400_000;

describe('admin dashboard math', () => {
  it('fills 30 daily buckets oldest first and drops days outside', () => {
    const b = dayBuckets([{ day: '2026-12-16', count: 2 }, { day: '2026-12-16', count: 3 }, { day: '2026-11-17', count: 1 }, { day: '2026-11-16', count: 9 }], now);
    expect(b).toHaveLength(30);
    expect(b[0]).toEqual({ day: '2026-11-17', count: 1 });
    expect(b[29]).toEqual({ day: '2026-12-16', count: 5 });
    expect(b.reduce((s, x) => s + x.count, 0)).toBe(6);
  });

  it('puts signups in 12 weekly buckets, today in the last, 84 days back in none', () => {
    const b = weekBuckets(['2026-12-16T23:59:00Z', '2026-12-10T00:00:00Z', '2026-12-09T23:59:59Z', '2026-09-24T00:00:00Z', '2026-09-23T23:00:00Z', 'bad'], now);
    expect(b).toHaveLength(12);
    expect(b[11]).toEqual({ week: '2026-12-10', count: 2 });
    expect(b[10]!.count).toBe(1);
    expect(b[0]).toEqual({ week: '2026-09-24', count: 1 });
  });

  it('lists the funnel steps in order', () => {
    expect(funnel({ people: 10, connected: 6, sent: 4, team: 2, paid: 1 }).map((s) => s.count)).toEqual([10, 6, 4, 2, 1]);
  });

  it('flags accounts', () => {
    const base: AccountInput = { createdAt: '2025-01-01T00:00:00Z', msgs7d: 5, msgsPrev7d: 5, activeBefore: true, seatsUsed: 1, seatsMax: 10, agents: 1 };
    expect(accountFlags(base, now, 30)).toEqual([]);
    expect(accountFlags({ ...base, createdAt: new Date(now - 29 * DAY).toISOString() }, now, 30)).toEqual(['new']);
    expect(accountFlags({ ...base, msgs7d: 10, msgsPrev7d: 6 }, now, 30)).toEqual(['growing']);
    expect(accountFlags({ ...base, msgs7d: 9, msgsPrev7d: 0 }, now, 30)).toEqual([]);
    expect(accountFlags({ ...base, seatsUsed: 8 }, now, 30)).toEqual(['near_limit']);
    expect(accountFlags({ ...base, usedMicros: 80, capMicros: 100 }, now, 30)).toEqual(['near_limit']);
    expect(accountFlags({ ...base, msgs7d: 0 }, now, 30)).toEqual(['quiet']);
    expect(accountFlags({ ...base, graceUntil: new Date(now + 6 * DAY).toISOString() }, now, 30)).toEqual(['grace_ends']);
    expect(accountFlags({ ...base, graceUntil: new Date(now + 8 * DAY).toISOString() }, now, 30)).toEqual([]);
    expect(accountFlags({ ...base, agents: 0 }, now, 30)).toEqual(['never_connected']);
  });

  it('computes MRR only for paying workspaces', () => {
    const m = { person: 1000, agent: 500 };
    const y = { person: 800, agent: 400 };
    const seats = { person: 3, agent: 2 };
    expect(mrrCents({ plan: 'paid', paddleSubscriptionId: 's' }, seats, m, y)).toBe(4000);
    expect(mrrCents({ plan: 'paid', paddleSubscriptionId: 's', interval: 'year', prepaid: { person: 5, agent: 0 } }, seats, m, y)).toBe(4800); // 5 prepaid people + 2 agents past prepaid
    expect(mrrCents({ plan: 'paid', paddleSubscriptionId: 's', comp: true }, seats, m, y)).toBe(0);
    expect(mrrCents({ plan: 'paid' }, seats, m, y)).toBe(0);
    expect(mrrCents(undefined, seats, m, y)).toBe(0);
  });
});
