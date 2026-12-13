// The root tsconfig has no JSX and the root has no react, so react comes from web/ and is untyped here.
// @ts-expect-error untyped path import
import { createElement } from '../web/node_modules/react/index.js';
// @ts-expect-error untyped path import
import { renderToStaticMarkup } from '../web/node_modules/react-dom/server.node.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error TSX outside the root tsconfig's JSX settings
import { AgentActivityProvider, ThreadRowActivity } from '../web/components/ActivityBar.js';
// @ts-expect-error TSX outside the root tsconfig's JSX settings
import { AgentNow } from '../web/components/AgentNow.js';
// @ts-expect-error TSX outside the root tsconfig's JSX settings
import { LiveBubble } from '../web/components/LiveBubble.js';
import { formatActivityLine } from '../web/lib/activityLine.js';
import { workingInChannel } from '../web/lib/myAgents.js';

const now = Date.parse('2026-12-13T12:00:00Z');
const ago = (s: number) => new Date(now - s * 1000).toISOString();
const item = (state: string, s: number, more: Record<string, unknown> = {}) => ({ conversation: 'channel:c1', title: 'design', state, at: ago(s), ...more });

describe('AgentNow (#861 profile)', () => {
  const render = (live: unknown[], presence?: unknown) =>
    renderToStaticMarkup(createElement(AgentNow, { ws: 'w', meId: 'me', agentId: 'a', name: 'Compi', live, presence, now }));

  it('with no live record says so, with how it is present', () => {
    const html = render([], { state: 'idle', lastSeen: ago(120) });
    expect(html).toContain('Not working on anything right now.');
    expect(html).toContain('data-agent-now');
    expect(html).not.toContain('<li');
  });

  it('with one live record shows its line, where, and a link there', () => {
    const html = render([item('working', 10, { text: 'Running the tests' })]);
    expect(html).toContain('Running the tests');
    expect(html).toContain('#design');
    expect(html).toContain('data-tone="live"');
    expect(html.match(/<li/g)).toHaveLength(1);
    expect(html.match(/<a /g)).toHaveLength(1);
    expect(html).not.toContain('Not working');
  });

  it('with two live records lists both; a private one has no link and no title', () => {
    const html = render([item('working', 10, { text: 'Fixing CI' }), { private: true, state: 'working', at: ago(20) }]);
    expect(html.match(/<li/g)).toHaveLength(2);
    expect(html).toContain('Fixing CI');
    expect(html).toContain('private conversation');
    expect(html.match(/<a /g)).toHaveLength(1);
  });
});

describe('canvas live bubble', () => {
  it('a quiet run is muted and still, not "Idle"', () => {
    const line = formatActivityLine({ agentId: 'a', state: 'working', at: ago(6 * 60), text: 'Refactoring' } as never, 'Compi', { now, max: 70 });
    const html = renderToStaticMarkup(createElement(LiveBubble, { line }));
    expect(html).toContain('data-tone="quiet"');
    expect(html).toContain('opacity:0.72');
    expect(html).toContain('text-[var(--muted)]');
    expect(html).not.toContain('activity-dot');
    expect(html).not.toContain('Idle');
  });

  it('a fresh run bounces', () => {
    const line = formatActivityLine({ agentId: 'a', state: 'working', at: ago(10), text: 'Refactoring' } as never, 'Compi', { now, max: 70 });
    const html = renderToStaticMarkup(createElement(LiveBubble, { line }));
    expect(html).toContain('data-tone="live"');
    expect(html).toContain('activity-dot');
  });
});

describe('workingInChannel (team busy count)', () => {
  it('counts fresh work in the channel or its threads; not quiet, private, or elsewhere', () => {
    const w = (live: unknown[]) => workingInChannel({ agentId: 'a', live } as never, 'c1', now);
    expect(w([item('working', 10)])).toBe(true);
    expect(w([item('working', 10, { conversation: 'thread:c1:p1' })])).toBe(true);
    expect(w([item('working', 10, { conversation: 'channel:c2' })])).toBe(false);
    expect(w([item('working', 6 * 60)])).toBe(false);
    expect(w([item('reading', 10)])).toBe(false);
    expect(w([{ private: true, state: 'working', at: ago(10) }])).toBe(false);
  });
});

describe('ThreadRowActivity (#861 thread rows)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
  });
  afterEach(() => vi.useRealTimers());
  const people = { a1: { id: 'a1', name: 'Compi' }, a2: { id: 'a2', name: 'Codex' } };
  const render = (items: unknown[], on = true) =>
    renderToStaticMarkup(createElement(AgentActivityProvider, { on }, createElement(ThreadRowActivity, { items, people })));

  it('one agent: dots and its name, hidden on mobile', () => {
    const html = render([{ agentId: 'a1', state: 'working', at: ago(10), thread: 'p1' }]);
    expect(html).toContain('data-tone="live"');
    expect(html).toMatch(/hidden[^"]*sm:inline[^"]*">Compi</);
  });

  it('two agents: "2 agents", not a list', () => {
    const html = render([
      { agentId: 'a1', state: 'working', at: ago(10), thread: 'p1' },
      { agentId: 'a2', state: 'reading', at: ago(5), thread: 'p1' },
    ]);
    expect(html).toContain('>2 agents<');
  });

  it('a quiet run: still gray dots, no name, the line in the tooltip', () => {
    const html = render([{ agentId: 'a1', state: 'working', at: ago(6 * 60), thread: 'p1' }]);
    expect(html).toContain('data-tone="quiet"');
    expect(html).not.toContain('activity-dot');
    expect(html).not.toMatch(/sm:inline[^"]*">Compi</);
    expect(html).toContain('title="Compi is working, no update for');
  });

  it('flag off: nothing', () => {
    expect(render([{ agentId: 'a1', state: 'working', at: ago(10), thread: 'p1' }], false)).toBe('');
  });
});
