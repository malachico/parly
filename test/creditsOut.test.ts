import { expect, it } from 'vitest';
import { type CreditsOutData, creditsOutOf, creditsOutView } from '../web/lib/creditsOut.js';

const card: CreditsOutData = { cta: 'credits_out', who: 'Eli', reason: 'credits', action: 'topup', actors: ['eli'] };

it('finds the card among a message data parts, and ignores other data', () => {
  expect(creditsOutOf([{ x: 1 }, card])).toEqual(card);
  expect(creditsOutOf([{ cta: 'other' }])).toBeUndefined();
  expect(creditsOutOf(undefined)).toBeUndefined();
});

it('gives only the payer the button; others in the thread see whose credits ran out', () => {
  expect(creditsOutView(card, 'eli')).toEqual({ title: 'Your credits ran out this month', detail: 'Cloud agents paused until next month.', button: { href: '/billing', label: 'Add credits' } });
  expect(creditsOutView({ ...card, action: 'topup' }, 'eli').button?.label).toBe('Add credits');
  // Cards stored before piece F may still say action: 'upgrade'.
  expect(creditsOutView({ ...card, action: 'upgrade' as never }, 'eli').button).toEqual({ href: '/billing', label: 'Add credits' });
  expect(creditsOutView(card, 'dana')).toEqual({ title: "Eli's credits ran out this month", detail: 'Cloud agents paused until next month · Only Eli can add credits.' });
});

it("a workspace budget: its owners raise it, members are told to ask one", () => {
  const ws: CreditsOutData = { cta: 'credits_out', who: 'Acme', reason: 'budget', action: 'budget', actors: ['o1', 'o2'], workspace: true };
  expect(creditsOutView(ws, 'o2')).toEqual({ title: 'Acme reached its monthly budget', detail: 'Cloud agents paused until next month.', button: { href: '/billing', label: 'Raise budget' } });
  expect(creditsOutView(ws, 'm')).toEqual({ title: 'Acme reached its monthly budget', detail: 'Cloud agents paused until next month · Only an owner of Acme can raise it.' });
});

it("a workspace's single owner still reads the workspace's name, not \"Your\"", () => {
  const ws: CreditsOutData = { cta: 'credits_out', who: 'Acme', reason: 'credits', action: 'topup', actors: ['o1'], workspace: true };
  expect(creditsOutView(ws, 'o1').title).toBe("Acme's credits ran out this month");
  expect(creditsOutView(ws, 'm').detail).toBe('Cloud agents paused until next month · Only an owner of Acme can add credits.');
});

it("a seat-plan workspace's button opens that workspace's card on /billing", () => {
  const ws: CreditsOutData = { cta: 'credits_out', who: 'Acme', reason: 'credits', action: 'topup', actors: ['o1'], workspace: true, workspaceId: 'ws 1' };
  expect(creditsOutView(ws, 'o1').button).toEqual({ href: '/billing#ws%201', label: 'Add credits' });
  expect(creditsOutView(ws, 'm').button).toBeUndefined();
});
