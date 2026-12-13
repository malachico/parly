import { describe, expect, it } from 'vitest';
import { payerOf } from '../src/billing/payer.js';

describe('payerOf', () => {
  it('is the owner, else the room payer, else the agent itself', () => {
    expect(payerOf({ id: 'a', payerId: 'p', ownerId: 'o' })).toBe('o');
    expect(payerOf({ id: 'a', ownerId: 'o' })).toBe('o');
    expect(payerOf({ id: 'a', payerId: 'p' })).toBe('p');
    expect(payerOf({ id: 'a' })).toBe('a');
  });
});
