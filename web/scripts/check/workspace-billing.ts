import assert from 'node:assert/strict';
import type { WorkspaceBillingView } from '../../lib/hub-types';
import { billingLine, billingTotals, workspaceBillingHref } from '../../lib/workspaceBilling';

const view = (o: Partial<WorkspaceBillingView> = {}): WorkspaceBillingView => ({
  workspaceId: 'w1', plan: 'paid', status: 'active', goodStanding: true, cancelAt: null, managed: true, comp: false, period: '2026-12',
  capMicros: 20e6, usedMicros: 5e6, topupMicros: 0, paygCapMicros: 0, paygMicros: 0, ...o,
});
const ws = { participants: { count: 6, max: null, plan: 'paid' } };

// The Manage button opens the workspace's section on /billing.
assert.equal(workspaceBillingHref('w 1'), '/billing#w%201');

// Healthy: plan · members · credits left (cap - used + top-ups; 100 credits = $1).
assert.deepEqual(billingLine(view({ topupMicros: 1e6 }), ws), { tone: 'ok', text: 'Paid plan · 6 members · 1,600 credits left' });
assert.equal(billingLine(view({ plan: 'free' }), { participants: { count: 3, max: 8 } }).text, 'Free plan · 3 of 8 members · 1,500 credits left');

// Problems replace the summary, worst first.
assert.equal(billingLine(view({ usedMicros: 20e6 }), ws).text, 'Credits ran out: cloud agents are paused');
assert.equal(billingLine(view({ usedMicros: 25e6 }), ws).tone, 'bad', 'overspend still reads as out');
assert.equal(billingLine(view({ usedMicros: 20e6, status: 'past_due' }), ws).text, 'Payment failed: update your card to keep the plan');
assert.equal(billingLine(view({ status: 'past_due' }), { ...ws, readOnly: true }).tone, 'bad');
assert.match(billingLine(view({ status: 'past_due' }), { ...ws, readOnly: true }).text, /^Read-only/);
assert.match(billingLine(view({ plan: 'free' }), { ...ws, graceUntil: '2026-12-20T00:00:00Z' }).text, /^Over 8 free members: read-only from /);

// Pay-as-you-go with room left: credits used up is not an error.
const payg = billingLine(view({ usedMicros: 20e6, paygCapMicros: 10e6, paygMicros: 2e6 }), ws);
assert.equal(payg.tone, 'ok');
assert.match(payg.text, /pay-as-you-go on$/);
assert.equal(billingLine(view({ usedMicros: 20e6, paygCapMicros: 10e6, paygMicros: 10e6 }), ws).tone, 'bad', 'cap reached');

// Cancelling: still a summary, with the end date, as a warning.
const cancel = billingLine(view({ status: 'cancelling', cancelAt: '2027-01-01T00:00:00Z' }), ws);
assert.equal(cancel.tone, 'warn');
assert.match(cancel.text, /· ends /);

// No view (hub call failed): still a line from the workspace alone.
assert.equal(billingLine(undefined, ws).text, 'Paid plan · 6 members');

// Totals across owned workspaces.
assert.deepEqual(
  billingTotals([{ ws, view: view() }, { ws: { participants: { count: 2, max: 8 } }, view: view({ plan: 'free', usedMicros: 20e6 }) }]),
  { workspaces: 2, members: 8, paid: 1, leftUsd: 15, problems: 1 },
);
