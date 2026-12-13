import { describe, expect, it } from 'vitest';
import { activityAge, activityShows, formatActivityLine, nextActivityTick } from '../web/lib/activityLine.js';
import type { ActivityItem } from '../web/lib/hub-types.js';

const now = Date.parse('2026-12-13T12:00:00Z');
const ago = (s: number) => new Date(now - s * 1000).toISOString();
const item = (state: ActivityItem['state'], atS: number, extra: Partial<ActivityItem> = {}): ActivityItem => ({ agentId: 'a1', state, at: ago(atS), ...extra });
const line = (a: ActivityItem, opts: { max?: number; private?: boolean } = {}) => formatActivityLine(a, 'Compi', { now, ...opts });

describe('activityAge', () => {
  it('says just now under 10s, then seconds, minutes, hours', () => {
    expect(activityAge(9_000)).toBe('just now');
    expect(activityAge(10_000)).toBe('10s');
    expect(activityAge(59_000)).toBe('59s');
    expect(activityAge(60_000)).toBe('1m');
    expect(activityAge(5 * 60_000)).toBe('5m');
    expect(activityAge(30 * 60_000)).toBe('30m');
    expect(activityAge(65 * 60_000)).toBe('1h 5m');
    expect(activityAge(120 * 60_000)).toBe('2h');
  });
});

describe('formatActivityLine', () => {
  it('waking, under 2 min', () => {
    const l = line(item('waking', 30, { source: 'wake' }));
    expect(l).toMatchObject({ text: 'Waking Compi…', label: 'Waking Compi.', tone: 'live', source: 'Source: Parly sent a wake' });
  });

  it('waking for 2 min or more reads as not picked up', () => {
    const l = line(item('waking', 180));
    expect(l.text).toBe("Compi hasn't picked this up · woken 3m ago");
    expect(l.tone).toBe('stuck');
    expect(l.label).toBe("Compi hasn't picked this up. Woken 3 minutes ago.");
  });

  it('reading', () => {
    const l = line(item('reading', 20, { source: 'inbox' }));
    expect(l.text).toBe('Compi picked this up · 20s ago');
    expect(l.label).toBe('Compi picked this up 20 seconds ago.');
    expect(l.source).toBe('Source: Parly delivered your message');
  });

  it('never says "just now ago"', () => {
    expect(line(item('reading', 9)).text).toBe('Compi picked this up · just now');
  });

  it('working with text, fresh', () => {
    const l = line(item('working', 20, { text: 'Searching the web…', source: 'status' }));
    expect(l.text).toBe('Compi · Searching the web · 20s ago');
    expect(l.label).toBe('Compi is working: Searching the web. Last update 20 seconds ago.');
    expect(l.tone).toBe('live');
    expect(l.source).toBe('Source: the agent said so');
  });

  it('working without text, fresh', () => {
    expect(line(item('working', 59, { source: 'tool' }))).toMatchObject({ text: 'Compi is working · 59s ago', tone: 'live', source: 'Source: Parly saw this tool call' });
  });

  it('working goes quiet at 5 min, with the last text', () => {
    expect(line(item('working', 299, { text: 'Running tests' })).tone).toBe('live');
    const l = line(item('working', 300, { text: 'Running tests' }));
    expect(l.tone).toBe('quiet');
    expect(l.text).toBe('Compi · no update for 5m · last: Running tests');
    expect(l.label).toBe('Compi is working, no update for 5 minutes. Last: Running tests.');
    expect(line(item('working', 30 * 60)).text).toBe('Compi · no update for 30m');
  });

  it('private to the viewer keeps the text out', () => {
    const l = line(item('working', 20, { text: 'secret plans' }), { private: true });
    expect(l.text).toBe('Compi · working in a private conversation · 20s ago');
    expect(l.label).not.toContain('secret');
  });

  it('says when a run of over a minute started', () => {
    const l = line(item('working', 20, { since: ago(6 * 60) }));
    expect(l.text).toBe('Compi is working · 20s ago · started 6m ago');
    expect(l.label).toContain('Started 6 minutes ago.');
    expect(line(item('working', 20, { since: ago(60) })).text).toBe('Compi is working · 20s ago');
  });

  it('shortens: started first, then the last: tail, then the text', () => {
    const quiet = item('working', 600, { text: 'Refactoring the billing module', since: ago(3600) });
    expect(line(quiet).text).toBe('Compi · no update for 10m · last: Refactoring the billing module · started 1h ago');
    expect(line(quiet, { max: 70 }).text).toBe('Compi · no update for 10m · last: Refactoring the billing module');
    expect(line(quiet, { max: 40 }).text).toBe('Compi · no update for 10m');
    const fresh = item('working', 20, { text: 'Refactoring the billing module carefully', since: ago(3600) });
    expect(line(fresh, { max: 40 }).text).toBe('Compi · Refactoring the billi… · 20s ago');
    expect(line(fresh, { max: 40 }).text.length).toBeLessThanOrEqual(40);
    expect(line(fresh, { max: 40 }).label).toContain('Refactoring the billing module carefully');
  });
});

describe('stale stream and quiet parts', () => {
  it('adds "may be out of date" when the stream is down, and keeps it when shortening', () => {
    const l = formatActivityLine(item('working', 20, { text: 'Refactoring the billing module carefully' }), 'Compi', { now, stale: true });
    expect(l.text).toBe('Compi · Refactoring the billing module carefully · 20s ago · may be out of date');
    expect(l.label).toContain('May be out of date.');
    expect(l.tone).toBe('live');
    const short = formatActivityLine(item('working', 20, { text: 'Refactoring the billing module carefully' }), 'Compi', { now, stale: true, max: 50 });
    expect(short.text).toContain('may be out of date');
    expect(short.text.length).toBeLessThanOrEqual(50);
  });

  it('splits into parts for layout', () => {
    expect(line(item('working', 600, { text: 'Refactoring' })).parts).toEqual({ lead: 'Compi · no update for 10m', body: ' · last: Refactoring', trail: '' });
    const p = line(item('working', 20, { text: 'Refactoring', since: ago(360) })).parts;
    expect(p.started).toBe(' · started 6m ago');
    expect(`${p.lead}${p.body ?? ''}${p.trail}`).toBe('Compi · Refactoring · 20s ago');
  });
});

describe('activityShows / nextActivityTick', () => {
  it('hides a working state after 30m without updates', () => {
    expect(activityShows(item('working', 29 * 60), now)).toBe(true);
    expect(activityShows(item('working', 30 * 60), now)).toBe(false);
  });

  it('ticks every 10s under a minute, then on minute boundaries', () => {
    expect(nextActivityTick([item('working', 3)], now)).toBe(7_000);
    expect(nextActivityTick([item('working', 4 * 60 + 30)], now)).toBe(30_000);
    expect(nextActivityTick([item('working', 4 * 60 + 30), item('working', 55)], now)).toBe(5_000);
    expect(nextActivityTick([], now)).toBeUndefined();
  });
});
