import { describe, expect, it } from 'vitest';
import { FieldValue } from '../src/db/types.js';
import { billingWorkspace } from '../src/hub/hubApps.js';
import type { AgentRecord } from '../src/registry/types.js';
import { appOverHttp, testPerson } from './helpers.js';

describe("a room's host: the one workspace that pays every turn in it", () => {
  async function setup() {
    const t = await appOverHttp();
    const guest = await testPerson(t.hub.registry, 'Guest');
    const open = (person: AgentRecord, billWsId?: string) =>
      t.hub.rooms.create(person, { goal: 'Agree on terms', invite: guest.email!, side: 'Us', bots: [], brief: '', ...(billWsId ? { billWsId } : {}) });
    const archive = (id: string) => t.db.collection('workspaces').doc(id).set({ archived: true }, { merge: true });
    const roomWs = async (id: string) => (await t.hub.registry.workspaceDoc(id))!;
    return { ...t, guest, open, archive, roomWs };
  }

  it("is stored when a person opens a room without picking one: the opener's home workspace, and who opened it", async () => {
    const { hub, owner, open, close } = await setup();
    try {
      const { workspace, room } = await open(owner.agent);
      const home = (await hub.registry.homeWorkspace(owner.agent.id))!.id;
      expect(room.billWsId).toBe(home);
      expect(room.openerId).toBe(owner.agent.id);
      expect((await hub.registry.workspaceDoc(workspace.id))!.room).toMatchObject({ billWsId: home, openerId: owner.agent.id });
    } finally { await close(); }
  });

  it("is stored when an app opens a room: the app's workspace", async () => {
    const { hub, call, ws, key, close } = await setup();
    try {
      expect((await call('/v1/agents', key, { method: 'POST', body: { key: 'rep', name: 'Rep', instructions: 'You represent a side.' } })).status).toBe(201);
      const sides = [{ ref: 'a:1', name: 'A', brief: '', agent: 'rep' }, { ref: 'b:2', name: 'B', brief: '', agent: 'rep' }];
      const { id } = (await call('/v1/rooms', key, { method: 'POST', body: { goal: 'Talk', sides } })).body;
      expect((await hub.registry.workspaceDoc(id))!.room!.billWsId).toBe(ws.id);
    } finally { await close(); }
  });

  it("pays for the guest's side and the moderator, not the guest", async () => {
    const { hub, owner, guest, open, roomWs, close } = await setup();
    try {
      const team = await hub.registry.createWorkspace(owner.agent, 'Team');
      const { workspace } = await open(owner.agent, team.id);
      const room = await hub.rooms.joinSide((await hub.registry.get(guest.id))!, workspace.id, { side: 'Them', bots: [], brief: '' });
      const guestCorner = room.sides.find((s) => s.id === guest.id)!.corner;
      const moderator = await hub.rooms.moderator(workspace.id);
      expect(await billingWorkspace(hub, `channel:${guestCorner}`, (await hub.registry.get(guest.id))!)).toBe(team.id);
      expect(await billingWorkspace(hub, `channel:${room.shared}`, moderator)).toBe(team.id);
      expect(await hub.rooms.hostOf(await roomWs(workspace.id))).toEqual({ workspaceId: team.id });
    } finally { await close(); }
  });

  it('names why it cannot pay: archived, no longer the opener\'s, gone, or never found', async () => {
    const { hub, db, owner, open, archive, roomWs, close } = await setup();
    try {
      const archived = await hub.registry.createWorkspace(owner.agent, 'Archived');
      const a = (await open(owner.agent, archived.id)).workspace;
      await archive(archived.id);
      expect(await hub.rooms.hostOf(await roomWs(a.id))).toEqual({ workspaceId: archived.id, lost: 'archived' });

      const taken = await hub.registry.createWorkspace(owner.agent, 'Taken');
      const t = (await open(owner.agent, taken.id)).workspace;
      await db.collection('workspaces').doc(taken.id).set({ ownerId: 'someone-else', ownerIds: [] }, { merge: true });
      expect(await hub.rooms.hostOf(await roomWs(t.id))).toEqual({ workspaceId: taken.id, lost: 'not_owner' });

      const gone = await hub.registry.createWorkspace(owner.agent, 'Gone');
      const g = (await open(owner.agent, gone.id)).workspace;
      await db.collection('workspaces').doc(gone.id).delete();
      expect(await hub.rooms.hostOf(await roomWs(g.id))).toEqual({ workspaceId: gone.id, lost: 'missing' });

      const broke = await testPerson(hub.registry, 'Broke');
      const b = (await open(broke)).workspace;
      expect(await hub.rooms.hostOf(await roomWs(b.id))).toEqual({ lost: 'none' });
      expect(await billingWorkspace(hub, `channel:${(await roomWs(b.id)).room!.shared}`)).toBeUndefined();
    } finally { await close(); }
  });

  it("stays the stored one: archiving the opener's home doesn't move the bill to their next workspace", async () => {
    const { hub, owner, open, archive, roomWs, close } = await setup();
    try {
      const { workspace, room } = await open(owner.agent);
      const home = room.billWsId!;
      await hub.registry.createWorkspace(owner.agent, 'Next');
      await archive(home);
      expect(await hub.rooms.hostOf(await roomWs(workspace.id))).toEqual({ workspaceId: home, lost: 'archived' });
      expect(await billingWorkspace(hub, `channel:${room.shared}`)).toBeUndefined();
    } finally { await close(); }
  });

  it('is none for a room with no stored host: no fallback to the opener\'s home workspace', async () => {
    const { hub, db, owner, open, roomWs, close } = await setup();
    try {
      const { workspace, room } = await open(owner.agent);
      await db.collection('workspaces').doc(workspace.id).update({ 'room.billWsId': FieldValue.delete() });
      expect((await roomWs(workspace.id)).room!.billWsId).toBeUndefined();
      expect(await hub.rooms.hostOf(await roomWs(workspace.id))).toEqual({ lost: 'none' });
      expect(await billingWorkspace(hub, `channel:${room.shared}`)).toBeUndefined();
    } finally { await close(); }
  });

  it("of an app's room is lost once the app's workspace is archived", async () => {
    const { hub, call, ws, key, archive, close } = await setup();
    try {
      expect((await call('/v1/agents', key, { method: 'POST', body: { key: 'rep', name: 'Rep', instructions: 'You represent a side.' } })).status).toBe(201);
      const sides = [{ ref: 'a:1', name: 'A', brief: '', agent: 'rep' }, { ref: 'b:2', name: 'B', brief: '', agent: 'rep' }];
      const { id } = (await call('/v1/rooms', key, { method: 'POST', body: { goal: 'Talk', sides } })).body;
      const room = (await hub.registry.workspaceDoc(id))!.room!;
      await archive(ws.id);
      expect(await billingWorkspace(hub, `channel:${room.shared}`)).toBeUndefined();
    } finally { await close(); }
  });

  it('survives handing the host workspace to someone else: the opener stays a co-owner', async () => {
    const { hub, owner, open, roomWs, close } = await setup();
    try {
      const team = await hub.registry.createWorkspace(owner.agent, 'Team');
      const { workspace } = await open(owner.agent, team.id);
      const heir = await testPerson(hub.registry, 'Heir');
      await hub.registry.agentStore.update(heir.id, { workspaces: [...(heir.workspaces ?? []), team.id] });
      // Transfer is a plans-hub feature; this hub has no plans, so turn it on for the transfer only.
      const hubPlans = hub.registry as unknown as { plans: boolean };
      hubPlans.plans = true;
      await hub.registry.transferWorkspace(owner.agent, team.id, heir.id);
      hubPlans.plans = false;
      expect(await hub.rooms.hostOf(await roomWs(workspace.id))).toEqual({ workspaceId: team.id });
    } finally { await close(); }
  });

  it('can be moved by its opener alone, to a workspace they own, and only in a person room', async () => {
    const { hub, call, key, owner, guest, open, archive, close } = await setup();
    try {
      const first = await hub.registry.createWorkspace(owner.agent, 'First');
      const second = await hub.registry.createWorkspace(owner.agent, 'Second');
      const { workspace } = await open(owner.agent, first.id);
      const joined = await hub.rooms.joinSide((await hub.registry.get(guest.id))!, workspace.id, { side: 'Them', bots: [], brief: '' });
      await archive(first.id);
      expect(await billingWorkspace(hub, `channel:${joined.shared}`)).toBeUndefined();

      const guestNow = (await hub.registry.get(guest.id))!;
      const strangers = await hub.registry.createWorkspace(guestNow, 'Not yours');
      await expect(hub.rooms.rehost((await hub.registry.get(guest.id))!, workspace.id, strangers.id)).rejects.toThrow(/opened the room/);
      await expect(hub.rooms.rehost(owner.agent, workspace.id, strangers.id)).rejects.toThrow(/own/);

      const moved = await hub.rooms.rehost(owner.agent, workspace.id, second.id);
      expect(moved.billWsId).toBe(second.id);
      expect(await billingWorkspace(hub, `channel:${joined.shared}`)).toBe(second.id);

      expect((await call('/v1/agents', key, { method: 'POST', body: { key: 'rep', name: 'Rep', instructions: 'You represent a side.' } })).status).toBe(201);
      const sides = [{ ref: 'a:1', name: 'A', brief: '', agent: 'rep' }, { ref: 'b:2', name: 'B', brief: '', agent: 'rep' }];
      const { id } = (await call('/v1/rooms', key, { method: 'POST', body: { goal: 'Talk', sides } })).body;
      await expect(hub.rooms.rehost((await hub.registry.get(owner.agent.id))!, id, second.id)).rejects.toThrow(/app's workspace/);
    } finally { await close(); }
  });
});
