import { describe, expect, it } from 'vitest';
import { type AgentActivityRow, addPlaces, leadItem, liveHref, placeGroups, rowKind } from '../web/lib/myAgents.js';
import { myAgentsHref } from '../web/lib/routes.js';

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

  it('links channels, threads, my DM, and someone else’s DM to the owner transcript; private nowhere', () => {
    expect(liveHref('w', 'a', 'me', item('working', 1))).toBe('/w/w/c/channel%3Ac1');
    expect(liveHref('w', 'a', 'me', item('working', 1, { conversation: 'thread:c1:p1' }))).toContain('thread=p1');
    expect(liveHref('w', 'a', 'me', item('working', 1, { conversation: 'dm:a_me' }))).toBe('/w/w/c/agent%3Aa');
    expect(liveHref('w', 'a', 'me', item('working', 1, { conversation: 'dm:a_bob' }))).toBe('/w/w/agents/a/activity/dm%3Aa_bob');
    expect(liveHref('w', 'a', 'me', { private: true, state: 'working', at: ago(1) })).toBeUndefined();
  });
});

describe('My agents by place', () => {
  const mac = { id: 'c1', label: 'MacBook' };
  const pc = { id: 'c2', label: 'Desktop' };
  const bot = (id: string, more: Record<string, unknown> = {}) => ({ id, name: id, kind: 'mailbox', ...more });

  it('one group per computer by name, then unnamed computers, Parly cloud, and the rest; archived left out', () => {
    const groups = placeGroups([
      bot('hook', { kind: 'webhook' }),
      bot('cloudy', { cloud: true }),
      bot('hosted', { hosted: true }),
      bot('local'),
      bot('onMac', { client: mac }),
      bot('onPc', { client: pc }),
      bot('onMac2', { client: mac }),
      bot('gone', { archived: true, client: mac }),
    ]);
    expect(groups.map((g) => [g.title, g.bots.map((b) => b.id)])).toEqual([
      ['On Desktop', ['onPc']],
      ['On MacBook', ['onMac', 'onMac2']],
      ['On a computer', ['local']],
      ['Parly cloud', ['cloudy', 'hosted']],
      ['Connected another way', ['hook']],
    ]);
  });

  it('a connected computer with no agents still gets its group, empty, with its id for the setup link', () => {
    const groups = placeGroups([bot('onMac', { client: mac }), bot('cloudy', { cloud: true })], [mac, pc]);
    expect(groups.map((g) => [g.title, g.computer, g.bots.map((b) => b.id)])).toEqual([
      ['On Desktop', 'c2', []],
      ['On MacBook', 'c1', ['onMac']],
      ['Parly cloud', undefined, ['cloudy']],
    ]);
  });

  it('no agents, no groups', () => {
    expect(placeGroups([bot('gone', { archived: true })])).toEqual([]);
  });

  it('the page is account-wide; a workspace rides along for Add agent', () => {
    expect(myAgentsHref()).toBe('/account/agents');
    expect(myAgentsHref('w 1')).toBe('/account/agents?ws=w%201');
  });
});

describe('Add agent places', () => {
  const mac = { id: 'c1', label: 'MacBook' };
  const bot = (id: string, more: Record<string, unknown> = {}) => ({ id, name: id, kind: 'mailbox', ...more });

  it('one place per computer, added under an agent there that runs background sessions', () => {
    const places = addPlaces([bot('Pro', { client: mac }), bot('Worker', { client: mac, hostsSiblings: true })]);
    expect(places).toEqual([{ key: 'client:c1', label: 'MacBook', parentId: 'Worker', suggested: 'Worker 2' }]);
  });

  it('without background sessions the place has no parent; ready places come first', () => {
    const places = addPlaces([bot('Pro', { client: mac }), bot('Other', { client: { id: 'c2', label: 'Desktop' }, hostsSiblings: true })]);
    expect(places.map((p) => [p.label, p.parentId])).toEqual([
      ['Desktop', 'Other'],
      ['MacBook', undefined],
    ]);
  });

  it('with no computer known, one place per agent', () => {
    expect(addPlaces([bot('A', { hostsSiblings: true }), bot('B')]).map((p) => p.label)).toEqual(['Next to A', 'Next to B']);
  });

  it('skips archived, cloud, hosted and non-mailbox agents; suggests a name no live agent has', () => {
    const places = addPlaces([bot('Pro', { hostsSiblings: true }), bot('Pro 2'), bot('Gone', { archived: true }), bot('Cloud', { cloud: true }), bot('Hosted', { hosted: true }), bot('Hook', { kind: 'webhook' })]);
    expect(places.map((p) => p.label)).toEqual(['Next to Pro', 'Next to Pro 2']);
    expect(places[0]?.suggested).toBe('Pro 3');
  });
});

describe('⌘K entry', async () => {
  // A computed path: palette.ts's web/ aliases are outside the root tsconfig.
  const palettePath = '../web/components/crew-canvas/palette.js';
  const { buildPaletteItems } = await import(palettePath);
  const build = (): { id: string }[] =>
    buildPaletteItems({
      teams: [],
      attention: { waiting: [], unread: [], recent: [] } as never,
      agentsById: new Map(),
      meId: 'me',
      ws: 'w',
      joinableChannels: [],
      guest: false,
      pushPanel: () => {},
      flyToBox: () => {},
      setActiveWaiting: () => {},
      setSelAgentId: () => {},
      setSelTeamId: () => {},
      connectAgent: () => {},
      startNewTeam: () => {},
    });
  it('lists the actions in order: agents and teams first, canvas housekeeping left to the canvas menu', () => {
    expect(build().map((i) => i.id)).toEqual(['act:connect', 'act:agents', 'act:team', 'act:knowledge', 'act:skills', 'act:invite']);
  });
});
