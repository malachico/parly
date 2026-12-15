// The root tsconfig has no JSX and the root has no react, so react comes from web/ and is untyped here.
// @ts-expect-error untyped path import
import { createElement } from '../web/node_modules/react/index.js';
// @ts-expect-error untyped path import
import { renderToStaticMarkup } from '../web/node_modules/react-dom/server.node.js';
import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error TSX outside the root tsconfig's JSX settings
import { Clients } from '../web/components/Clients.js';
// @ts-expect-error TSX outside the root tsconfig's JSX settings
import { AgentRow } from '../web/components/MyAgents.js';
import { configureClient, removeClient, renameClient } from '../web/lib/actions/clients.js';
import { agentState, clientOf, configurable, hooksOnly, pendingNote, showsListening, sortClients } from '../web/lib/clients.js';
import type { ClientAgentView, ClientView } from '../web/lib/hub-types.js';

const { hub } = vi.hoisted(() => ({ hub: vi.fn(async () => ({})) }));
vi.mock('../web/lib/hub.js', () => ({ hub, HubError: class extends Error {} }));
vi.mock('../web/node_modules/next/navigation.js', () => ({ redirect: () => undefined, useRouter: () => ({}) }));
vi.mock('../web/node_modules/next/cache.js', () => ({ revalidatePath: () => undefined }));
vi.mock('../web/node_modules/next/headers.js', () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }));

const at = '2026-12-14T10:00:00Z';
const agent = (more: Partial<ClientAgentView> = {}): ClientAgentView => ({
  id: 'a1', name: 'Builder', ws: ['w1'], listening: true, hostsSiblings: false, workers: null, paused: false, wantPaused: false, pending: false, ...more,
});
const client = (id: string, more: Partial<ClientView> = {}): ClientView => ({
  id, kind: 'claude-code', label: id, pluginVersion: '1.2.3', online: false, config: { workersMax: null, paused: false }, pending: false, agents: [], ...more,
});

