import { COLLECTIONS, type Database, type DocumentReference, FieldValue, type Query } from '../db/types.js';
import type { BillingRecord } from '../lib/plans.js';
import type { AgentRecord, WorkspaceRecord } from '../registry/types.js';

/**
 * Billing PR 2 (docs/design/billing-one-balance.md §2): moves each person's unspent `extraMicros` to their home workspace's
 * `topupMicros`, and re-points their `paddleEvents/topup_*` docs there so a later refund debits the workspace. One
 * transaction per person; a migrated record (`migratedAt`) is skipped, so a second run changes nothing.
 */

const BILLING = 'billing';
const EVENTS = 'paddleEvents';

export type HeldReason = 'not-a-person' | 'no-owned-workspace' | 'workspace-record-not-workspace';

export interface MigrationRow {
  personId: string;
  plan: string;
  extraMicros: number;
  paddleSubscriptionId: string | null;
  status: 'moved' | 'held' | 'already';
  target: string | null;
  heldReason: HeldReason | null;
  repointedTopups: number;
  /** A personal plan or subscription that has to be ended by hand: the migration moves only money. */
  flagged: boolean;
}

type PersonBilling = BillingRecord & { kind?: string; migratedAt?: string; migratedTo?: string };
type TopupDoc = { ownerId: string; micros?: number; scale?: number; at?: string };

/** The reads a migration needs: a transaction's when applying, plain reads for a dry run (a transaction's touch `_txLock` and `_txlocks`). */
interface Reader {
  get(ref: DocumentReference): Promise<DocSnapshot>;
  get(query: Query): Promise<QuerySnapshot>;
  getAll(...refs: DocumentReference[]): Promise<DocSnapshot[]>;
}
type DocSnapshot = Awaited<ReturnType<DocumentReference['get']>>;
type QuerySnapshot = Awaited<ReturnType<Query['get']>>;

function plainReader(db: Database): Reader {
  return {
    get: ((target: DocumentReference | Query) => target.get()) as Reader['get'],
    getAll: (...refs) => db.getAll(...refs),
  };
}

/** The oldest active, non-room workspace the person owns: the same pick as `Registry.homeWorkspace`. */
async function homeWorkspace(db: Database, reader: Reader, person: AgentRecord): Promise<WorkspaceRecord | null> {
  const refs = (person.workspaces ?? []).map((id) => db.collection(COLLECTIONS.workspaces).doc(id));
  if (!refs.length) return null;
  const owned = (await reader.getAll(...refs))
    .filter((s) => s.exists)
    .map((s) => ({ ...(s.data() as WorkspaceRecord), id: s.id }))
    .filter((w) => w.ownerId === person.id && !w.archived && !w.room);
  return owned.sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0] ?? null;
}

/** Each purchase's unspent part: what is left is assumed to be the newest purchases (spending takes the oldest credit first). */
export function unspentPerTopup(topups: { id: string; micros: number; at?: string }[], balance: number): Map<string, number> {
  const newestFirst = [...topups].sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));
  const unspent = new Map<string, number>();
  let left = Math.max(0, balance);
  for (const t of newestFirst) {
    const part = Math.min(Math.max(0, t.micros), left);
    unspent.set(t.id, part);
    left -= part;
  }
  return unspent;
}

interface Move {
  target: string;
  extraMicros: number;
  wsPlan?: string;
  topups: { id: string; micros: number; at?: string }[];
}

