import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { Server } from 'node:http';
import { createApp, createHub } from '../src/app.js';
import { dmKey } from '../src/chat/chat.js';
import { MemoryFileStore } from '../src/files/store.js';
import type { Database } from '../src/db/types.js';
import { crew, freePort, httpCaller, testConfig, testDb } from './helpers.js';

// Seat Hooks 1 and 4 beyond channel posts: DMs that bill a workspace, and every REST write (pricing PR 3, §4).

const CLOUD = { model: 'gemini-4-argon', project: 'proj', location: 'global', prices: { input: 2, output: 12 } };
const paid = (db: Database, wsId: string) =>
  db.collection('billing').doc(wsId).set({ kind: 'workspace', plan: 'paid', anchorAt: '2026-01-01T00:00:00.000Z', status: 'active', goodStanding: true, paddleSubscriptionId: 'sub_1' });
const seatsOf = async (db: Database, wsId: string, memberId: string) => (await db.collection('seats').where('wsId', '==', wsId).where('memberId', '==', memberId).get()).docs;
const settle = () => new Promise((r) => setTimeout(r, 100));

describe('seat hooks', () => {
  it('a DM takes a seat only when it bills a workspace', async () => {
    const db = testDb();
    const hub = createHub({ db, config: testConfig({ collabGate: true, cloudAgents: CLOUD }), fileStore: new MemoryFileStore() });
    const { owner, workspace, members } = await crew(hub.registry, 'team', ['bot']);
    await paid(db, workspace.id);
    await hub.send(owner, { to: members[0]!.id }, [{ text: 'hi' }]);
    expect(await seatsOf(db, workspace.id, owner.id)).toHaveLength(0);
    // §9: a self-hosted bot's DM bills nothing, even hand-tagged; a hosted agent's DM bills the shared workspace.
    await db.collection('conversations').doc(dmKey(owner.id, members[0]!.id)).set({ billingWsId: workspace.id }, { merge: true });
    await hub.send(owner, { to: members[0]!.id }, [{ text: 'again' }]);
    expect(await seatsOf(db, workspace.id, owner.id)).toHaveLength(0);
    await db.collection('agents').doc(members[0]!.id).update({ hosted: true });
    await hub.send(owner, { to: members[0]!.id }, [{ text: 'hosted now' }]);
    expect(await seatsOf(db, workspace.id, owner.id)).toHaveLength(1);
  });

  async function app(collabGate: boolean) {
    const db = testDb();
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    const { app, hub } = createApp({ db, config: testConfig({ collabGate, cloudAgents: CLOUD, port, publicUrl: base }), fileStore: new MemoryFileStore() });
    const server = await new Promise<Server>((resolve) => { const s = app.listen(port, '127.0.0.1', () => resolve(s)); });
    onTestFinished(() => new Promise<void>((r) => server.close(() => r())));
    const call = httpCaller(() => base);
    const ok = async (...args: Parameters<typeof call>) => {
      const r = await call(...args);
      expect(r.status, `${args[1]} ${args[2]}: ${r.text}`).toBeLessThan(300);
      return r.json;
    };
    // A person in two workspaces (their own and this one), so the one-workspace fallback can't hide a wrong path mapping.
    const person = await ok(undefined, 'POST', '/auth/google', { idToken: 'dev:seat@people.test' });
    const token = person.token as string;
    const ws = (await ok(token, 'POST', '/workspaces', { name: 'paid' })).id as string;
    const ch = (await ok(token, 'POST', `/workspaces/${ws}/channels`, { name: 'general' })).id as string;
    const post = (await ok(token, 'POST', `/conversations/channel:${ch}/messages`, { text: 'a thread' })).id as string;
    const sched = (await ok(token, 'POST', `/channels/${ch}/schedules`, { text: 'standup', repeat: 'daily', time: '09:00' })).id as string;
    const hook = (await ok(token, 'POST', `/channels/${ch}/webhooks`, { name: 'ci' })).webhook.id as string;
    const room = (await ok(token, 'POST', '/rooms', { goal: 'a deal', invite: 'other@people.test', side: 'A', bots: [] })).id as string;
    expect((await hub.registry.get(person.agent.id))?.workspaces?.length).toBeGreaterThan(1);
    await paid(db, ws); // only now: the setup above took no seat
    await paid(db, room);
    const seats = async () => [...(await seatsOf(db, ws, person.agent.id as string)), ...(await seatsOf(db, room, person.agent.id as string))];
    const clear = async () => { for (const d of await seats()) await d.ref.delete(); };
    /** Leaves the person in this workspace only, so the one-workspace fallback would bill a path that resolves to nothing. */
    const onlyHere = () => db.collection('agents').doc(person.agent.id as string).set({ workspaces: [ws] }, { merge: true });
    return { call, ok, token, ws, ch, post, sched, hook, room, seats, clear, onlyHere };
  }

  // Paths with no workspace in them (schedules, webhooks) resolve their record's channel before the write, so deletes count too.
  type Ids = { ws: string; ch: string; post: string; sched: string; hook: string; room: string };
  const WRITES: [string, string, (c: Ids) => string, unknown | ((c: Ids) => unknown)][] = [
    ['rename a channel', 'PATCH', ({ ch }) => `/channels/${ch}`, { name: 'renamed' }],
    ['mark a thread done', 'PATCH', ({ ch, post }) => `/channels/${ch}/threads/${post}`, { done: true }],
    ['rename the workspace', 'PATCH', ({ ws }) => `/workspaces/${ws}`, { name: 'renamed' }],
    ['add a note', 'POST', ({ ws }) => `/workspaces/${ws}/notes`, { text: 'a note', canvas: { x: 0, y: 0, w: 200, h: 150 } }],
    ['make a channel', 'POST', ({ ws }) => `/workspaces/${ws}/channels`, { name: 'second' }],
    ['post with an encoded key', 'POST', ({ ch }) => `/conversations/${encodeURIComponent(`channel:${ch}`)}/messages`, { text: 'hi' }],
    ['edit a schedule', 'PATCH', ({ sched }) => `/schedules/${sched}`, { text: 'later' }],
    ['delete a schedule', 'DELETE', ({ sched }) => `/schedules/${sched}`, undefined],
    ['delete a webhook', 'DELETE', ({ hook }) => `/webhooks/${hook}`, undefined],
    ['write a room brief', 'PUT', ({ room }) => `/rooms/${room}/brief`, { brief: 'max 100' }],
    ['make a cloud agent in a team', 'POST', () => '/agents/cloud', ({ ws }: Ids) => ({ name: 'teamhelper', workspaceId: ws })],
    // Express ignores case and a trailing slash; the seat check must too.
    ['rename a channel as /Channels/:id/', 'PATCH', ({ ch }) => `/Channels/${ch}/`, { name: 'renamed again' }],
    ['make a cloud agent at /agents/cloud/', 'POST', () => '/agents/cloud/', ({ ws }: Ids) => ({ name: 'teamhelper2', workspaceId: ws })],
  ];

  it('every REST write takes a seat; a free one takes none', async () => {
    const c = await app(true);
    for (const [what, method, path, body] of WRITES) {
      await c.clear();
      await c.ok(c.token, method, path(c), typeof body === 'function' ? body(c) : body);
      await vi.waitFor(async () => expect(await c.seats(), what).toHaveLength(1));
    }
    await c.clear();
    await c.ok(c.token, 'POST', `/conversations/channel:${c.ch}/read`, {}); // allow-listed: a read sent as POST
    await c.ok(c.token, 'POST', '/agents/bots', { name: 'helper' }); // allow-listed: own agents bill when they work
    expect((await c.call(c.token, 'PATCH', `/channels/nope`, { name: 'x' })).status).toBeGreaterThanOrEqual(400); // a failed write
    await settle();
    expect(await c.seats()).toHaveLength(0);
  });

  it('a one-workspace member takes no seat for its own agents or reads', async () => {
    const c = await app(true);
    await c.onlyHere();
    await c.ok(c.token, 'POST', '/agents/bots', { name: 'helper' });
    await c.ok(c.token, 'POST', '/agents/cloud', { name: 'solo' }); // no team named
    await c.ok(c.token, 'POST', `/conversations/channel:${c.ch}/read`, {});
    await settle();
    expect(await c.seats()).toHaveLength(0);
    await c.ok(c.token, 'PATCH', `/channels/${c.ch}`, { name: 'renamed' }); // control: a write here still bills
    await vi.waitFor(async () => expect(await c.seats()).toHaveLength(1));
  });

  it('with the gate off, REST writes take no seat', async () => {
    const c = await app(false);
    await c.ok(c.token, 'PATCH', `/channels/${c.ch}`, { name: 'renamed' });
    await settle();
    expect(await c.seats()).toHaveLength(0);
  });
});