describe('clients', () => {
  it('agent state ladder', () => {
    const w = (on: boolean, paused = false) => ({ on, max: 3, paused });
    expect(agentState(agent({ lastSeen: at }), 'vscode')).toEqual({ text: 'Last active', at });
    expect(agentState(agent(), 'cline')).toEqual({ text: 'Not active yet' });
    expect(agentState(agent({ listening: false, lastSeen: at, workers: w(true) }), 'claude-code')).toEqual({ text: 'Background sessions not running · offline since', at });
    expect(agentState(agent({ listening: false }), 'codex')).toEqual({ text: 'Offline' });
    expect(agentState(agent({ workers: w(true, true) }), 'claude-code').text).toBe('Paused · messages wait until you resume');
    expect(agentState(agent({ wantPaused: true, workers: w(true) }), 'claude-code').text).toBe('Paused · messages wait until you resume');
    expect(agentState(agent({ workers: w(true) }), 'claude-code').text).toBe('Online · background sessions on, up to 3');
    expect(agentState(agent(), 'claude-code').text).toBe('Online · background sessions off');
  });

  it('sorts online first, then most recent; renders empty and cards', () => {
    const cs = [client('old', { lastSeen: '2026-12-01T00:00:00Z' }), client('new', { lastSeen: at }), client('on', { online: true })];
    expect(sortClients(cs).map((c) => c.id)).toEqual(['on', 'new', 'old']);
    expect(renderToStaticMarkup(createElement(Clients, { data: { clients: [], unlinked: [] }, now: Date.parse(at) }))).toContain('No computers yet');
    const html = renderToStaticMarkup(createElement(Clients, { data: { clients: [client('Laptop', { agents: [agent()] })], unlinked: [] }, now: Date.parse(at) }));
    expect(html).toContain('Laptop');
    expect(html).toContain('Online · background sessions off');
  });

  it('cline-cli is hooks-only on the card and the agent row', () => {
    expect(hooksOnly('cline-cli')).toBe(true);
    expect(agentState(agent(), 'cline-cli')).toEqual({ text: 'Not active yet' });
    const html = renderToStaticMarkup(createElement(Clients, { data: { clients: [client('Box', { kind: 'cline-cli', online: true, agents: [agent()] })], unlinked: [] }, now: Date.parse(at) }));
    expect(html).toContain('Not active yet');
    expect(html).not.toContain('Online ·');
  });

  it('rename and remove call the hub', async () => {
    const form = new FormData();
    form.set('label', 'New');
    await renameClient('c1', form);
    await removeClient('c1', false);
    await removeClient('c1', true);
    expect(hub.mock.calls).toEqual([
      ['/clients/c1', { method: 'PATCH', body: { label: 'New' } }],
      ['/clients/c1', { method: 'DELETE' }],
      ['/clients/c1?archiveAgents=1', { method: 'DELETE' }],
    ]);
  });

  it('pending note while a change is unapplied', () => {
    expect(pendingNote(client('Laptop'))).toBeUndefined();
    expect(pendingNote(client('Laptop', { pending: true, online: true }))).toBe('Waiting for Laptop to apply');
    expect(pendingNote(client('Laptop', { pending: true }))).toBe('Will apply when Laptop is online');
    const html = renderToStaticMarkup(createElement(Clients, { data: { clients: [client('Laptop', { pending: true, online: true })], unlinked: [] }, now: Date.parse(at) }));
    expect(html).toContain('Waiting for Laptop to apply');
  });

  it('a paused agent shows no listening dot', () => {
    const w = { on: true, max: 2, paused: true };
    expect(showsListening(agent())).toBe(true);
    expect(showsListening(agent({ listening: false }))).toBe(false);
    expect(showsListening(agent({ workers: w }))).toBe(false);
    expect(showsListening(agent({ wantPaused: true }))).toBe(false);
    const dots = (a: ClientAgentView) => renderToStaticMarkup(createElement(Clients, { data: { clients: [client('L', { agents: [a] })], unlinked: [] }, now: Date.parse(at) }));
    expect(dots(agent({ wantPaused: true }))).not.toBe(dots(agent()));
  });

  it('controls only where background sessions are on; they PATCH config', async () => {
    const on = client('L', { agents: [agent({ workers: { on: true, max: 2, paused: false } })] });
    expect(configurable(on)).toBe(true);
    expect(configurable(client('L', { agents: [agent()] }))).toBe(false);
    expect(configurable({ ...on, kind: 'cline-cli' })).toBe(false);
    const html = renderToStaticMarkup(createElement(Clients, { data: { clients: [on], unlinked: [] }, now: Date.parse(at) }));
    expect(html).toContain('name="workersMax"');
    expect(html).toContain('value="2"');
    expect(html).toContain('Pause');
    const forms = (c: ClientView) => renderToStaticMarkup(createElement(Clients, { data: { clients: [c], unlinked: [] }, now: Date.parse(at) })).split('name="paused"').length;
    expect(forms({ ...on, config: { workersMax: null, paused: true } })).toBe(forms(on) - 1); // mailbox pause hidden while computer paused
    hub.mockClear();
    const max = new FormData();
    max.set('workersMax', '4');
    await configureClient('c1', max);
    const pause = new FormData();
    pause.set('paused', 'true');
    await configureClient('c1', pause);
    expect(hub.mock.calls).toEqual([
      ['/clients/c1', { method: 'PATCH', body: { config: { workersMax: 4 } } }],
      ['/clients/c1', { method: 'PATCH', body: { config: { paused: true } } }],
    ]);
  });

  it('"on <computer>" only for the owner with the flag on', () => {
    const a = { ownerId: 'me', client: { id: 'c1', label: 'Laptop' } };
    expect(clientOf(a, { id: 'me', clients: true })).toEqual(a.client);
    expect(clientOf(a, { id: 'me' })).toBeUndefined();
    expect(clientOf(a, { id: 'other', clients: true })).toBeUndefined();
    const row = { agentId: 'a1', presence: { state: 'idle', lastSeen: at }, live: [] };
    const render = (client?: typeof a.client) => renderToStaticMarkup(createElement(AgentRow, { ws: 'w', meId: 'me', row, who: { id: 'a1', name: 'Compi', client }, now: Date.parse(at), stale: false }));
    expect(render(a.client)).toContain('on Laptop');
    expect(render()).not.toContain('on Laptop');
  });
});
