import { describe, expect, it } from 'vitest';
import { FieldValue } from '../src/db/types.js';
import { appOverHttp } from './helpers.js';

/** A room the opener billed to their team, joined by a guest; `coOwner` co-owns the team but has no side. */
async function hostedRoom() {
  const { hub, db, call, owner, close } = await appOverHttp();
  const guest = await hub.registry.signInWithGoogle('dev:guest@people.test');
  const coOwner = await hub.registry.signInWithGoogle('dev:coowner@people.test');
  const team = await hub.registry.createWorkspace(owner.agent, 'Team');
  await db.collection('agents').doc(coOwner.agent.id).update({ workspaces: FieldValue.arrayUnion(team.id) });
  await db.collection('workspaces').doc(team.id).set({ ownerIds: [owner.agent.id, coOwner.agent.id] }, { merge: true });
  const made = await call('/rooms', owner.token, { method: 'POST', body: { goal: 'Agree on terms', invite: 'guest@people.test', side: 'Us', bots: [], billWsId: team.id } });
  expect(made.status).toBe(201);
  const roomId = made.body.id as string;
  expect((await call(`/rooms/${roomId}/side`, guest.token, { method: 'POST', body: { side: 'Them', bots: [] } })).status).toBe(200);
  const shared = made.body.room.shared as string;
  const corner = made.body.room.mySide.corner as string;
  const listed = async (token: string) => (await call('/me', token)).body.workspaces.find((w: any) => w.id === roomId);
  return { hub, db, call, owner, guest, coOwner, team, roomId, shared, corner, listed, close };
}

describe('a host co-owner without a side', () => {
  it('sees the room on /me as view only, with its shared channel', async () => {
    const { coOwner, roomId, shared, listed, close } = await hostedRoom();
    try {
      const room = await listed(coOwner.token);
      expect(room.room).toMatchObject({ viewOnly: true, opener: false, host: { name: 'Team' } });
      expect(room.room).not.toHaveProperty('mySide');
      expect(room.channels.map((c: any) => c.id)).toEqual([shared]);
      expect(room.id).toBe(roomId);
    } finally { await close(); }
  });

  it('reads the shared chat and the document, but not a corner or a brief', async () => {
    const { call, coOwner, roomId, shared, corner, close } = await hostedRoom();
    try {
      expect((await call(`/conversations/channel:${shared}/messages`, coOwner.token)).status).toBe(200);
      const open = await call(`/channels/${shared}/open`, coOwner.token);
      expect(open.status).toBe(200);
      expect(open.body.workspace.room.viewOnly).toBe(true);
      expect(open.body.members.map((m: any) => m.id)).not.toContain(coOwner.agent.id);
      expect((await call(`/rooms/${roomId}/document`, coOwner.token)).status).toBe(200);
      expect([403, 404]).toContain((await call(`/conversations/channel:${corner}/messages`, coOwner.token)).status);
      expect([403, 404]).toContain((await call(`/channels/${corner}/open`, coOwner.token)).status);
      expect([403, 404]).toContain((await call(`/rooms/${roomId}/brief`, coOwner.token)).status);
    } finally { await close(); }
  });

  it('is not a mention candidate for the people in the room', async () => {
    const { call, owner, guest, coOwner, roomId, shared, close } = await hostedRoom();
    try {
      for (const who of [owner, guest]) {
        const open = await call(`/channels/${shared}/open`, who.token);
        expect(open.status).toBe(200);
        expect(open.body.members.map((m: any) => m.id)).not.toContain(coOwner.agent.id);
        const agents = await call(`/agents?workspace=${roomId}`, who.token);
        expect(agents.status).toBe(200);
        expect(agents.body.map((a: any) => a.id)).not.toContain(coOwner.agent.id);
      }
    } finally { await close(); }
  });

  it("can't post in the shared chat", async () => {
    const { call, coOwner, shared, close } = await hostedRoom();
    try {
      const post = await call(`/conversations/channel:${shared}/messages`, coOwner.token, { method: 'POST', body: { text: 'hi' } });
      expect([403, 404]).toContain(post.status);
    } finally { await close(); }
  });

  it("can't remember a decision cited to the shared chat", async () => {
    const { hub, call, owner, coOwner, shared, close } = await hostedRoom();
    try {
      const posted = await call(`/conversations/channel:${shared}/messages`, owner.token, { method: 'POST', body: { text: 'We agree on 30 days' } });
      expect(posted.status).toBe(201);
      const messageId = (posted.body.message ?? posted.body).id as string;
      await expect(hub.rememberDecision(coOwner.agent, { decision: '30 days', messageId })).rejects.toThrow(/Only people in this room/);
      await expect(hub.rememberDecision((await hub.registry.get(owner.agent.id))!, { decision: '30 days', messageId })).resolves.toHaveProperty('id');
    } finally { await close(); }
  });

  it('loses the view once they stop owning the host', async () => {
    const { db, call, owner, coOwner, team, shared, listed, close } = await hostedRoom();
    try {
      await db.collection('workspaces').doc(team.id).set({ ownerIds: [owner.agent.id] }, { merge: true });
      expect(await listed(coOwner.token)).toBeUndefined();
      expect([403, 404]).toContain((await call(`/conversations/channel:${shared}/messages`, coOwner.token)).status);
      expect([403, 404]).toContain((await call(`/channels/${shared}/open`, coOwner.token)).status);
    } finally { await close(); }
  });
});

describe('a host owner who is on a side', () => {
  it('sees the room as a member, not view only', async () => {
    const { owner, listed, close } = await hostedRoom();
    try {
      const room = await listed(owner.token);
      expect(room.room.viewOnly).toBeUndefined();
      expect(room.room.mySide).toBeDefined();
    } finally { await close(); }
  });
});
