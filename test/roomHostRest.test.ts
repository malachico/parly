import { describe, expect, it } from 'vitest';
import { appOverHttp } from './helpers.js';

/** A room billed to a team the opener then archives; the guest has joined their side. */
async function lostHostRoom() {
  const { hub, db, call, owner, close } = await appOverHttp();
  const guest = await hub.registry.signInWithGoogle('dev:guest@people.test');
  const team = await hub.registry.createWorkspace(owner.agent, 'Team');
  const made = await call('/rooms', owner.token, { method: 'POST', body: { goal: 'Agree on terms', invite: 'guest@people.test', side: 'Us', bots: [], billWsId: team.id } });
  expect(made.status).toBe(201);
  expect(made.body.room).toMatchObject({ opener: true, host: { workspaceId: team.id, name: 'Team' } });
  expect(made.body.room.host.lost).toBeUndefined();
  const roomId = made.body.id as string;
  expect((await call(`/rooms/${roomId}/side`, guest.token, { method: 'POST', body: { side: 'Them', bots: [] } })).status).toBe(200);
  await db.collection('workspaces').doc(team.id).set({ archived: true }, { merge: true });
  const roomOn = async (token: string) => (await call('/me', token)).body.workspaces.find((w: any) => w.id === roomId).room;
  return { hub, call, owner, guest, team, roomId, roomOn, close };
}

describe('a room whose host is lost', () => {
  it("shows the opener which host was lost and why, on /me and the workspace list", async () => {
    const { call, owner, team, roomId, roomOn, close } = await lostHostRoom();
    try {
      expect(await roomOn(owner.token)).toMatchObject({ opener: true, host: { lost: 'archived', workspaceId: team.id, name: 'Team' } });
      const listed = (await call('/workspaces', owner.token)).body.find((w: any) => w.id === roomId);
      expect(listed.room.host).toEqual({ lost: 'archived', workspaceId: team.id, name: 'Team' });
    } finally { await close(); }
  });

  it("tells a guest the host is lost but never which workspace it was, and refuses the guest's rehost", async () => {
    const { hub, call, guest, roomId, roomOn, close } = await lostHostRoom();
    try {
      const room = await roomOn(guest.token);
      expect(room.opener).toBe(false);
      expect(room.host).toEqual({ lost: 'archived' });
      const own = await hub.registry.createWorkspace(guest.agent, 'Guest team');
      const put = await call(`/rooms/${roomId}/host`, guest.token, { method: 'PUT', body: { billWsId: own.id } });
      expect(put.status).toBe(403);
    } finally { await close(); }
  });

  it('lets the opener move the room to a live workspace they own, which clears lost', async () => {
    const { hub, call, owner, roomId, roomOn, close } = await lostHostRoom();
    try {
      const next = await hub.registry.createWorkspace(owner.agent, 'Next');
      expect((await call(`/rooms/${roomId}/host`, owner.token, { method: 'PUT', body: {} })).status).toBe(400);
      const put = await call(`/rooms/${roomId}/host`, owner.token, { method: 'PUT', body: { billWsId: next.id } });
      expect(put.status).toBe(200);
      expect(put.body.room.host).toEqual({ workspaceId: next.id, name: 'Next' });
      expect((await roomOn(owner.token)).host).toEqual({ workspaceId: next.id, name: 'Next' });
    } finally { await close(); }
  });
});

/** A healthy room billed to the opener's team; the guest has joined their side. */
async function healthyRoom() {
  const { hub, db, call, owner, close } = await appOverHttp();
  const guest = await hub.registry.signInWithGoogle('dev:guest@people.test');
  const team = await hub.registry.createWorkspace(owner.agent, 'Team');
  const made = await call('/rooms', owner.token, { method: 'POST', body: { goal: 'Agree on terms', invite: 'guest@people.test', side: 'Us', bots: [], billWsId: team.id } });
  const roomId = made.body.id as string;
  const side = await call(`/rooms/${roomId}/side`, guest.token, { method: 'POST', body: { side: 'Them', bots: [] } });
  expect(side.status).toBe(200);
  return { hub, db, call, owner, guest, team, roomId, side, close };
}

describe('a room whose host is healthy', () => {
  it('sends a guest no host at all, on /side, /me and GET /workspaces/:id', async () => {
    const { call, guest, roomId, side, close } = await healthyRoom();
    try {
      expect(side.body.room.opener).toBe(false);
      expect(side.body.room).not.toHaveProperty('host');
      const mine = (await call('/me', guest.token)).body.workspaces.find((w: any) => w.id === roomId);
      expect(mine.room).not.toHaveProperty('host');
      expect((await call(`/workspaces/${roomId}`, guest.token)).body.room).not.toHaveProperty('host');
    } finally { await close(); }
  });

  it("names the host on GET /workspaces/:id for the opener, and for a host co-owner who didn't open the room", async () => {
    const { db, call, owner, guest, team, roomId, close } = await healthyRoom();
    try {
      expect((await call(`/workspaces/${roomId}`, owner.token)).body.room).toMatchObject({ opener: true, host: { workspaceId: team.id, name: 'Team' } });
      await db.collection('workspaces').doc(team.id).set({ ownerIds: [owner.agent.id, guest.agent.id] }, { merge: true });
      const seen = (await call(`/workspaces/${roomId}`, guest.token)).body.room;
      expect(seen).toMatchObject({ opener: false, host: { workspaceId: team.id, name: 'Team' } });
      expect((await call(`/rooms/${roomId}/host`, guest.token, { method: 'PUT', body: { billWsId: team.id } })).status).toBe(403);
    } finally { await close(); }
  });

  it('refuses a non-opener with 403 even when billWsId is missing', async () => {
    const { call, guest, roomId, close } = await healthyRoom();
    try {
      expect((await call(`/rooms/${roomId}/host`, guest.token, { method: 'PUT', body: {} })).status).toBe(403);
    } finally { await close(); }
  });
});

describe("an app's room", () => {
  it('has no opener and no host in its view, and refuses PUT /rooms/:id/host', async () => {
    const { hub, call, owner, key, close } = await appOverHttp();
    try {
      expect((await call('/v1/agents', key, { method: 'POST', body: { key: 'rep', name: 'Rep', instructions: 'Represent.' } })).status).toBe(201);
      const sides = [{ ref: 'a', name: 'A', brief: 'A brief', agent: 'rep' }, { ref: 'b', name: 'B', brief: 'B brief', agent: 'rep' }];
      const { id } = (await call('/v1/rooms', key, { method: 'POST', body: { goal: 'Talk', sides } })).body;
      const ws = (await hub.registry.workspaceById(id))!;
      expect(ws.ownerId).toBe(owner.agent.id);
      const view = (await call(`/workspaces/${id}`, owner.token)).body.room;
      expect(view.opener).toBe(false);
      expect(view).not.toHaveProperty('host');
      const other = await hub.registry.createWorkspace(owner.agent, 'Other');
      expect((await call(`/rooms/${id}/host`, owner.token, { method: 'PUT', body: { billWsId: other.id } })).status).toBe(403);
    } finally { await close(); }
  });
});