async function planPerson(db: Database, reader: Reader, personId: string): Promise<{ row: MigrationRow; move?: Move }> {
  const record = ((await reader.get(db.collection(BILLING).doc(personId))).data() ?? {}) as PersonBilling;
  const extraMicros = record.extraMicros ?? 0;
  const row: MigrationRow = {
    personId,
    plan: record.plan ?? 'free',
    extraMicros,
    paddleSubscriptionId: record.paddleSubscriptionId ?? null,
    status: 'held',
    target: null,
    heldReason: null,
    repointedTopups: 0,
    flagged: (record.plan ?? 'free') !== 'free' || !!record.paddleSubscriptionId,
  };
  if (record.migratedAt) return { row: { ...row, status: 'already', target: record.migratedTo ?? null } };

  const person = (await reader.get(db.collection(COLLECTIONS.agents).doc(personId))).data() as AgentRecord | undefined;
  if (!person || person.kind !== 'human') return { row: { ...row, heldReason: 'not-a-person' } };
  const home = await homeWorkspace(db, reader, { ...person, id: personId });
  if (!home) return { row: { ...row, heldReason: 'no-owned-workspace' } };
  const wsBilling = (await reader.get(db.collection(BILLING).doc(home.id))).data() as { kind?: string; plan?: string } | undefined;
  // A legacy pool record keyed by this workspace id would be overwritten by `kind: 'workspace'`.
  if (wsBilling?.kind && wsBilling.kind !== 'workspace') return { row: { ...row, target: home.id, heldReason: 'workspace-record-not-workspace' } };

  const topupSnaps = (await reader.get(db.collection(EVENTS).where('ownerId', '==', personId))).docs.filter((d) => d.id.startsWith('topup_'));
  const topups = topupSnaps.map((d) => {
    const data = d.data() as TopupDoc;
    return { id: d.id, micros: data.micros ?? 0, at: data.at };
  });
  const moved: MigrationRow = { ...row, status: 'moved', target: home.id, repointedTopups: topups.length };
  return { row: moved, move: { target: home.id, extraMicros, wsPlan: wsBilling?.plan, topups } };
}

async function migratePerson(db: Database, personId: string, clock: () => string): Promise<MigrationRow> {
  return db.runTransaction(async (tx) => {
    const { row, move } = await planPerson(db, tx, personId);
    if (!move) return row;
    // Taken after the reads: a lapse they include must be older than this move, or a refund treats the moved credit as frozen.
    const now = clock();
    const wsId = move.target;
    tx.set(
      db.collection(BILLING).doc(wsId),
      { ownerId: wsId, kind: 'workspace', topupMicros: FieldValue.increment(Math.max(0, move.extraMicros)), ...(move.wsPlan ? {} : { plan: 'free' }), updatedAt: now },
      { merge: true },
    );
    tx.set(db.collection(BILLING).doc(personId), { extraMicros: 0, migratedAt: now, migratedTo: wsId, migratedMicros: move.extraMicros, updatedAt: now }, { merge: true });
    // `at = migratedAt`: the refund path calls a top-up frozen when it predates the workspace's last lapse; moved credit is live.
    const unspent = unspentPerTopup(move.topups, move.extraMicros);
    for (const t of move.topups) tx.set(db.collection(EVENTS).doc(t.id), { ownerId: wsId, micros: unspent.get(t.id) ?? 0, at: now }, { merge: true });
    return row;
  });
}

/** Every person billing record (no `kind`), migrated or (dry run, the default) only reported. A dry run uses no transaction, so it writes nothing. */
export async function migratePersonalCredits(db: Database, opts: { apply?: boolean; now?: () => string } = {}): Promise<MigrationRow[]> {
  const clock = opts.now ?? (() => new Date().toISOString());
  const all = await db.collection(BILLING).get();
  const personIds = all.docs.filter((d) => !(d.data() as { kind?: string }).kind).map((d) => d.id).sort();
  const rows: MigrationRow[] = [];
  for (const id of personIds) rows.push(opts.apply ? await migratePerson(db, id, clock) : (await planPerson(db, plainReader(db), id)).row);
  return rows;
}

const CSV_COLUMNS = ['personId', 'plan', 'extraMicros', 'paddleSubscriptionId', 'status', 'target', 'heldReason', 'repointedTopups', 'flagged'] as const;

export function migrationCsv(rows: MigrationRow[]): string {
  const cell = (v: unknown) => {
    const s = v == null ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  return [CSV_COLUMNS.join(','), ...rows.map((r) => CSV_COLUMNS.map((c) => cell(r[c])).join(','))].join('\n');
}

export function migrationTotals(rows: MigrationRow[]) {
  const sum = (status: MigrationRow['status']) => rows.filter((r) => r.status === status);
  const micros = (rs: MigrationRow[]) => rs.reduce((n, r) => n + Math.max(0, r.extraMicros), 0);
  const moved = sum('moved');
  const held = sum('held');
  return {
    records: rows.length,
    moved: moved.length,
    movedMicros: micros(moved),
    held: held.length,
    heldMicros: micros(held),
    already: sum('already').length,
    repointedTopups: moved.reduce((n, r) => n + r.repointedTopups, 0),
    flagged: rows.filter((r) => r.flagged).map((r) => r.personId),
  };
}
