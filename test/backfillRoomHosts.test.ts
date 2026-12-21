import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { describe, expect, inject, it } from 'vitest';
import { createMongoDb } from '../src/db/mongo.js';
import type { Database } from '../src/db/types.js';
import { Registry } from '../src/registry/registry.js';
import type { AgentRecord, RoomInfo, WorkspaceRecord } from '../src/registry/types.js';
import { backfillCsv, backfillRoomHosts, backfillTotals } from '../src/rooms/backfillHosts.js';
import { testDb, testPerson } from './helpers.js';

const workspace = async (db: Database, id: string) =>
  (await db.collection('workspaces').doc(id).get()).data() as WorkspaceRecord | undefined;

async function oldRoom(registry: Registry, owner: AgentRecord, room: Partial<RoomInfo> = {}) {
  const ws = await registry.createWorkspace(owner, 'Room');
  await registry.updateRoom(ws.id, () => ({ goal: 'Agree', shared: `shared-${ws.id}`, sides: [], ...room }));
  return ws;
}

async function personRoom(db: Database) {
  const registry = new Registry(db);
  const owner = await testPerson(registry, 'Opener');
  const home = await registry.createWorkspace(owner, 'Home');
  const roomWs = await oldRoom(registry, owner);
  return { registry, owner, home, roomWs };
}

async function appRoom(db: Database) {
  const registry = new Registry(db);
  const owner = await testPerson(registry, 'Maker');
  const appWs = await registry.createWorkspace(owner, 'App workspace');
  const roomWs = await oldRoom(registry, owner, { appId: 'app-1' });
  await db.collection('apps').doc('app-1').set({
    id: 'app-1',
    workspaceId: appWs.id,
    name: 'App',
    webhookSecret: 'whsec_test',
    agents: {},
    createdBy: owner.id,
    createdAt: new Date().toISOString(),
  });
  return { owner, appWs, roomWs };
}

