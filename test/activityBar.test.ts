// The root tsconfig has no JSX and the root has no react, so react comes from web/ and is untyped here.
// @ts-expect-error untyped path import
import { createElement } from '../web/node_modules/react/index.js';
// @ts-expect-error untyped path import
import { renderToStaticMarkup } from '../web/node_modules/react-dom/server.node.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error TSX outside the root tsconfig's JSX settings
import { ActivityBar, AgentActivityProvider } from '../web/components/ActivityBar.js';

const now = Date.parse('2026-12-13T12:00:00Z');
const ago = (s: number) => new Date(now - s * 1000).toISOString();
const render = (items: unknown[]): string =>
  renderToStaticMarkup(createElement(AgentActivityProvider, { on: true }, createElement(ActivityBar, { items, people: { a1: { id: 'a1', name: 'Compi' } } })));

describe('ActivityBar (flag on)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
  });
  afterEach(() => vi.useRealTimers());

  it('shows a fresh line with bouncing dots', () => {
    const html = render([{ agentId: 'a1', state: 'working', at: ago(20) }]);
    expect(html).toContain('data-tone="live"');
    expect(html).toContain('activity-dot');
  });

  it('turns quiet after 5m with hollow dots and no fetch', () => {
    const html = render([{ agentId: 'a1', state: 'working', at: ago(5 * 60), text: 'Refactoring' }]);
    expect(html).toContain('data-tone="quiet"');
    expect(html).toContain('no update for 5m');
    expect(html).toContain('border-[var(--muted)]');
    expect(html).not.toContain('activity-dot');
  });

  it('hides a working line after 30m', () => {
    expect(render([{ agentId: 'a1', state: 'working', at: ago(31 * 60) }])).toBe('');
  });
});
