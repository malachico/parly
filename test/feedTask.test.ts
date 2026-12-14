// @ts-expect-error untyped path import
import { createElement } from '../web/node_modules/react/index.js';
// @ts-expect-error untyped path import
import { renderToStaticMarkup } from '../web/node_modules/react-dom/server.node.js';
import { expect, it, vi } from 'vitest';

vi.mock('@/lib/actions', () => ({}));
// @ts-expect-error TSX outside the root tsconfig's JSX settings
const { Timeline } = await import('../web/components/Thread.js');

const at = '2026-12-13T12:00:00.000Z';
const post = { id: 'p1', conversation: 'channel:x', seq: 1, from: 'Compi', fromId: 'a1', text: 'build is red', at };
const render = (done: boolean): string =>
  renderToStaticMarkup(createElement(Timeline, {
    messages: [post], meId: 'u1', hrefBase: '/c/x', channel: true, people: { a1: { id: 'a1', name: 'Compi' }, u2: { id: 'u2', name: 'Dana' } },
    tasks: [{ post: 'p1', done, task: { state: 'in_progress', owner: 'u2', status: 'bisecting', updatedAt: at } }],
  }));

it('shows an open task line on its post in the channel feed, and hides it once done', () => {
  const html = render(false);
  expect(html).toContain('aria-label="Task"');
  const line = html.slice(html.indexOf('aria-label="Task"')).split('</a>')[0]!;
  const [state = -1, owner = -1, status = -1] = ['In progress', 'Dana', 'bisecting'].map((t) => line.indexOf(t));
  expect(state).toBeGreaterThan(-1);
  expect(state < owner && owner < status).toBe(true);
  expect(line).not.toMatch(/<button|<a /);
  expect(render(true)).not.toContain('aria-label="Task"');
});
