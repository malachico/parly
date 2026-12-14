import { describe, expect, it } from 'vitest';
import { type AgentAction, actionLabel, actionsPath, filtersQuery, groupByRun, mergeActions, parseActionFilters } from '../web/lib/agentActions.js';

const row = (id: string, at: string, extra: Partial<AgentAction> = {}): AgentAction => ({ id, agentId: 'a', at, kind: 'parly', tool: 'send_message', ok: true, read: false, count: 1, ...extra });

describe('Actions tab helpers', () => {
  it('reads filters from the URL and drops unknown kinds', () => {
    expect(parseActionFilters(new URLSearchParams('kind=app&reads=1'))).toEqual({ kind: 'app', reads: true, failed: false });
    expect(parseActionFilters({ kind: 'nope', failed: '1' })).toEqual({ kind: undefined, reads: false, failed: true });
    expect(filtersQuery({ kind: 'cloud', reads: false, failed: true })).toBe('?kind=cloud&failed=1');
    expect(filtersQuery({ reads: false, failed: false })).toBe('');
  });

  it('builds the hub path', () => {
    expect(actionsPath('a b', { kind: 'local', reads: true, failed: false }, { after: '2026-12-14T00:00:00Z', limit: 10 })).toBe(
      '/agents/a%20b/actions?kind=local&reads=1&after=2026-12-14T00%3A00%3A00Z&limit=10',
    );
  });

  it('merges polled rows by id, newer copy wins, newest first', () => {
    const shown = [row('x', '2026-12-14T10:00:01Z'), row('y', '2026-12-14T09:00:00Z')];
    const out = mergeActions(shown, [row('x', '2026-12-14T10:00:05Z', { count: 2 }), row('z', '2026-12-14T11:00:00Z')]);
    expect(out.map((a) => [a.id, a.count])).toEqual([['z', 1], ['x', 2], ['y', 1]]);
  });

  it('groups consecutive rows by run and adds up merged calls', () => {
    const groups = groupByRun([
      row('1', '2026-12-14T14:19:00Z', { runId: 'r1', count: 3 }),
      row('2', '2026-12-14T14:02:00Z', { runId: 'r1' }),
      row('3', '2026-12-14T13:00:00Z'),
    ]);
    expect(groups.map((g) => [g.runId, g.from, g.to, g.count])).toEqual([
      ['r1', '2026-12-14T14:02:00Z', '2026-12-14T14:19:00Z', 4],
      [undefined, '2026-12-14T13:00:00Z', '2026-12-14T13:00:00Z', 1],
    ]);
  });

  it('labels rows', () => {
    expect(actionLabel({ kind: 'parly', tool: 'send_message', count: 3 })).toBe('send message ×3');
    expect(actionLabel({ kind: 'admin_view', tool: 'view', count: 1 })).toBe('An admin viewed this log');
  });
});
