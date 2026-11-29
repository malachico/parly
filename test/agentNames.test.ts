import { describe, expect, it } from 'vitest';
import { nextFreeName } from '../src/registry/fields.js';

describe('nextFreeName', () => {
  it('numbers past taken names, ignoring case', () => {
    expect(nextFreeName('Bot', [])).toBe('Bot');
    expect(nextFreeName('Bot', ['bot'])).toBe('Bot 2');
    expect(nextFreeName('Bot', ['Bot', 'Bot 2'])).toBe('Bot 3');
    expect(nextFreeName('Bot 2', ['Bot', 'Bot 2'])).toBe('Bot 3');
    expect(nextFreeName('x'.repeat(64), ['x'.repeat(64)])).toBe(`${'x'.repeat(62)} 2`);
  });
});
