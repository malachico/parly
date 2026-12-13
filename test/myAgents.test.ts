// The root tsconfig has no JSX and the root has no react, so react comes from web/ and is untyped here.
// @ts-expect-error untyped path import
import { createElement } from '../web/node_modules/react/index.js';
// @ts-expect-error untyped path import
import { renderToStaticMarkup } from '../web/node_modules/react-dom/server.node.js';
import { describe, expect, it } from 'vitest';
// @ts-expect-error TSX outside the root tsconfig's JSX settings
import { AgentRow, MyAgentsCounts } from '../web/components/MyAgents.js';
import { type AgentActivityRow, leadItem, liveHref, rowKind, sortRows, summarize } from '../web/lib/myAgents.js';

const now = Date.parse('2026-12-13T12:00:00Z');
const ago = (s: number) => new Date(now - s * 1000).toISOString();
const presence = (lastSeen = ago(60)) => ({ state: 'idle', lastSeen }) as unknown as AgentActivityRow['presence'];
const row = (agentId: string, live: AgentActivityRow['live'], extra: Partial<AgentActivityRow> = {}): AgentActivityRow => ({ agentId, presence: presence(), live, ...extra });
const item = (state: string, s: number, more: Record<string, unknown> = {}) => ({ conversation: 'channel:c1', title: 'design', state, at: ago(s), ...more });

describe('myAgents lib', () => {
  it('kinds: fresh working, quiet working, waking, idle; stale working is over', () => {
    expect(rowKind(row('a', [item('working', 10)]), now)).toBe('working');
    expect(rowKind(row('a', [item('working', 10 * 60)]), now)).toBe('quiet');
    expect(rowKind(row('a', [item('waking', 5)]), now)).toBe('waking');
    expect(rowKind(row('a', []), now)).toBe('idle');
    expect(rowKind(row('a', [item('working', 60 * 60)]), now)).toBe('idle');
  });

  it('leads with the fresh working item', () => {
    const r = row('a', [item('working', 10 * 60, { title: 'old' }), item('working', 10, { title: 'new' })]);
    expect(leadItem(r, now)).toMatchObject({ title: 'new' });
  });

  it('sorts working, quiet, waking, then idle by last seen', () => {
    const rows = [
      row('idleOld', [], { presence: presence(ago(3600)) }),
      row('idleNew', [], { presence: presence(ago(60)) }),
      row('waking', [item('waking', 5)]),
      row('quiet', [item('working', 10 * 60)]),
      row('working', [item('working', 10)]),
    ];
    expect(sortRows(rows, now).map((r) => r.agentId)).toEqual(['working', 'quiet', 'waking', 'idleNew', 'idleOld']);
  });

  it('counts working (waking included), idle and quiet', () => {
    const rows = [row('w', [item('working', 10)]), row('k', [item('waking', 5)]), row('q', [item('working', 10 * 60)]), row('i', [])];
    expect(summarize(rows, now)).toEqual({ working: 2, idle: 1, quiet: 1 });
  });

  it('links channels, threads, my DM, and someone else’s DM to the owner transcript; private nowhere', () => {
    expect(liveHref('w', 'a', 'me', item('working', 1))).toBe('/w/w/c/channel%3Ac1');
    expect(liveHref('w', 'a', 'me', item('working', 1, { conversation: 'thread:c1:p1' }))).toContain('thread=p1');
    expect(liveHref('w', 'a', 'me', item('working', 1, { conversation: 'dm:a_me' }))).toBe('/w/w/c/agent%3Aa');
    expect(liveHref('w', 'a', 'me', item('working', 1, { conversation: 'dm:a_bob' }))).toBe('/w/w/agents/a/activity/dm%3Aa_bob');
    expect(liveHref('w', 'a', 'me', { private: true, state: 'working', at: ago(1) })).toBeUndefined();
  });
});

describe('MyAgents rendering', () => {
  const render = (r: AgentActivityRow, stale = false) => renderToStaticMarkup(createElement(AgentRow, { ws: 'w', meId: 'me', row: r, who: { id: r.agentId, name: 'Compi' }, now, stale }));

  it('a working row is one link to where it works, with live dots', () => {
    const html = render(row('a', [item('working', 10, { text: 'Running the tests' })]));
    expect(html).toContain('Running the tests');
    expect(html).toContain('#design');
    expect(html).toContain('data-tone="live"');
    expect(html.match(/<a /g)).toHaveLength(1);
  });

  it('a private item names no conversation and links to the profile', () => {
    const html = render(row('a', [{ private: true, state: 'working', at: ago(10) }]));
    expect(html).toContain('private conversation');
    expect(html).toContain('href="/w/w/agents/a"');
  });

  it('more than one conversation opens to each', () => {
    const html = render(row('a', [item('working', 10), item('working', 20, { conversation: 'channel:c2', title: 'ops' })]));
    expect(html).toContain('<details');
    expect(html).toContain('2 conversations');
    expect(html).toContain('#ops');
  });

  it('an idle row shows presence and the last status', () => {
    const html = render(row('a', [], { status: { text: 'Shipped PR 8', at: ago(3600) } as AgentActivityRow['status'] }));
    expect(html).toContain('data-row-kind="idle"');
    expect(html).toContain('Last: Shipped PR 8');
  });

  it('a status time that does not parse drops the age instead of "NaN ago"', () => {
    const html = render(row('a', [], { status: { text: 'Shipped PR 8', at: 'garbage' } as AgentActivityRow['status'] }));
    expect(html).toContain('Last: Shipped PR 8');
    expect(html).not.toContain('NaN');
    expect(html).toContain('Last: Shipped PR 8</span>');
  });

  it('live dots go quiet when the stream is stale', () => {
    expect(render(row('a', [item('working', 10)]), true)).toContain('data-tone="quiet"');
  });

  it('counts header', () => {
    const html = renderToStaticMarkup(createElement(MyAgentsCounts, { rows: [row('w', [item('working', 10)]), row('i', [])], now }));
    expect(html).toContain('1 working');
    expect(html).toContain('1 idle');
    expect(html).not.toContain('quiet');
  });
});

describe('⌘K entry', async () => {
  // A computed path: palette.ts's web/ aliases are outside the root tsconfig.
  const palettePath = '../web/components/crew-canvas/palette.js';
  const { buildPaletteItems } = await import(palettePath);
  const build = (activity: boolean): { id: string }[] =>
    buildPaletteItems({
      teams: [],
      attention: { waiting: [], unread: [], recent: [] } as never,
      agentsById: new Map(),
      meId: 'me',
      ws: 'w',
      joinableChannels: [],
      canUseNotes: false,
      guest: false,
      activity,
      pushPanel: () => {},
      pushNewChannel: () => {},
      flyToBox: () => {},
      setActiveWaiting: () => {},
      setSelAgentId: () => {},
      setSelTeamId: () => {},
      addNote: () => {},
      connectAgent: () => {},
      startNewTeam: () => {},
      tidyUp: () => {},
      fitAll: () => {},
    });
  it('shows only with the flag on', () => {
    expect(build(false).some((i) => i.id === 'act:agents')).toBe(false);
    expect(build(true).some((i) => i.id === 'act:agents')).toBe(true);
  });
});