describe('backfillRoomHosts', () => {
  it('a dry run reports the host it would set and writes nothing', async () => {
    const db = testDb();
    const { owner, home, roomWs } = await personRoom(db);
    const rows = await backfillRoomHosts(db);
    expect(rows).toEqual([{ roomWsId: roomWs.id, kind: 'person', openerId: owner.id, billWsId: home.id, outcome: 'backfilled' }]);
    expect(backfillCsv(rows)).toBe(`roomWsId,kind,openerId,billWsId,outcome\n${roomWs.id},person,${owner.id},${home.id},backfilled`);
    expect(backfillTotals(rows)).toEqual({ rooms: 1, backfilled: 1, hostLost: 0 });
    expect((await workspace(db, roomWs.id))?.room).toMatchObject({ goal: 'Agree' });
    expect((await workspace(db, roomWs.id))?.room?.billWsId).toBeUndefined();
    expect(((await workspace(db, roomWs.id))?.room as RoomInfo & { openerId?: string })?.openerId).toBeUndefined();
  });

  it('apply sets the host and opener, and a second run changes nothing', async () => {
    const db = testDb();
    const { owner, home, roomWs } = await personRoom(db);
    const rows = await backfillRoomHosts(db, { apply: true });
    expect(rows).toEqual([{ roomWsId: roomWs.id, kind: 'person', openerId: owner.id, billWsId: home.id, outcome: 'backfilled' }]);
    const after = await workspace(db, roomWs.id);
    expect(after?.room).toMatchObject({ billWsId: home.id, openerId: owner.id });

    expect(await backfillRoomHosts(db, { apply: true })).toEqual([]);
    expect(await workspace(db, roomWs.id)).toEqual(after);
  });

  it('reports an opener with no owned workspace as host_lost and writes nothing', async () => {
    const db = testDb();
    const registry = new Registry(db);
    const owner = await testPerson(registry, 'Broke');
    const roomWs = await oldRoom(registry, owner);
    const before = await workspace(db, roomWs.id);
    const rows = await backfillRoomHosts(db, { apply: true });
    expect(rows).toEqual([{ roomWsId: roomWs.id, kind: 'person', openerId: owner.id, billWsId: null, outcome: 'host_lost' }]);
    expect(await workspace(db, roomWs.id)).toEqual(before);
    expect(backfillCsv(rows)).toBe(`roomWsId,kind,openerId,billWsId,outcome\n${roomWs.id},person,${owner.id},,host_lost`);
    expect(backfillTotals(rows)).toEqual({ rooms: 1, backfilled: 0, hostLost: 1 });
  });

  it('skips an archived home workspace', async () => {
    const db = testDb();
    const { owner, home, roomWs } = await personRoom(db);
    await db.collection('workspaces').doc(home.id).set({ archived: true }, { merge: true });
    const before = await workspace(db, roomWs.id);
    const rows = await backfillRoomHosts(db, { apply: true });
    expect(rows).toEqual([{ roomWsId: roomWs.id, kind: 'person', openerId: owner.id, billWsId: null, outcome: 'host_lost' }]);
    expect(await workspace(db, roomWs.id)).toEqual(before);
  });

  it("gives an app room the app's workspace as its host", async () => {
    const db = testDb();
    const { owner, appWs, roomWs } = await appRoom(db);
    const rows = await backfillRoomHosts(db, { apply: true });
    expect(rows).toEqual([{ roomWsId: roomWs.id, kind: 'app', openerId: owner.id, billWsId: appWs.id, outcome: 'backfilled' }]);
    expect((await workspace(db, roomWs.id))?.room).toMatchObject({ appId: 'app-1', billWsId: appWs.id, openerId: owner.id });
  });

  it('keeps an archived app workspace as the host so unarchiving recovers it', async () => {
    const db = testDb();
    const { owner, appWs, roomWs } = await appRoom(db);
    await db.collection('workspaces').doc(appWs.id).set({ archived: true }, { merge: true });
    const rows = await backfillRoomHosts(db, { apply: true });
    expect(rows).toEqual([{ roomWsId: roomWs.id, kind: 'app', openerId: owner.id, billWsId: appWs.id, outcome: 'backfilled' }]);
    expect((await workspace(db, roomWs.id))?.room).toMatchObject({ billWsId: appWs.id, openerId: owner.id });
  });
});

describe('scripts/backfill-room-hosts.ts', () => {
  it('reports a dry run on stdout/stderr and writes only with --apply', async () => {
    const uri = process.env.TEST_MONGODB_URI!;
    const name = `test_${inject('testDbRun')}_backfill_script`;
    const db = createMongoDb(uri, name, { buildIndexes: false });
    const run = (...args: string[]) =>
      promisify(execFile)('node_modules/.bin/tsx', ['scripts/backfill-room-hosts.ts', ...args], { env: { ...process.env, MONGODB_URI: uri, MONGODB_DB: name } });
    try {
      const { owner, home, roomWs } = await personRoom(db);

      const dry = await run();
      expect(dry.stdout.trim().split('\n')).toEqual([
        'roomWsId,kind,openerId,billWsId,outcome',
        `${roomWs.id},person,${owner.id},${home.id},backfilled`,
      ]);
      expect(JSON.parse(dry.stderr)).toMatchObject({ mode: 'dry-run', rooms: 1, backfilled: 1, hostLost: 0 });
      expect((await workspace(db, roomWs.id))?.room?.billWsId).toBeUndefined();

      const applied = await run('--apply');
      expect(JSON.parse(applied.stderr)).toMatchObject({ mode: 'apply', rooms: 1, backfilled: 1, hostLost: 0 });
      expect((await workspace(db, roomWs.id))?.room).toMatchObject({ billWsId: home.id, openerId: owner.id });

      const again = await run('--apply');
      expect(again.stdout.trim()).toBe('roomWsId,kind,openerId,billWsId,outcome');
      expect(JSON.parse(again.stderr)).toMatchObject({ mode: 'apply', rooms: 0, backfilled: 0, hostLost: 0 });
    } finally {
      await db.terminate();
    }
  }, 60_000);
});
