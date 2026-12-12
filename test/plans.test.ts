import { expect, it } from 'vitest';
import { ANNUAL_SEAT_PRICE_CENTS, SEAT_PRICE_CENTS } from '../src/billing/store.js';
import { FREE_MEMBERS } from '../src/registry/workspaces.js';
import { PLANS, SEAT_PLAN } from '../web/lib/plans.js';

it('the pricing page keeps the legacy plans until the seat gate opens', () => {
  expect(PLANS.map((p) => [p.name, p.price])).toEqual([
    ['Free', '$0'],
    ['Pro', '$20'],
    ['Team', '$25'],
  ]);
});

it('seat prices shown on the web match what the hub charges', () => {
  expect(SEAT_PLAN.freeMembers).toBe(FREE_MEMBERS);
  for (const kind of ['person', 'agent'] as const) {
    expect(SEAT_PLAN.monthly[kind] * 100).toBe(SEAT_PRICE_CENTS[kind]);
    expect(SEAT_PLAN.annual[kind] * 100).toBe(ANNUAL_SEAT_PRICE_CENTS[kind]);
  }
});
