import type { AppRecord } from '../apps/apps.js';
import { COLLECTIONS, type Database, type DocumentReference, type Transaction } from '../db/types.js';
import type { AgentRecord, RoomInfo, WorkspaceRecord } from '../registry/types.js';

const APPS = 'apps';

export type RoomKind = 'app' | 'person';
export type BackfillOutcome = 'backfilled' | 'host_lost';

export interface BackfillRow {
  roomWsId: string;
  kind: RoomKind;
  openerId: string;
  billWsId: string | null;
  outcome: BackfillOutcome;
}

// PR 1 adds openerId to RoomInfo; old rooms are read and written before that type lands.
type RoomWithOpener = RoomInfo & { openerId?: string };

type DocSnapshot = Awaited<ReturnType<DocumentReference['get']>>;

/** Reads a migration needs: a transaction's when applying, plain reads for a dry run. */
interface Reader {
  get(ref: DocumentReference): Promise<DocSnapshot>;
  getAll(...refs: DocumentReference[]): Promise<DocSnapshot[]>;
}

function plainReader(db: Database): Reader {
  return {
    get: (ref) => ref.get(),
    getAll: (...refs) => db.getAll(...refs),
  };
}

function txReader(tx: Transaction): Reader {
  return {
    get: (ref) => tx.get(ref),
    getAll: (...refs) => tx.getAll(...refs),
  };
}

/** The opener's oldest active, non-room workspace: the same pick as `Registry.homeWorkspace`. */
async function homeWorkspace(db: Database, reader: Reader, personId: string | undefined): Promise<WorkspaceRecord | null> {
  if (!personId) return null;
  const person = (await reader.get(db.collection(COLLECTIONS.agents).doc(personId))).data() as AgentRecord | undefined;
  if (!person) return null;
  const refs = (person.workspaces ?? []).map((id) => db.collection(COLLECTIONS.workspaces).doc(id));
  if (!refs.length) return null;
  const owned = (await reader.getAll(...refs))
    .filter((s) => s.exists)
    .map((s) => {
      const ws = s.data() as WorkspaceRecord;
      return { ...ws, id: ws.id ?? s.id };
    })
    .filter((w) => w.ownerId === person.id && !w.archived && !w.room);
  return owned.sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0] ?? null;
}

async function appWorkspace(db: Database, reader: Reader, appId: string): Promise<string | null> {
  const app = (await reader.get(db.collection(APPS).doc(appId))).data() as AppRecord | undefined;
  const targetId = app?.workspaceId;
  if (!targetId) return null;
  const target = (await reader.get(db.collection(COLLECTIONS.workspaces).doc(targetId))).data() as WorkspaceRecord | undefined;
  return target && !target.room ? targetId : null;
}

async function planRoom(db: Database, reader: Reader, ws: WorkspaceRecord): Promise<{ row: BackfillRow; host: string | null }> {
  const room = ws.room as RoomWithOpener;
  const kind: RoomKind = room.appId ? 'app' : 'person';
  const openerId = room.openerId ?? ws.ownerId;
  const host = kind === 'app' ? await appWorkspace(db, reader, room.appId!) : ((await homeWorkspace(db, reader, openerId))?.id ?? null);
  return {
    row: { roomWsId: ws.id, kind, openerId, billWsId: host, outcome: host ? 'backfilled' : 'host_lost' },
    host,
  };
}

async function listRooms(db: Database): Promise<WorkspaceRecord[]> {
  const all = await db.collection(COLLECTIONS.workspaces).get();
  return all.docs
    .map((s) => {
      const ws = s.data() as WorkspaceRecord;
      return { ...ws, id: ws.id ?? s.id };
    })
    .filter((ws) => ws.room && !ws.room.billWsId)
    .sort((a, b) => a.id.localeCompare(b.id));
}

async function backfillRoom(db: Database, id: string): Promise<BackfillRow | undefined> {
  return db.runTransaction(async (tx) => {
    const ref = db.collection(COLLECTIONS.workspaces).doc(id);
    const snap = await tx.get(ref);
    if (!snap.exists) return undefined;
    const data = snap.data() as WorkspaceRecord;
    const ws = { ...data, id: data.id ?? id };
    if (!ws.room || ws.room.billWsId) return undefined;
    const { row, host } = await planRoom(db, txReader(tx), ws);
    if (host) {
      const oldRoom = ws.room as RoomWithOpener;
      const room: RoomWithOpener = { ...oldRoom, openerId: oldRoom.openerId ?? ws.ownerId, billWsId: host };
      tx.update(ref, { room });
    }
    return row;
  });
}

/** Every room with no host yet, backfilled (apply) or reported only (dry run, the default). Safe to run again. */
export async function backfillRoomHosts(db: Database, opts: { apply?: boolean } = {}): Promise<BackfillRow[]> {
  const rooms = await listRooms(db);
  const rows: BackfillRow[] = [];
  for (const ws of rooms) {
    if (opts.apply) {
      const row = await backfillRoom(db, ws.id);
      if (row) rows.push(row);
    } else rows.push((await planRoom(db, plainReader(db), ws)).row);
  }
  return rows;
}

const CSV_COLUMNS = ['roomWsId', 'kind', 'openerId', 'billWsId', 'outcome'] as const;

export function backfillCsv(rows: BackfillRow[]): string {
  const cell = (v: unknown) => {
    const s = v == null ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  return [CSV_COLUMNS.join(','), ...rows.map((r) => CSV_COLUMNS.map((c) => cell(r[c])).join(','))].join('\n');
}

export function backfillTotals(rows: BackfillRow[]) {
  const backfilled = rows.filter((r) => r.outcome === 'backfilled').length;
  const hostLost = rows.filter((r) => r.outcome === 'host_lost').length;
  return { rooms: rows.length, backfilled, hostLost };
}
