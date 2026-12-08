import { describe, expect, it } from 'vitest';
import { presenceLabel } from '../web/lib/presence.js';

const now = Date.parse('2026-12-08T12:00:00Z');
const daysAgo = (d: number) => new Date(now - d * 86_400_000).toISOString();

describe('presenceLabel', () => {
  // A weekday ("Mon") read as a duration gave "last seen Mon ago".
  it('says days, not a weekday, for something seen days ago', () => {
    expect(presenceLabel({ state: 'quiet', lastSeen: daysAgo(3) }, now).text).toBe('Dozing · last seen 3d ago');
    expect(presenceLabel({ state: 'person', lastSeen: daysAgo(2) }, now).text).toBe('Person · seen 2d ago');
  });
});
