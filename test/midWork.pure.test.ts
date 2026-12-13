import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs, no types
import { TOOL_CHECK_MS, TURN_IDLE_MS, toolCheckDue, turnActive } from '../plugins/parly/bin/common.mjs';

describe('toolCheckDue', () => {
  const now = 1_000_000_000;
  it('looks when it never looked', () => {
    expect(toolCheckDue({}, now)).toBe(true);
    expect(toolCheckDue(undefined, now)).toBe(true);
  });
  it('looks at most every TOOL_CHECK_MS', () => {
    expect(toolCheckDue({ lastToolCheck: now - 1_000 }, now)).toBe(false);
    expect(toolCheckDue({ lastToolCheck: now - TOOL_CHECK_MS + 1 }, now)).toBe(false);
    expect(toolCheckDue({ lastToolCheck: now - TOOL_CHECK_MS }, now)).toBe(true);
  });
  it('looks at once when the listener flagged news', () => {
    expect(toolCheckDue({ lastToolCheck: now, newsPending: true }, now)).toBe(true);
  });
});

describe('turnActive', () => {
  const now = 1_000_000_000;
  const alive = () => true;
  const dead = () => false;
  it('is off without a turn', () => {
    expect(turnActive(undefined, now, alive)).toBe(false);
    expect(turnActive({ active: false, at: now, owner: 1 }, now, alive)).toBe(false);
    expect(turnActive({ active: true, owner: 1 }, now, alive)).toBe(false);
  });
  it('is on for a recent turn whose session lives', () => {
    expect(turnActive({ active: true, at: now - 1_000, owner: 1 }, now, alive)).toBe(true);
  });
  it('is off once the turn has been quiet for TURN_IDLE_MS (stale flag)', () => {
    expect(turnActive({ active: true, at: now - TURN_IDLE_MS, owner: 1 }, now, alive)).toBe(true);
    expect(turnActive({ active: true, at: now - TURN_IDLE_MS - 1, owner: 1 }, now, alive)).toBe(false);
  });
  it('is off when the session that started it is gone', () => {
    expect(turnActive({ active: true, at: now, owner: 1 }, now, dead)).toBe(false);
  });
});
