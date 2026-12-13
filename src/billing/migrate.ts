import { COLLECTIONS, toMillis, type Database } from '../db/types.js';
import { BILLING, type BillingRecord } from '../lib/plans.js';
import { FREE_MEMBERS, homeWorkspaceName, takesSeat } from '../registry/workspaces.js';
import { isPublicWorkspace, type AgentRecord, type WorkspaceRecord } from '../registry/types.js';
import type { Billing } from './billing.js';
import { GRACE_MS, type WorkspaceBilling } from './store.js';

/**
 * Legacy billing → per-workspace billing (pricing §12). Dry run unless `apply`. Idempotent: every doc it
 * writes carries `legacyMigratedAt`, and workspaces that already have a `kind:'workspace'` doc are left alone.
 * Order: Team pools (a converted pool's workspace is then already paid), then Free for every other
 * workspace, then Pro people (their credit lands on a workspace doc that now exists).
 */
export { GRACE_MS } from './store.js';

export interface MigrationReport {
  counts: Record<string, number>;
  /** Things a person has to sort out by hand, one line each. */
  manual: string[];
  /** Upgrade emails to send (printed, never sent). */
  emails: string[];
  /** Paddle calls made (apply) or that would be made (dry run). */
  paddle: string[];
}

export async function migrateBilling(
  db: Database,
  paddle: Pick<Billing, 'cancelAtPeriodEnd'> | undefined,
  opts: { apply: boolean; now?: Date; log?: (line: string) => void },
): Promise<MigrationReport> {
  const { apply } = opts;
  const now = opts.now ?? new Date();
  const at = now.toISOString();
  const log = opts.log ?? (() => {});
  const report: MigrationReport = { counts: {}, manual: [], emails: [], paddle: [] };
  const count = (k: string) => (report.counts[k] = (report.counts[k] ?? 0) + 1);
  const billing = db.collection(BILLING);

  // ponytail: loads every agent, workspace, invite and billing doc into memory; fine for a one-off at today's size.
  const [agentSnap, wsSnap, inviteSnap, billSnap] = await Promise.all([
    db.collection(COLLECTIONS.agents).get(), db.collection(COLLECTIONS.workspaces).get(),
    db.collection(COLLECTIONS.invites).get(), billing.get(),
  ]);
  const agents = agentSnap.docs.map((d) => ({ ...(d.data() as AgentRecord), id: d.id }));
  const workspaces = new Map(wsSnap.docs.map((d) => [d.id, { ...(d.data() as WorkspaceRecord), id: d.id }]));
  const bills = new Map(billSnap.docs.map((d) => [d.id, d.data() as BillingRecord & Partial<WorkspaceBilling> & { legacyMigratedAt?: string }]));
  const live = (ws: WorkspaceRecord | undefined): ws is WorkspaceRecord => !!ws && !ws.room && !ws.archived;
  const seats = (ws: WorkspaceRecord) =>
    agents.filter((a) => (a.workspaces ?? []).includes(ws.id) && takesSeat(ws, a)).length +
    (isPublicWorkspace(ws) ? 0 : inviteSnap.docs.filter((d) => {
      const inv = d.data() as { workspaceId?: string; expiresAt?: Date };
      return inv.workspaceId === ws.id && toMillis(inv.expiresAt) > now.getTime();
    }).length);
  /** Workspaces that have (or, in a dry run, would have) a `kind:'workspace'` doc. */
  const hasWsDoc = new Set([...bills].filter(([, b]) => b.kind === 'workspace').map(([id]) => id));

  // 1. Team pools.
  for (const [id, b] of bills) {
    if (b.kind !== 'company') continue;
    const ws = workspaces.get(id);
    const members = new Set([...(b.owners ?? []), ...agents.filter((a) => a.billingAccountId === id).map((a) => a.id)]);
    const inOne = live(ws) && members.size > 0 && [...members].every((m) => (agents.find((a) => a.id === m)?.workspaces ?? []).includes(id));
    if (!inOne) {
      count('companyManual');
      report.manual.push(`company ${id} (${b.name ?? 'unnamed'}): ${members.size} members not all in workspace ${ws ? ws.name : '(none)'}; sub ${b.paddleSubscriptionId ?? '-'}, credit ${b.extraMicros ?? 0} micros`);
      continue;
    }
    const doc = {
      kind: 'workspace', plan: 'paid', anchorAt: at, status: 'active', goodStanding: true,
      paddleCustomerId: b.paddleCustomerId, paddleSubscriptionId: b.paddleSubscriptionId,
      topupMicros: Math.max(0, b.extraMicros ?? 0), legacyKind: 'company', legacyMigratedAt: at,
    };
    log(`company ${id} → paid workspace "${ws.name}" (customer ${b.paddleCustomerId ?? '-'}, topup ${doc.topupMicros})`);
    if (apply) await billing.doc(id).set(doc);
    hasWsDoc.add(id);
    count('companyConverted');
    // ponytail: the Team subscription keeps its old Paddle price; swapping it to seat pricing is manual.
    report.manual.push(`company ${id}: Paddle subscription ${b.paddleSubscriptionId ?? '-'} still on the Team price; move it to seat pricing`);
  }

  // 2. Every other workspace starts Free; over FREE_MEMBERS gets 30 days before read-only.
  for (const ws of workspaces.values()) {
    // A manual Team pool's doc shares the workspace id; leave it for the person sorting it out.
    if (!live(ws) || hasWsDoc.has(ws.id) || bills.get(ws.id)?.kind === 'company') continue;
    const n = seats(ws);
    const doc: Record<string, unknown> = { kind: 'workspace', plan: 'free', legacyMigratedAt: at };
    if (n > FREE_MEMBERS) doc.graceUntil = new Date(now.getTime() + GRACE_MS).toISOString();
    log(`workspace ${ws.id} "${ws.name}" → free${doc.graceUntil ? ` (${n} members, grace until ${doc.graceUntil})` : ''}`);
    if (apply) await billing.doc(ws.id).set(doc);
    hasWsDoc.add(ws.id);
    count('free');
    if (doc.graceUntil) count('grace');
  }

  // 3. People's plans (docs without `kind`, keyed by agent id).
  for (const [id, b] of bills) {
    if (b.kind || b.legacyMigratedAt) continue;
    const person = agents.find((a) => a.id === id);
    const plan = b.plan as string; // legacy values ('pro', 'team') are gone from the type
    if (plan === 'team') {
      count('teamPersonManual');
      report.manual.push(`person ${id} (${person?.email ?? '?'}): legacy Team plan outside a company pool`);
      continue;
    }
    if (plan !== 'pro') continue;
    const mine = [...workspaces.values()].filter((w) => live(w) && (person?.workspaces ?? []).includes(w.id));
    const target = mine.find((w) => w.ownerId === id && w.name === homeWorkspaceName(person?.name ?? ''))
      ?? mine.sort((x, y) => seats(y) - seats(x))[0];
    if (!person || !target) {
      count('proManual');
      report.manual.push(`pro ${id} (${person?.email ?? '?'}): no workspace for credit ${b.extraMicros ?? 0} micros`);
      continue;
    }
    if (b.paddleSubscriptionId && !b.cancelAtPeriodEnd) {
      const line = `cancel at period end: ${id} sub ${b.paddleSubscriptionId}`;
      if (apply) {
        if (!paddle) { count('proManual'); report.manual.push(`pro ${id}: no Paddle client to cancel ${b.paddleSubscriptionId}`); continue; }
        try { await paddle.cancelAtPeriodEnd(id); }
        catch (e) { count('proManual'); report.manual.push(`pro ${id}: Paddle cancel failed (${(e as Error).message})`); continue; }
      }
      report.paddle.push(line);
    }
    const credit = Math.max(0, b.extraMicros ?? 0);
    log(`pro ${id} → cancel at period end, ${credit} micros to "${target.name}" (${target.id})`);
    if (apply) {
      await db.runTransaction(async (tx) => {
        const wsRef = billing.doc(target.id);
        const cur = ((await tx.get(wsRef)).data() as WorkspaceBilling | undefined)?.topupMicros ?? 0;
        tx.set(wsRef, { topupMicros: cur + credit }, { merge: true });
        tx.update(billing.doc(id), { extraMicros: 0, cancelAtPeriodEnd: true, legacyMigratedAt: at });
      });
    }
    count('proMigrated');
    report.emails.push(`${person.email ?? id}: your Pro plan ends at period end; upgrade "${target.name}" (${target.id}) to keep paid features`);
  }
  return report;
}
