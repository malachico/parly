import { randomBytes } from 'node:crypto';
import { FieldValue, type Database, type DocumentReference, type Transaction } from '../db/types.js';
import { HubError } from '../lib/errors.js';
import { BILLING, CREDIT_MICROS, limitsOf, type BillingRecord, type Plan } from '../lib/plans.js';
import type { AgentUsage } from '../llm/llm.js';
import type { CreditVoucher } from './billing.js';
import { type CompanyFields, missingCompanyFields } from './company.js';

/** How long a workspace that drops to free keeps writing over FREE_MEMBERS before it turns read-only. */
export const GRACE_MS = 30 * 86_400_000;

const VOUCHERS = 'vouchers';
const EVENTS = 'paddleEvents';
const USAGE = 'usage';
const AGENT_USAGE = 'agentUsage';
const CHARGES = 'creditCharges';
const KEYS = 'llmKeys';
const TURNS = 'llm_turns';
/** How long a turn's spend is kept: far past any turn. */
const TURN_TTL_MS = 7 * 86_400_000;
const WS_GRANTS = 'wsGrants';
/** Under COLLAB_GATE: hub-minted turns (`turns/{id}`) and each agent's open one per conversation (`turn_open/{agentId}_{conversationId}`). */
const MINTED_TURNS = 'turns';
const OPEN_TURNS = 'turn_open';
/** A minted turn: 200 credits, sliding 15 min, never past 2h from its mint (pricing §3). */
export const TURN_BUDGET_MICROS = 200 * 10_000;
export const TURN_SLIDE_MS = 15 * 60_000;
export const TURN_MAX_MS = 2 * 3_600_000;
export type MintedTurn = { id: string; agentId: string; conversationId: string; wsId?: string; budget: number; exp: number; mintedAt: number };
/** `billing/{wsId}` under COLLAB_GATE: the workspace is the payer. Seats/Paddle (later PRs) fill in the rest. */
export type WorkspaceBilling = {
  kind: 'workspace';
  plan?: 'free' | 'paid';
  anchorAt?: string;
  status?: 'active' | 'cancelling' | 'past_due';
  topupMicros?: number;
  // ponytail: unfrozen into topupMicros by the upgrade checkout, which isn't built yet (web PR7)
  frozenTopupMicros?: number;
  /** When the last lapse froze `topupMicros`: a top-up bought before it is refunded from `frozenTopupMicros`. */
  frozenAt?: string;
  goodStanding?: boolean;
  paddleSubscriptionId?: string;
  /** 'year': seats bill at the annual rate (still monthly in arrears). */
  interval?: 'month' | 'year';
  /** Seats the yearly subscription paid for up front, from its webhook item quantities. Set only while it is active. */
  prepaid?: Record<SeatKind, number>;
  paddleCustomerId?: string;
  /** When a seat batch's payment failed: the workspace turns free 7 days later. */
  failedAt?: string;
  /** Cancelled: free at this time (the period's end). Paddle-side (card gone, goodStanding false) blocks at once; hub-side (status 'cancelling') runs to the end. */
  cancelAt?: string;
  /** Who cancelled: 'paddle' (the subscription ended there) blocks at once; else a hub-side cancel runs to cancelAt. */
  canceledBy?: 'paddle';
  /** A Paddle subscription the hub still has to cancel (a lapse); the sweep retries until Paddle takes it. */
  cancelSubId?: string;
  /** Owner's hard cap on a period's pay-as-you-go bill, in billed micro-dollars (none → 0: no PAYG). Paid plan only. */
  paygCapMicros?: number;
  /** When a paid workspace went free: over FREE_MEMBERS, it is read-only from then (§10). */
  lapsedAt?: string;
  /** Legacy migration (§12): a never-paid Free workspace over FREE_MEMBERS turns read-only at this time. */
  graceUntil?: string;
  /** `occurred_at` of the newest subscription event applied: an older one can't overwrite newer state. */
  subscriptionEventAt?: string;
  /** Set by an owner starting checkout; the linking webhook's `custom_data.checkoutNonce` must match (custom_data is client-forgeable). */
  checkoutNonce?: string;
  /** Comped by a super admin (POST /admin/workspaces/:id/billing): plan 'paid' for seats and limits, with no Paddle subscription, no seats billed and no AI credit. A real subscription linking replaces it. */
  comp?: boolean;
  /** A dated comp ends here: the daily sweep (`expireComps`) puts it back on free with a grace. Unset: the comp never ends. */
  compUntil?: string;
};
/** A seat charge's outcome sets the workspace's standing, except once it lapsed (a late event) or after a Paddle-side cancel (the final charge can't un-cancel it). */
const standingFollows = (b: WorkspaceBilling) => b.plan === 'paid' && !b.comp && !paddleCancelled(b);
/** Paddle-side cancel (card gone): blocked now, its final charge tried once at cancelAt. */
const paddleCancelled = (b: WorkspaceBilling) => !!b.cancelAt && b.canceledBy === 'paddle';
/** When the period holding `now` ends. A period starts within 31 days, so 32 days past its start falls in the next one. */
const periodEnd = (b: WorkspaceBilling, now: string) => new Date(periodOfWs(b, new Date(Date.parse(periodOfWs(b, new Date(now))) + 32 * 86_400_000))).toISOString();
const SEATS = 'seats';
export type SeatKind = 'person' | 'agent';
/** A seat's monthly price and the credit it grants (pricing §2). */
export const SEAT_PRICE_CENTS: Record<SeatKind, number> = { person: 1000, agent: 500 };
export const ANNUAL_SEAT_PRICE_CENTS: Record<SeatKind, number> = { person: 800, agent: 400 };
/** A Free workspace's AI credit each month (300 credits), unless its period's grants say otherwise. Top-ups spend on top. */
export const FREE_WS_CREDIT_MICROS = 300 * CREDIT_MICROS;
export const SEAT_CREDIT_MICROS: Record<SeatKind, number> = { person: 500 * CREDIT_MICROS, agent: 250 * CREDIT_MICROS };
/** `seats/{wsId}|{period}|{memberId}`: one per active member per paid period, charged in arrears. `provisional`: the micros granted up front. */
type Seat = {
  wsId: string;
  period: string;
  memberId: string;
  kind: SeatKind;
  status: 'pending' | 'charging' | 'charged' | 'failed' | 'refunded';
  batchId?: string;
  activatedAt: string;
  chargedAt?: string;
  txnId?: string;
  provisional: number;
};
/** `seatBatches/{wsId}|{period}`: one Paddle charge for a period's seats. 'claimed' until `leaseUntil` (a sweep is sending it), then retried; 'sent' once Paddle has it. */
const SEAT_BATCHES = 'seatBatches';
const SEAT_BATCH_LEASE_MS = 5 * 60_000;
/** A failed payment that no retry fixes turns the workspace free after this (§5). */
const LAPSE_AFTER_FAILURE_MS = 7 * 86_400_000;
type SeatBatch = { wsId: string; period: string; batchId: string; state: 'claimed' | 'sent'; leaseUntil: number; paygMicros?: number; annual?: boolean; prepaid?: Record<SeatKind, number> };
/** `paddleEvents/seattxn_{txnId}`: a completed seat charge and the seat credit it still stands for (refunds take it down). */
type SeatTxn = { wsId: string; period: string; batchId: string; micros: number; paygMicros?: number; annual?: boolean };
/** The paid period before `period` (a `YYYY-MM-DD` anniversary start). */
const prevPeriod = (billing: WorkspaceBilling, period: string) => periodOfWs(billing, new Date(Date.parse(period) - 1));
/** A usage period: the UTC calendar month. */
export const periodOf = (at = new Date()) => at.toISOString().slice(0, 7);
/**
 * A workspace's usage period at `at`: free (or no billing doc) → the UTC month; paid → the monthly anniversary of
 * `anchorAt` (`YYYY-MM-DD` of the period's start), a day-31 anchor clamped to the month's last day.
 */
export function periodOfWs(billing: Pick<WorkspaceBilling, 'plan' | 'anchorAt'> | undefined, at = new Date()): string {
  const a = billing?.plan === 'paid' && billing.anchorAt ? new Date(billing.anchorAt) : undefined;
  if (!a || Number.isNaN(a.getTime())) return periodOf(at);
  const startIn = (y: number, m: number) =>
    new Date(Date.UTC(y, m, Math.min(a.getUTCDate(), new Date(Date.UTC(y, m + 1, 0)).getUTCDate()), a.getUTCHours(), a.getUTCMinutes(), a.getUTCSeconds(), a.getUTCMilliseconds()));
  let start = startIn(at.getUTCFullYear(), at.getUTCMonth());
  if (start > at) start = startIn(at.getUTCFullYear(), at.getUTCMonth() - 1);
  return start.toISOString().slice(0, 10);
}
const REFERRAL_CREDITS = 100;
const REFERRALS_MAX = 10;
export const AI_MARKUP = 2;
/** What a model call that cost us `cost` micro-dollars costs its payer, in micro-dollars. */
export const markedUpMicros = (cost: number) => Math.ceil(Math.max(0, cost) * AI_MARKUP);
/** What `micros` of spend past the pool (already at AI_MARKUP) bills as pay-as-you-go: the same cost ×2. */
export const paygBilledMicros = (micros: number) => micros;

export type ShowcaseAwardArgs = {
  poolId: string;
  poolCredits: number;
  recipientId: string;
  amount: number;
  ceiling: number;
  key: string;
  judgeId: string;
  judgeOwnerId: string;
};
export type ShowcaseAwardResult = { ok: true; awarded: number; recipientTotal: number; poolRemaining: number } | { ok: false; error: string };

/**
 * Persistence for billing and LLM meter:
 * billing records (`billing`), vouchers and redemptions (`vouchers`),
 * Paddle idempotency events (`paddleEvents`), monthly/daily usage (`usage`),
 * per-agent usage (`agentUsage`), credit charge idempotency marks (`creditCharges`),
 * agent LLM keys (`llmKeys`), and showcase awards (`showcasePools`, `showcaseAwards`, `showcaseAwardLog`).
 */
export class BillingStore {
  constructor(private readonly db: Database) {}

  private col() {
    return this.db.collection(BILLING);
  }

  // ---- billing records --------------------------------------------------------------------------

  async getBilling(ownerId: string): Promise<BillingRecord | undefined> {
    return (await this.col().doc(ownerId).get()).data() as BillingRecord | undefined;
  }

  /**
   * The company (a workspace-keyed pool) this person's usage bills, only while its plan is Team: their
   * `billingAccountId` if set (it wins, even when that company is inactive), else the oldest active company they own.
   * ponytail: one indexed `owners` query per call for unlinked people on the model-call path; cache per person if it shows in latency.
   */
  async billingAccountOf(personId: string): Promise<string | undefined> {
    const active = (rec: BillingRecord | undefined) => limitsOf(rec, 0).plan === 'team';
    const id = ((await this.db.collection('agents').doc(personId).get()).data() as { billingAccountId?: string } | undefined)?.billingAccountId;
    if (id) return active(await this.getBilling(id)) ? id : undefined;
    const owned = (await this.col().where('owners', 'array-contains', personId).get()).docs.filter((d) => active(d.data() as BillingRecord)).map((d) => d.id);
    if (owned.length < 2) return owned[0];
    const born = new Map(await Promise.all(owned.map(async (w) => [w, String(((await this.workspace(w)) as { createdAt?: unknown } | undefined)?.createdAt ?? '')] as const)));
    return owned.sort((a, b) => born.get(a)!.localeCompare(born.get(b)!) || a.localeCompare(b))[0];
  }

  /** A company's billing record: marked `kind: 'company'`, or (ponytail: legacy, until every pool is backfilled) keyed by a workspace id. */
  async isCompany(id: string): Promise<boolean> {
    return (await this.getBilling(id))?.kind === 'company' || this.isWorkspace(id);
  }

  async isWorkspace(id: string): Promise<boolean> {
    return (await this.db.collection('workspaces').doc(id).get()).exists;
  }

  /** A workspace's name, domains and owners, to word a company pool's budget stop and name its company. */
  async workspace(id: string): Promise<{ name?: string; domains?: string[]; ownerId?: string; ownerIds?: string[] } | undefined> {
    return (await this.db.collection('workspaces').doc(id).get()).data() as { name?: string; domains?: string[]; ownerId?: string; ownerIds?: string[] } | undefined;
  }

  /** Model spend this period on a pool (agentUsage rows billed to it); an agent may have several rows (a legacy one and its own), so callers sum. */
  async agentUsageBilledTo(ownerId: string, period: string): Promise<{ agentId: string; micros: number }[]> {
    const snap = await this.db.collection(AGENT_USAGE).where('ownerId', '==', ownerId).where('period', '==', period).get();
    return snap.docs.map((d) => d.data() as { agentId: string; micros: number });
  }

  async setPlan(ownerId: string, change: { plan: Plan; allowanceUsd?: number | null; maxWorkspaces?: number | null; maxParticipants?: number | null }): Promise<BillingRecord> {
    const update: Record<string, unknown> = { ownerId, plan: change.plan, updatedAt: new Date().toISOString() };
    if (change.allowanceUsd !== undefined) update.allowanceUsd = change.allowanceUsd === null ? FieldValue.delete() : change.allowanceUsd;
    if (change.maxWorkspaces !== undefined) update.maxWorkspaces = change.maxWorkspaces === null ? FieldValue.delete() : change.maxWorkspaces;
    if (change.maxParticipants !== undefined) update.maxParticipants = change.maxParticipants === null ? FieldValue.delete() : change.maxParticipants;
    await this.col().doc(ownerId).set(update, { merge: true });
    return (await this.getBilling(ownerId))!;
  }

  /** A company pool's monthly budget in micros; null removes it. */
  async setBudget(ownerId: string, micros: number | null): Promise<void> {
    await this.col().doc(ownerId).set({ ownerId, budgetMicros: micros === null ? FieldValue.delete() : micros, updatedAt: new Date().toISOString() }, { merge: true });
  }

  async ownerOfSubscription(subscriptionId: string): Promise<string | undefined> {
    const snap = await this.col().where('paddleSubscriptionId', '==', subscriptionId).limit(1).get();
    return snap.docs[0]?.id;
  }

  async ownerOfCustomer(customerId: string): Promise<string | undefined> {
    const snap = await this.col().where('paddleCustomerId', '==', customerId).limit(1).get();
    return snap.docs[0]?.id;
  }

  // ---- vouchers ---------------------------------------------------------------------------------

  async createVoucher(voucher: CreditVoucher): Promise<boolean> {
    const ref = this.db.collection(VOUCHERS).doc(voucher.code);
    return this.db.runTransaction(async (tx) => {
      if ((await tx.get(ref)).exists) return false;
      tx.create(ref, voucher);
      return true;
    });
  }

  async listVouchers(limit = 100): Promise<CreditVoucher[]> {
    return (await this.db.collection(VOUCHERS).orderBy('createdAt', 'desc').limit(limit).get()).docs.map((d) => d.data() as CreditVoucher);
  }

  async disableVoucher(code: string, adminId: string): Promise<'not_found' | 'done'> {
    const ref = this.db.collection(VOUCHERS).doc(code);
    return this.db.runTransaction(async (tx) => {
      const voucher = (await tx.get(ref)).data() as CreditVoucher | undefined;
      if (!voucher) return 'not_found';
      if (voucher.active) tx.update(ref, { active: false, disabledBy: adminId, disabledAt: new Date().toISOString() });
      return 'done';
    });
  }

  async redeemVoucher(
    ownerId: string,
    code: string,
  ): Promise<
    | { outcome: 'ok'; creditsAdded: number; extraCredits: number }
    | { outcome: 'not_found' }
    | { outcome: 'already_used' }
    | { outcome: 'disabled' }
    | { outcome: 'expired' }
    | { outcome: 'usage_limit' }
    | { outcome: 'overflow' }
    | { outcome: 'workspace_only' }
  > {
    const ref = this.db.collection(VOUCHERS).doc(code);
    const redemption = ref.collection('redemptions').doc(ownerId);
    const billingRef = this.col().doc(ownerId);
    return this.db.runTransaction(async (tx) => {
      const [voucherDoc, used, billingDoc] = await tx.getAll(ref, redemption, billingRef);
      const voucher = voucherDoc!.data() as CreditVoucher | undefined;
      if (!voucher) return { outcome: 'not_found' };
      if (voucher.kind === 'comp') return { outcome: 'workspace_only' };
      if (used!.exists) return { outcome: 'already_used' };
      if (!voucher.active) return { outcome: 'disabled' };
      const now = new Date().toISOString();
      if (now >= voucher.redeemBefore) return { outcome: 'expired' };
      if (voucher.usedCount >= voucher.maxUses) return { outcome: 'usage_limit' };
      const billing = billingDoc!.data() as BillingRecord | undefined;
      const extraMicros = (billing?.extraMicros ?? 0) + voucher.credits * CREDIT_MICROS;
      if (!Number.isSafeInteger(extraMicros) || extraMicros < 0) return { outcome: 'overflow' };
      tx.create(redemption, { credits: voucher.credits, micros: voucher.credits * CREDIT_MICROS, redeemedAt: now });
      tx.update(ref, { usedCount: voucher.usedCount + 1 });
      tx.set(billingRef, { ownerId, plan: billing?.plan ?? 'free', extraMicros, updatedAt: now }, { merge: true });
      return { outcome: 'ok', creditsAdded: voucher.credits, extraCredits: extraMicros / CREDIT_MICROS };
    });
  }

  // ---- Paddle webhook transactions --------------------------------------------------------------

  /** One webhook event in a transaction, at most once: 'seen' if its id was already recorded, else `body`, whose `done` records it. */
  private onEvent(
    eventId: string,
    eventType: string,
    now: string,
    body: (tx: Transaction, done: (outcome: 'done' | 'ignored') => 'done' | 'ignored') => Promise<'done' | 'ignored'>,
  ): Promise<'done' | 'seen' | 'ignored'> {
    const seen = this.db.collection(EVENTS).doc(eventId);
    return this.db.runTransaction(async (tx) => {
      if ((await tx.get(seen)).exists) return 'seen' as const;
      return body(tx, (outcome) => {
        tx.create(seen, { type: eventType, at: now });
        return outcome;
      });
    });
  }

  async handleSubscriptionEvent(
    eventId: string,
    eventType: string,
    ownerId: string | undefined,
    data: {
      status?: string;
      customer_id?: string;
      id?: string;
      current_billing_period?: { ends_at?: string };
      scheduled_change?: { action?: string };
    },
    occurredAt: string | undefined,
    now: string,
    team?: { seats: number },
    company?: CompanyFields,
  ): Promise<'done' | 'seen' | 'ignored'> {
    return this.onEvent(eventId, eventType, now, async (tx, done) => {
      if (!ownerId) return done('ignored');
      const ref = this.col().doc(ownerId);
      const current = (await tx.get(ref)).data() as BillingRecord | undefined;
      const paying = ['active', 'trialing', 'past_due'].includes(data.status ?? '');
      if (!paying && current?.paddleSubscriptionId && current.paddleSubscriptionId !== data.id) return done('ignored');
      // ponytail: first Team subscription wins a pool; another one (e.g. a $75 checkout by someone who knows the owner's id) is ignored until the first ends or lapses. A legit replacement needs the first cancelled.
      if (team && limitsOf(current, 0).plan === 'team' && current?.paddleSubscriptionId && current.paddleSubscriptionId !== data.id) return done('ignored');
      if (occurredAt && current?.subscriptionEventAt && Date.parse(occurredAt) < Date.parse(current.subscriptionEventAt)) return done('ignored');
      tx.set(
        ref,
        {
          ownerId,
          plan: paying ? (team ? 'team' : 'pro') : 'free',
          ...(team ? { seats: team.seats } : {}),
          ...missingCompanyFields(current, company),
          // ponytail: a Team pool keeps the buyer's paddleCustomerId (its portal needs it), so ownerOfCustomer's limit(1) may pick
          // the pool or the buyer's own doc for a customer-only event; only adjustments without custom_data hit that fallback.
          paddleCustomerId: data.customer_id,
          paddleSubscriptionId: data.id,
          ...(data.current_billing_period?.ends_at ? { periodEnd: data.current_billing_period.ends_at } : {}),
          cancelAtPeriodEnd: data.scheduled_change?.action === 'cancel',
          ...(paying ? {} : { allowanceUsd: FieldValue.delete() }),
          ...(occurredAt ? { subscriptionEventAt: occurredAt } : {}),
          updatedAt: now,
        },
        { merge: true },
      );
      return done('done');
    });
  }

  async handleTopupTransaction(
    eventId: string,
    eventType: string,
    ownerId: string | undefined,
    transactionId: string | undefined,
    customerId: string | undefined,
    micros: number,
    now: string,
    company?: CompanyFields,
    scale = 1,
    /** COLLAB_GATE: `ownerId` is a workspace paying for itself; with no billing record yet, this top-up makes one (`kind: 'workspace'`). */
    wsPayer = false,
  ): Promise<'done' | 'seen' | 'ignored'> {
    return this.onEvent(eventId, eventType, now, async (tx, done) => {
      if (!ownerId || !micros) return done('ignored');
      const ref = this.col().doc(ownerId);
      const current = (await tx.get(ref)).data() as BillingRecord | undefined;
      if (transactionId) tx.set(this.db.collection(EVENTS).doc(`topup_${transactionId}`), { ownerId, micros, scale, at: now });
      // COLLAB_GATE §6: a workspace's top-up spends past its monthly credits, Free or paid.
      const ws = (current as unknown as WorkspaceBilling | undefined)?.kind === 'workspace' || (wsPayer && !current); // no record yet: a legacy pool without `kind` stays a pool
      const field = ws ? 'topupMicros' : 'extraMicros';
      tx.set(
        ref,
        {
          ownerId,
          ...(ws && !current ? { kind: 'workspace' } : {}),
          [field]: FieldValue.increment(micros),
          ...(current?.plan ? {} : { plan: 'free' }),
          ...(customerId ? { paddleCustomerId: customerId } : {}),
          ...missingCompanyFields(current, ws && !current ? undefined : company),
          updatedAt: now,
        },
        { merge: true },
      );
      return done('done');
    });
  }

  async handleAdjustmentEvent(
    eventId: string,
    eventType: string,
    ownerId: string | undefined,
    adjId: string | undefined,
    transactionId: string | undefined,
    status: string,
    action: string | undefined,
    refundMicros: number,
    now: string,
  ): Promise<'done' | 'seen' | 'ignored'> {
    return this.onEvent(eventId, eventType, now, async (tx, done) => {
      const adjRef = adjId ? this.db.collection(EVENTS).doc(`adj_${adjId}`) : undefined;
      if (adjRef && (await tx.get(adjRef)).exists) return done('ignored');
      if (status === 'approved' && (action === 'refund' || action === 'chargeback' || !action)) {
        const seatTxnRef = transactionId ? this.db.collection(EVENTS).doc(`seattxn_${transactionId}`) : undefined;
        const seatTxn = seatTxnRef ? ((await tx.get(seatTxnRef)).data() as SeatTxn | undefined) : undefined;
        if (seatTxn) {
          // ponytail: a refund pays back the Usage line first, then seats; Paddle's per-line split isn't read. Refund seats with Usage → refund the whole charge.
          const payg = Math.min(refundMicros, seatTxn.paygMicros ?? 0);
          // Seat credit per cent charged is the same for either kind, at the rate the charge was made.
          const cents = (seatTxn.annual ? ANNUAL_SEAT_PRICE_CENTS : SEAT_PRICE_CENTS).person;
          const reversed = Math.min(Math.round(((refundMicros - payg) * SEAT_CREDIT_MICROS.person) / (cents * CREDIT_MICROS)), seatTxn.micros);
          if (payg > 0) tx.set(seatTxnRef!, { paygMicros: FieldValue.increment(-payg) }, { merge: true });
          if (reversed <= 0) {
            if (payg <= 0) return done('ignored');
            if (adjRef) tx.create(adjRef, { type: eventType, at: now, clawback: 0 });
            return done('done');
          }
          const seats = await this.batchSeats(tx, seatTxn.wsId, seatTxn.period, seatTxn.batchId);
          if (adjRef) tx.create(adjRef, { type: eventType, at: now, clawback: reversed });
          tx.set(seatTxnRef!, { micros: FieldValue.increment(-reversed) }, { merge: true });
          tx.set(this.db.collection(WS_GRANTS).doc(`${seatTxn.wsId}|${seatTxn.period}`), { seatMicros: FieldValue.increment(-reversed) }, { merge: true });
          // ponytail: a partial refund leaves the seats charged (and their members' next provisional credit); per-seat refunds would need per-seat amounts.
          if (reversed === seatTxn.micros) for (const s of seats) tx.update(s.ref, { status: 'refunded' });
          return done('done');
        }
        const topupDoc = transactionId ? this.db.collection(EVENTS).doc(`topup_${transactionId}`) : undefined;
        const topupSnap = topupDoc ? await tx.get(topupDoc) : undefined;
        const topup = topupSnap?.data() as { micros?: number; ownerId?: string; scale?: number; at?: string } | undefined;
        const recordedMicros = topup?.micros;
        // The record the top-up credited (a person's, or a company pool's): one Paddle customer can buy for both.
        const payer = topup?.ownerId ?? ownerId;
        if (!recordedMicros || !payer) return done('ignored');
        if (refundMicros > 0) {
          const ref = this.col().doc(payer);
          const current = (await tx.get(ref)).data() as BillingRecord | undefined;
          const ws = current as unknown as WorkspaceBilling | undefined;
          // A workspace top-up bought before its last lapse was frozen with it (ponytail: records older than `at` guess: live, else frozen).
          const frozen = topup?.at ? !!ws?.frozenAt && topup.at < ws.frozenAt : (ws?.topupMicros ?? 0) <= 0;
          const field = ws?.kind !== 'workspace' ? 'extraMicros' : frozen ? 'frozenTopupMicros' : 'topupMicros';
          const currentExtra = (current as unknown as Record<string, number | undefined>)?.[field] ?? 0;
          const reversed = Math.min(Math.round(refundMicros * (topup?.scale ?? 1)), recordedMicros);
          const clawback = Math.min(reversed, currentExtra);
          if (adjRef) tx.create(adjRef, { type: eventType, at: now, clawback });
          if (topupDoc) tx.set(topupDoc, { micros: FieldValue.increment(-reversed) }, { merge: true });
          tx.set(
            ref,
            {
              ownerId: payer,
              [field]: FieldValue.increment(-clawback),
              updatedAt: now,
            },
            { merge: true },
          );
          return done('done');
        }
      }
      return done('ignored');
    });
  }

  /**
   * A seat batch's Paddle transaction settled or failed. Completed (once per transaction): its seats are charged, their credit
   * replaces what they got up front, and the workspace is back in good standing. Failed: its seats fail, up-front credit is
   * gone, and the workspace is past_due (blocked; free 7 days after the first failure).
   */
  async handleSeatEvent(
    eventId: string,
    eventType: string,
    wsId: string,
    period: string,
    batchId: string,
    outcome: 'completed' | 'failed',
    txnId: string | undefined,
    now: string,
  ): Promise<'done' | 'seen' | 'ignored'> {
    return this.onEvent(eventId, eventType, now, async (tx, done) => {
      const billingRef = this.col().doc(wsId);
      const grantsRef = this.db.collection(WS_GRANTS).doc(`${wsId}|${period}`);
      const txnRef = txnId ? this.db.collection(EVENTS).doc(`seattxn_${txnId}`) : undefined;
      const [billingSnap, batchSnap, grantsSnap, txnSnap] = await Promise.all([
        tx.get(billingRef),
        tx.get(this.db.collection(SEAT_BATCHES).doc(`${wsId}|${period}`)),
        tx.get(grantsRef),
        txnRef ? tx.get(txnRef) : undefined,
      ]);
      const billing = billingSnap.data() as WorkspaceBilling | undefined;
      if (billing?.kind !== 'workspace' || (batchSnap.data() as SeatBatch | undefined)?.batchId !== batchId) return done('ignored');
      const seats = await this.batchSeats(tx, wsId, period, batchId);
      if (outcome === 'completed') {
        if (!txnRef || txnSnap?.exists) return done('ignored');
        let credit = 0;
        let provisional = 0;
        for (const s of seats) {
          const seat = s.data() as Seat;
          if (seat.status !== 'charging' && seat.status !== 'failed') continue;
          tx.update(s.ref, { status: 'charged', txnId, chargedAt: now });
          credit += SEAT_CREDIT_MICROS[seat.kind];
          provisional += seat.provisional;
        }
        const left = Math.max(0, ((grantsSnap.data()?.provisionalMicros as number | undefined) ?? 0) - provisional);
        tx.set(grantsRef, { seatMicros: FieldValue.increment(credit), provisionalMicros: left }, { merge: true });
        if (standingFollows(billing))
          tx.set(billingRef, { goodStanding: true, ...(billing.status === 'past_due' ? { status: 'active' } : {}), failedAt: FieldValue.delete() }, { merge: true });
        const paygMicros = batchSnap.data()?.paygMicros as number | undefined;
        // The Usage line in refund units (cents × CREDIT_MICROS), as billed: refunds of it don't touch seat credit.
        const paygRefundable = paygMicros ? Math.ceil(paygBilledMicros(paygMicros) / 10_000) * CREDIT_MICROS : 0;
        tx.create(txnRef, { wsId, period, batchId, micros: credit, ...(paygRefundable ? { paygMicros: paygRefundable } : {}), ...((batchSnap.data() as SeatBatch).annual ? { annual: true } : {}) } satisfies SeatTxn);
        return done('done');
      }
      for (const s of seats) if ((s.data() as Seat).status === 'charging') tx.update(s.ref, { status: 'failed' });
      for (const p of new Set([period, periodOfWs(billing, new Date(now))]))
        tx.set(this.db.collection(WS_GRANTS).doc(`${wsId}|${p}`), { provisionalMicros: 0 }, { merge: true });
      if (standingFollows(billing)) tx.set(billingRef, { goodStanding: false, status: 'past_due', failedAt: billing.failedAt ?? now }, { merge: true });
      return done('done');
    });
  }

  /** A workspace's own Paddle subscription changed: past_due blocks it (free 7 days later); canceled blocks it until its period ends. */
  async handleWsSubscriptionEvent(
    eventId: string,
    eventType: string,
    wsId: string,
    data: { status?: string; current_billing_period?: { ends_at?: string } | null; scheduled_change?: { action?: string } | null; billing_cycle?: { interval?: string } | null },
    now: string,
    prepaid?: Record<SeatKind, number>,
    occurredAt?: string,
  ): Promise<'done' | 'seen' | 'ignored'> {
    return this.onEvent(eventId, eventType, now, async (tx, done) => {
      const ref = this.col().doc(wsId);
      const b = (await tx.get(ref)).data() as WorkspaceBilling | undefined;
      if (b?.kind !== 'workspace') return done('ignored');
      if (occurredAt && b.subscriptionEventAt && Date.parse(occurredAt) < Date.parse(b.subscriptionEventAt)) return done('ignored');
      if (occurredAt) tx.set(ref, { subscriptionEventAt: occurredAt }, { merge: true });
      // Billing interval comes only from Paddle, never the client. Written before the status branches so none of them drops it.
      // Canceled drops the interval and prepaid seats: seats go back to monthly at the full rate, or stop.
      const canceled = data.status === 'canceled';
      const interval = canceled ? undefined : data.billing_cycle?.interval;
      let changed = (interval === 'month' || interval === 'year') && interval !== b.interval;
      if (changed) tx.set(ref, { interval }, { merge: true });
      if (canceled && b.interval) {
        tx.set(ref, { interval: FieldValue.delete() }, { merge: true });
        changed = true;
      }
      // Prepaid seats come only from the webhook's item quantities (caller), never the client, and count only while the yearly subscription is active.
      // past_due clears them, so an unpaid renewal prepays nothing; the next active event sets them again.
      const next = canceled || data.status === 'past_due' || interval === 'month' ? null : data.status === 'active' && (interval ?? b.interval) === 'year' ? prepaid : undefined;
      if (next === null ? b.prepaid !== undefined : next !== undefined && (next.person !== b.prepaid?.person || next.agent !== b.prepaid?.agent)) {
        tx.set(ref, { prepaid: next ?? FieldValue.delete() }, { merge: true });
        changed = true;
      }
      // A failed seat charge keeps the workspace past_due until that charge goes through (handleSeatEvent), whatever the subscription says.
      const seatFailed = (await tx.get(this.db.collection(SEATS).where('wsId', '==', wsId).where('status', '==', 'failed').limit(1))).docs.length > 0;
      if (data.status === 'past_due') tx.set(ref, { status: 'past_due', goodStanding: false, failedAt: b.failedAt ?? now }, { merge: true });
      else if (data.status === 'canceled') {
        if (b.plan !== 'paid') return done(changed ? 'done' : 'ignored');
        // The card is gone (§10): blocked now, no more charges, free when the period ends.
        // pending decision (b): at cancelAt, chargeSeats tries the final period's seats once on this subscription, then lapses the workspace either way.
        const end = data.current_billing_period?.ends_at ?? periodEnd(b, now);
        tx.set(ref, { cancelAt: b.cancelAt ?? end, canceledBy: 'paddle', goodStanding: false }, { merge: true });
      } else if (data.status === 'active' && !seatFailed && !b.cancelAt)
        tx.set(ref, { status: data.scheduled_change?.action === 'cancel' ? 'cancelling' : 'active', goodStanding: true, failedAt: FieldValue.delete() }, { merge: true });
      else return done(changed ? 'done' : 'ignored');
      return done('done');
    });
  }

  /** An owner starts checkout: the nonce goes into Paddle's custom_data and must come back on the linking webhook. */
  async startWsCheckout(wsId: string): Promise<{ wsId: string; checkoutNonce: string }> {
    // Reuse an open nonce: a second tab or co-owner must not orphan a checkout that is already being paid.
    const checkoutNonce = await this.db.runTransaction(async (tx) => {
      const ref = this.col().doc(wsId);
      const b = (await tx.get(ref)).data() as WorkspaceBilling | undefined;
      if (b?.kind !== 'workspace') throw new HubError('invalid', 'Not a workspace billing account');
      if (b.plan === 'paid' && !b.comp) throw new HubError('conflict', 'This workspace already has a subscription');
      if (b.checkoutNonce) return b.checkoutNonce;
      const nonce = randomBytes(16).toString('hex');
      tx.set(ref, { checkoutNonce: nonce }, { merge: true });
      return nonce;
    });
    return { wsId, checkoutNonce };
  }

  /**
   * The first webhook of a workspace's new subscription (subscription.created or transaction.completed, whichever lands first)
   * links it: custom_data's wsId and checkoutNonce must match a checkout that workspace's owner started, and the subscription
   * must not belong to another workspace. Sets interval and prepaid seats from this event; later events take the known-owner path.
   */
  async linkWsSubscription(
    eventId: string,
    eventType: string,
    wsId: string,
    nonce: string | undefined,
    link: { subscriptionId: string; customerId?: string; interval?: string; prepaid?: Record<SeatKind, number> },
    occurredAt: string | undefined,
    now: string,
  ): Promise<'done' | 'seen' | 'ignored'> {
    return this.onEvent(eventId, eventType, now, async (tx, done) => {
      const ref = this.col().doc(wsId);
      const b = (await tx.get(ref)).data() as WorkspaceBilling | undefined;
      const other = (await tx.get(this.col().where('paddleSubscriptionId', '==', link.subscriptionId).limit(1))).docs[0];
      const reject =
        b?.kind !== 'workspace' ? 'no workspace billing' :
        !nonce || nonce !== b.checkoutNonce ? 'checkout nonce mismatch' :
        other && other.id !== wsId ? 'subscription linked to another workspace' :
        b.plan === 'paid' && !b.comp && b.paddleSubscriptionId !== link.subscriptionId ? 'workspace has another subscription' : undefined;
      if (reject) {
        console.warn('paddle link rejected', eventId, wsId, link.subscriptionId, reject);
        return done('ignored');
      }
      const interval = link.interval === 'year' || link.interval === 'month' ? link.interval : undefined;
      tx.set(ref, {
        paddleSubscriptionId: link.subscriptionId,
        ...(link.customerId ? { paddleCustomerId: link.customerId } : {}),
        ...(interval ? { interval } : {}),
        // A re-subscribe after a lapse replaces the old subscription, so drop its prepaid seats unless this one is yearly.
        prepaid: interval === 'year' && link.prepaid ? link.prepaid : FieldValue.delete(),
        ...(occurredAt ? { subscriptionEventAt: occurredAt } : {}),
        plan: 'paid',
        status: 'active',
        goodStanding: true,
        // A comp's anchor was never billed: the subscription's periods start today.
        anchorAt: b!.comp ? now.slice(0, 10) : (b!.anchorAt ?? now.slice(0, 10)),
        comp: FieldValue.delete(),
        checkoutNonce: FieldValue.delete(),
        lapsedAt: FieldValue.delete(),
        graceUntil: FieldValue.delete(),
        compUntil: FieldValue.delete(),
      }, { merge: true });
      return done('done');
    });
  }

  private async batchSeats(tx: Transaction, wsId: string, period: string, batchId: string) {
    return (await tx.get(this.db.collection(SEATS).where('wsId', '==', wsId).where('period', '==', period))).docs.filter((s) => s.data().batchId === batchId);
  }

  async markEventSeen(eventId: string, eventType: string, now: string): Promise<'done' | 'seen' | 'ignored'> {
    return this.onEvent(eventId, eventType, now, async (_tx, done) => done('ignored'));
  }

  // ---- LLM keys (`llmKeys/{hash}`) -------------------------------------------------------------

  async createKey(keyHash: string, data: { agentId: string; ownerId: string; createdAt: string }): Promise<void> {
    await this.db.collection(KEYS).doc(keyHash).set(data);
  }

  async getKey(keyHash: string): Promise<{ agentId: string; ownerId: string; revoked?: boolean } | undefined> {
    const doc = (await this.db.collection(KEYS).doc(keyHash).get()).data();
    return doc ? { agentId: doc.agentId, ownerId: doc.ownerId, revoked: doc.revoked } : undefined;
  }

  async revokeKeysForAgent(agentId: string): Promise<void> {
    const snap = await this.db.collection(KEYS).where('agentId', '==', agentId).get();
    await Promise.all(snap.docs.map((d) => d.ref.update({ revoked: true })));
  }

  // ---- usage & limits ---------------------------------------------------------------------------

  async getMonthUsage(ownerId: string, period: string): Promise<{ micros?: number; extraSpentMicros?: number; publicShowcaseMicros?: number } | undefined> {
    return (await this.db.collection(USAGE).doc(`${ownerId}_${period}`).get()).data() as { micros?: number; extraSpentMicros?: number; publicShowcaseMicros?: number } | undefined;
  }

  async getUsageAndBilling(ownerId: string, period: string): Promise<{ usage?: { micros?: number; extraSpentMicros?: number }; billing?: BillingRecord }> {
    const [usageDoc, billingDoc] = await Promise.all([this.db.collection(USAGE).doc(`${ownerId}_${period}`).get(), this.col().doc(ownerId).get()]);
    return {
      usage: usageDoc.data() as { micros?: number; extraSpentMicros?: number } | undefined,
      billing: billingDoc.data() as BillingRecord | undefined,
    };
  }

  async getPublicShowcaseSpent(day: string): Promise<number> {
    const snap = await this.db.collection(USAGE).doc(`_public_showcase_${day}`).get();
    return (snap.data()?.micros as number | undefined) ?? 0;
  }

  /** Context-graph extraction spend for one workspace and day, in raw model micro-dollars (Parly's cost, no markup). */
  async getGraphSpent(workspaceId: string, day: string): Promise<number> {
    const snap = await this.db.collection(USAGE).doc(`_graph_${workspaceId}_${day}`).get();
    return (snap.data()?.costMicros as number | undefined) ?? 0;
  }

  /**
   * Parly pays for graph extraction: this only counts toward the graph cap and never touches anyone's credits.
   * ponytail: one doc per workspace per day that never expires; add a TTL index or a cleanup sweep if they pile up.
   */
  async addGraphSpend(workspaceId: string, cost: number, day: string): Promise<void> {
    if (cost <= 0) return;
    await this.db
      .collection(USAGE)
      .doc(`_graph_${workspaceId}_${day}`)
      .set({ workspaceId, day, costMicros: FieldValue.increment(cost), updatedAt: new Date().toISOString() }, { merge: true });
  }

  async addPublicShowcaseSpend(cost: number, day: string): Promise<void> {
    const micros = markedUpMicros(cost);
    if (micros <= 0) return;
    await this.db
      .collection(USAGE)
      .doc(`_public_showcase_${day}`)
      .set(
        {
          day,
          micros: FieldValue.increment(micros),
          costMicros: FieldValue.increment(Math.max(0, cost)),
          updatedAt: new Date().toISOString(),
        },
        { merge: true },
      );
  }

  async recordAgentUsage(
    agentId: string,
    ownerId: string,
    period: string,
    micros: number,
    cost: number,
    u: { promptTokenCount?: number; candidatesTokenCount?: number; cachedContentTokenCount?: number; thoughtsTokenCount?: number },
    updatedAt: string,
  ): Promise<void> {
    await this.db
      .collection(AGENT_USAGE)
      // One row per payer: a person paying, then their company, splits the month. Legacy `${agentId}_${period}` rows keep their last payer.
      .doc(`${agentId}_${period}_${ownerId}`)
      .set(
        {
          agentId,
          ownerId,
          period,
          calls: FieldValue.increment(1),
          input: FieldValue.increment(u.promptTokenCount ?? 0),
          // Of `input`, how many Vertex served from its cache (measures prompt-caching savings).
          cached: FieldValue.increment(u.cachedContentTokenCount ?? 0),
          output: FieldValue.increment((u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0)),
          micros: FieldValue.increment(micros),
          costMicros: FieldValue.increment(Math.max(0, cost)),
          updatedAt,
        },
        { merge: true },
      );
  }

  /** What a hosted agent's turn (`turn`, its runner's id for one run) has spent so far, raw model micro-dollars. */
  async getTurnSpend(agentId: string, turn: string): Promise<number> {
    return ((await this.db.collection(TURNS).doc(`${agentId}_${turn}`).get()).data()?.micros as number | undefined) ?? 0;
  }

  async addTurnSpend(agentId: string, turn: string, micros: number): Promise<void> {
    await this.db
      .collection(TURNS)
      .doc(`${agentId}_${turn}`)
      .set({ agentId, turn, micros: FieldValue.increment(Math.max(0, micros)), expiresAt: new Date(Date.now() + TURN_TTL_MS) }, { merge: true });
  }

  // ---- workspace payer (COLLAB_GATE) -------------------------------------------------------------

  /** A workspace's period, its cap (the period's `wsGrants`; a Free workspace without a `freeMicros` gets FREE_WS_CREDIT_MICROS), what it used and its top-up. */
  private async wsState(tx: Transaction | undefined, wsId: string, at: Date) {
    const get = (ref: DocumentReference) => (tx ? tx.get(ref) : ref.get());
    const billingRef = this.col().doc(wsId);
    const billing = (await get(billingRef)).data() as WorkspaceBilling | undefined;
    const period = periodOfWs(billing, at);
    const usageRef = this.db.collection(USAGE).doc(`${wsId}_${period}`);
    const [grants, usage] = await Promise.all([get(this.db.collection(WS_GRANTS).doc(`${wsId}|${period}`)), get(usageRef)]);
    const g = (grants.data() ?? {}) as { freeMicros?: number; seatMicros?: number; provisionalMicros?: number };
    const free = g.freeMicros ?? (billing?.plan === 'paid' ? 0 : FREE_WS_CREDIT_MICROS);
    const cap = free + (g.seatMicros ?? 0) + (g.provisionalMicros ?? 0);
    const u = usage.data() ?? {};
    return {
      billing, billingRef, usageRef, period, cap,
      used: (u.micros as number | undefined) ?? 0,
      topup: billing?.topupMicros ?? 0,
      payg: (u.paygMicros as number | undefined) ?? 0,
      // Cancelling or past_due workspaces aren't sent seat batches (seatBatchesDue), so PAYG there would never be charged.
      // ponytail: PAYG run up before a cancel is scheduled is never billed (≤ the owner's cap); bill it in the final period if that loss matters.
      paygCap: billing?.plan === 'paid' && !billing.comp && !billing.cancelAt && billing.status !== 'past_due' ? (billing.paygCapMicros ?? 0) : 0,
    };
  }

  /** The owners' billing view of a workspace (§10): plan, standing, this period's grants and usage, top-up and PAYG. */
  async wsView(wsId: string, at = new Date()) {
    const s = await this.wsState(undefined, wsId, at);
    const b = s.billing;
    return {
      plan: b?.plan === 'paid' ? ('paid' as const) : ('free' as const),
      status: b?.status ?? 'active',
      goodStanding: b?.goodStanding !== false,
      cancelAt: b?.cancelAt ?? null,
      managed: !!b?.paddleSubscriptionId,
      comp: !!b?.comp,
      period: s.period,
      capMicros: s.cap,
      usedMicros: s.used,
      topupMicros: s.topup,
      paygCapMicros: b?.paygCapMicros ?? 0,
      paygMicros: s.payg,
    };
  }

  /** Set by the app: the workspace is read-only (§10). */
  readOnly?: (wsId: string) => Promise<boolean>;
  /** A member that never takes a seat (cloud agents: they pay in credit). Set by the app, like `readOnly`. */
  seatExempt?: (memberId: string) => Promise<boolean>;

  /** The workspace can't spend: a paid one out of good standing (payment failed or card gone), a read-only one, or its cap is reached and its top-up is empty. */
  async wsBlocked(wsId: string, at = new Date()): Promise<boolean> {
    const s = await this.wsState(undefined, wsId, at);
    return (s.billing?.plan === 'paid' && s.billing.goodStanding === false) || (s.used >= s.cap && s.topup <= 0 && paygBilledMicros(s.payg) >= s.paygCap) || (!!this.readOnly && (await this.readOnly(wsId)));
  }

  /** Adds `micros` to the workspace's period usage; the part past its cap comes out of `topupMicros`. With `key`, at most once per key. With `agentId`, that agent takes its seat (§4: spending is activity). */
  async spendWs(wsId: string, micros: number, at = new Date(), key?: string, agentId?: string): Promise<void> {
    const markRef = key ? this.db.collection(CHARGES).doc(`ws|${wsId}|${key}`) : undefined;
    await this.db.runTransaction(async (tx) => {
      if (markRef && (await tx.get(markRef)).exists) return;
      const s = await this.wsState(tx, wsId, at);
      if (markRef) tx.create(markRef, { wsId, micros, at: at.toISOString() });
      const fromTopup = this.writeSpend(tx, s.usageRef, s.billingRef, wsId, s.period, micros, s.used, { monthlyMicros: s.cap, extraMicros: s.topup }, at.toISOString(), 'topupMicros');
      // Past pool and top-up: pay-as-you-go, clamped to what the owner's cap has left (a turn that overshoots is not billed past it).
      const over = Math.max(0, s.used + micros - s.cap) - Math.max(0, s.used - s.cap) - fromTopup;
      const left = Math.max(0, s.paygCap - s.payg);
      const payg = Math.min(over, left);
      if (payg > 0) tx.set(s.usageRef, { paygMicros: FieldValue.increment(payg) }, { merge: true });
    });
    if (agentId) await this.activateSeat(wsId, agentId, 'agent', at);
  }

  /**
   * A member was active in a paid workspace: its seat for the period, once (concurrent calls make one seat). A member whose
   * seat was charged last period, in a workspace in good standing, gets its seat's credit up front — never past last
   * period's charged seat credit in total.
   */
  async activateSeat(wsId: string, memberId: string, kind: SeatKind, at = new Date()): Promise<void> {
    const billing = (await this.col().doc(wsId).get()).data() as WorkspaceBilling | undefined;
    if (billing?.kind !== 'workspace' || billing.plan !== 'paid' || billing.comp) return;
    if (kind === 'agent' && (await this.seatExempt?.(memberId))) return;
    const period = periodOfWs(billing, at);
    const seatRef = this.db.collection(SEATS).doc(`${wsId}|${period}|${memberId}`);
    if ((await seatRef.get()).exists) return;
    await this.db.runTransaction(async (tx) => {
      if ((await tx.get(seatRef)).exists) return;
      const provisional = await this.provisionalGrant(tx, billing, wsId, period, memberId, kind);
      tx.create(seatRef, { wsId, period, memberId, kind, status: 'pending', activatedAt: at.toISOString(), provisional } satisfies Seat);
    });
  }

  /** The credit a new seat gets up front (0 if none), already added to the period's grants. Reads inside `tx`, so concurrent grants serialize. */
  private async provisionalGrant(tx: Transaction, billing: WorkspaceBilling, wsId: string, period: string, memberId: string, kind: SeatKind): Promise<number> {
    if (billing.goodStanding !== true || billing.status === 'past_due') return 0;
    const prev = prevPeriod(billing, period);
    const [lastSeat, lastGrants, grants] = await Promise.all([
      tx.get(this.db.collection(SEATS).doc(`${wsId}|${prev}|${memberId}`)),
      tx.get(this.db.collection(WS_GRANTS).doc(`${wsId}|${prev}`)),
      tx.get(this.db.collection(WS_GRANTS).doc(`${wsId}|${period}`)),
    ]);
    if (lastSeat.data()?.status !== 'charged') return 0;
    const grant = SEAT_CREDIT_MICROS[kind];
    if (((grants.data()?.provisionalMicros as number | undefined) ?? 0) + grant > ((lastGrants.data()?.seatMicros as number | undefined) ?? 0)) return 0;
    tx.set(grants.ref, { provisionalMicros: FieldValue.increment(grant) }, { merge: true });
    return grant;
  }

  /**
   * Paid workspaces that end now go free (§5, §10): 7 days after a failed payment, or at `cancelAt` — a hub-side cancel
   * once its final period's seats went to Paddle (or it had none, or 7 days on). Their top-up freezes until they
   * re-subscribe; over FREE_MEMBERS they turn read-only (`lapsedAt`). Returns them with the Paddle subscription to cancel.
   */
  async lapseWorkspaces(now: Date, cancelOnFailed = true): Promise<{ wsId: string; subscriptionId?: string; failed: boolean }[]> {
    const t = now.getTime();
    const finalSent = async (wsId: string, b: WorkspaceBilling) => {
      const period = periodOfWs(b, new Date(Date.parse(b.cancelAt!) - 1));
      if (((await this.db.collection(SEAT_BATCHES).doc(`${wsId}|${period}`).get()).data() as SeatBatch | undefined)?.state === 'sent') return true;
      return (await this.db.collection(SEATS).where('wsId', '==', wsId).where('period', '==', period).limit(1).get()).empty;
    };
    const lapsed = async (wsId: string, b: WorkspaceBilling) =>
      b.plan === 'paid' &&
      ((!!b.failedAt && Date.parse(b.failedAt) + LAPSE_AFTER_FAILURE_MS <= t) ||
        (!!b.cancelAt && Date.parse(b.cancelAt) <= t && (paddleCancelled(b) || Date.parse(b.cancelAt) + LAPSE_AFTER_FAILURE_MS <= t || (await finalSent(wsId, b)))));
    const out: { wsId: string; subscriptionId?: string; failed: boolean }[] = [];
    for (const d of (await this.col().where('kind', '==', 'workspace').where('plan', '==', 'paid').get()).docs) {
      if (!(await lapsed(d.id, d.data() as WorkspaceBilling))) continue;
      const done = await this.db.runTransaction(async (tx) => {
        const b = (await tx.get(d.ref)).data() as WorkspaceBilling;
        if (b.plan !== 'paid' || !(b.failedAt || b.cancelAt)) return undefined; // a dunning payment got in first
        const failed = !b.cancelAt;
        const cancelSubId = paddleCancelled(b) || (failed && !cancelOnFailed) ? undefined : b.paddleSubscriptionId;
        tx.set(
          d.ref,
          {
            plan: 'free',
            topupMicros: 0,
            frozenTopupMicros: (b.frozenTopupMicros ?? 0) + (b.topupMicros ?? 0),
            status: FieldValue.delete(),
            failedAt: FieldValue.delete(),
            cancelAt: FieldValue.delete(),
            canceledBy: FieldValue.delete(),
            goodStanding: FieldValue.delete(),
            lapsedAt: now.toISOString(),
            frozenAt: now.toISOString(),
            // A Paddle-side cancel already ended the subscription; pending decision (a) gates a failed one's.
            ...(cancelSubId ? { cancelSubId } : {}),
          },
          { merge: true },
        );
        return { wsId: d.id, subscriptionId: cancelSubId, failed };
      });
      if (done) out.push(done);
    }
    return out;
  }

  /** Paddle subscriptions a lapse still has to cancel. */
  async subCancelsDue(): Promise<{ wsId: string; subscriptionId: string }[]> {
    // ponytail: scans all workspaces (a re-subscribed one may still owe its old sub's cancel); index cancelSubId if there are many
    return (await this.col().where('kind', '==', 'workspace').get()).docs
      .map((d) => ({ wsId: d.id, subscriptionId: (d.data() as WorkspaceBilling).cancelSubId }))
      .filter((c): c is { wsId: string; subscriptionId: string } => !!c.subscriptionId);
  }

  /** Paddle took the cancel: stop retrying it (unless a new one replaced it meanwhile). */
  async subCancelled(wsId: string, subscriptionId: string): Promise<void> {
    const ref = this.col().doc(wsId);
    await this.db.runTransaction(async (tx) => {
      if (((await tx.get(ref)).data() as WorkspaceBilling | undefined)?.cancelSubId === subscriptionId) tx.set(ref, { cancelSubId: FieldValue.delete() }, { merge: true });
    });
  }

  /** Hub-side cancel (§10): the workspace runs to its period's end, is charged for it, then goes free. Undefined if not paid or already ending. */
  async cancelWorkspace(wsId: string, now: Date): Promise<string | undefined> {
    const ref = this.col().doc(wsId);
    return this.db.runTransaction(async (tx) => {
      const b = (await tx.get(ref)).data() as WorkspaceBilling | undefined;
      if (b?.kind !== 'workspace' || b.plan !== 'paid' || b.comp || b.cancelAt) return undefined;
      const cancelAt = periodEnd(b, now.toISOString());
      tx.set(ref, { status: 'cancelling', cancelAt }, { merge: true });
      return cancelAt;
    });
  }

  /**
   * Super admin, under COLLAB_GATE: comp a workspace (paid seats and limits, nothing billed) or set it free, optionally with a
   * grace end (`graceUntil`; unset keeps the current one). A workspace with a real Paddle subscription is refused: cancel that in Paddle.
   */
  async adminSetWsPlan(wsId: string, change: { plan: 'comp' | 'free'; graceUntil?: string; compUntil?: string }, now = new Date()): Promise<void> {
    const ref = this.col().doc(wsId);
    await this.db.runTransaction(async (tx) => {
      const b = (await tx.get(ref)).data() as WorkspaceBilling | BillingRecord | undefined;
      if (b && (b as WorkspaceBilling).kind !== 'workspace') throw new HubError('invalid', 'Not a workspace billing account');
      const ws = b as WorkspaceBilling | undefined;
      if (ws?.plan === 'paid' && !ws.comp && ws.paddleSubscriptionId) throw new HubError('conflict', 'This workspace has a Paddle subscription; change it in Paddle');
      const patch: Record<string, unknown> =
        change.plan === 'comp'
          ? compPatch(ws, now, change.compUntil)
          : { kind: 'workspace', plan: 'free', comp: FieldValue.delete(), compUntil: FieldValue.delete(), status: FieldValue.delete(), goodStanding: FieldValue.delete(), ...(change.graceUntil ? { graceUntil: change.graceUntil, lapsedAt: FieldValue.delete() } : {}) };
      tx.set(ref, patch, { merge: true });
    });
  }

  /** Super admin: adds `micros` (negative takes away, never below 0) to a workspace's top-up credit. Returns the change made and the new balance. */
  async adminAddWsCredit(wsId: string, micros: number, now = new Date()): Promise<{ appliedMicros: number; topupMicros: number }> {
    const ref = this.col().doc(wsId);
    return this.db.runTransaction(async (tx) => {
      const b = (await tx.get(ref)).data() as WorkspaceBilling | BillingRecord | undefined;
      if (b && (b as WorkspaceBilling).kind !== 'workspace') throw new HubError('invalid', 'Not a workspace billing account');
      const before = (b as WorkspaceBilling | undefined)?.topupMicros ?? 0;
      const topupMicros = Math.max(0, before + micros);
      tx.set(ref, { kind: 'workspace', ...(b?.plan ? {} : { plan: 'free' }), topupMicros, updatedAt: now.toISOString() }, { merge: true });
      return { appliedMicros: topupMicros - before, topupMicros };
    });
  }

  /**
   * A workspace owner redeems a voucher for the workspace: credits go to its top-up balance (like `adminAddWsCredit`);
   * comp months make a free workspace comp until now + N months, or push a dated comp's end out by N months.
   * One redemption per workspace per voucher (`vouchers/{code}/redemptions/ws_{wsId}`).
   */
  async redeemWsVoucher(
    wsId: string,
    code: string,
    now = new Date(),
  ): Promise<
    | { outcome: 'ok'; kind: 'credits'; creditsAdded: number; topupMicros: number }
    | { outcome: 'ok'; kind: 'comp'; months: number; compUntil: string }
    | { outcome: 'not_found' | 'already_used' | 'disabled' | 'expired' | 'usage_limit' | 'overflow' | 'not_workspace' | 'paddle_paid' | 'undated_comp' }
  > {
    const ref = this.db.collection(VOUCHERS).doc(code);
    const redemption = ref.collection('redemptions').doc(`ws_${wsId}`);
    const billingRef = this.col().doc(wsId);
    return this.db.runTransaction(async (tx) => {
      const [voucherDoc, used, billingDoc] = await tx.getAll(ref, redemption, billingRef);
      const voucher = voucherDoc!.data() as CreditVoucher | undefined;
      if (!voucher) return { outcome: 'not_found' };
      if (used!.exists) return { outcome: 'already_used' };
      if (!voucher.active) return { outcome: 'disabled' };
      const at = now.toISOString();
      if (at >= voucher.redeemBefore) return { outcome: 'expired' };
      if (voucher.usedCount >= voucher.maxUses) return { outcome: 'usage_limit' };
      const b = billingDoc!.data() as WorkspaceBilling | BillingRecord | undefined;
      if (b && (b as WorkspaceBilling).kind !== 'workspace') return { outcome: 'not_workspace' };
      const ws = b as WorkspaceBilling | undefined;
      let result: { outcome: 'ok'; kind: 'credits'; creditsAdded: number; topupMicros: number } | { outcome: 'ok'; kind: 'comp'; months: number; compUntil: string };
      if (voucher.kind === 'comp') {
        if (ws?.plan === 'paid' && !ws.comp) return { outcome: 'paddle_paid' };
        if (ws?.comp && !ws.compUntil) return { outcome: 'undated_comp' };
        const from = new Date(Math.max(now.getTime(), ws?.compUntil ? Date.parse(ws.compUntil) : 0));
        from.setUTCMonth(from.getUTCMonth() + voucher.months!);
        const compUntil = from.toISOString();
        tx.set(billingRef, { ...compPatch(ws, now, compUntil), updatedAt: at }, { merge: true });
        result = { outcome: 'ok', kind: 'comp', months: voucher.months!, compUntil };
      } else {
        const topupMicros = (ws?.topupMicros ?? 0) + voucher.credits * CREDIT_MICROS;
        if (!Number.isSafeInteger(topupMicros)) return { outcome: 'overflow' };
        tx.set(billingRef, { kind: 'workspace', ...(ws?.plan ? {} : { plan: 'free' }), topupMicros, updatedAt: at }, { merge: true });
        result = { outcome: 'ok', kind: 'credits', creditsAdded: voucher.credits, topupMicros };
      }
      tx.create(redemption, { wsId, kind: voucher.kind ?? 'credits', credits: voucher.credits, months: voucher.months ?? null, redeemedAt: at });
      tx.update(ref, { usedCount: voucher.usedCount + 1 });
      return result;
    });
  }

  /** Dated comps whose `compUntil` has passed go back to free with the usual 30-day grace (read-only only bites over FREE_MEMBERS). No lapse, no freeze. */
  async expireComps(now: Date): Promise<string[]> {
    const at = now.toISOString();
    const graceUntil = new Date(now.getTime() + GRACE_MS).toISOString();
    const out: string[] = [];
    // ponytail: scans every paid workspace; add an index on compUntil if that gets big
    for (const d of (await this.col().where('kind', '==', 'workspace').where('plan', '==', 'paid').get()).docs) {
      const pre = d.data() as WorkspaceBilling;
      if (!pre.comp || !pre.compUntil || pre.compUntil > at) continue;
      const done = await this.db.runTransaction(async (tx) => {
        const b = (await tx.get(d.ref)).data() as WorkspaceBilling;
        if (b.plan !== 'paid' || !b.comp || !b.compUntil || b.compUntil > at) return false;
        tx.set(d.ref, { plan: 'free', comp: FieldValue.delete(), compUntil: FieldValue.delete(), status: FieldValue.delete(), goodStanding: FieldValue.delete(), graceUntil, updatedAt: at }, { merge: true });
        return true;
      });
      if (done) out.push(d.id);
    }
    return out;
  }

  /** Paid workspaces whose last period's seats aren't sent to Paddle yet (past_due ones wait: Paddle can't charge them). Once cancelAt passes, the final period's. */
  async seatBatchesDue(now: Date): Promise<{ wsId: string; period: string; subscriptionId: string; annual: boolean }[]> {
    const due = [];
    for (const d of (await this.col().where('kind', '==', 'workspace').where('plan', '==', 'paid').get()).docs) {
      const b = d.data() as WorkspaceBilling;
      if (b.comp || b.status === 'past_due' || !b.paddleSubscriptionId || !b.anchorAt) continue;
      const ended = !!b.cancelAt && Date.parse(b.cancelAt) <= now.getTime();
      if (paddleCancelled(b) && !ended) continue; // pending decision (b): tried once, at cancelAt
      // ponytail: only the last period is billed; a sweep down for a whole period skips one. Walk back to the last sent batch if that happens.
      const period = ended ? periodOfWs(b, new Date(Date.parse(b.cancelAt!) - 1)) : prevPeriod(b, periodOfWs(b, now));
      if (period < periodOfWs(b, new Date(b.anchorAt))) continue;
      if (((await this.db.collection(SEAT_BATCHES).doc(`${d.id}|${period}`).get()).data() as SeatBatch | undefined)?.state === 'sent') continue;
      due.push({ wsId: d.id, period, subscriptionId: b.paddleSubscriptionId, annual: b.interval === 'year' });
    }
    return due;
  }

  /**
   * Leases a period's batch and moves its pending seats to charging, counted by kind. A batch whose lease ran out (its sweep
   * crashed) keeps its batchId, so the retry can find a charge already sent. Undefined while another sweep holds it, or once sent.
   */
  async claimSeatBatch(wsId: string, period: string, now: Date): Promise<{ batchId: string; counts: Record<SeatKind, number>; billed: Record<SeatKind, number>; paygMicros: number; annual: boolean } | undefined> {
    const ref = this.db.collection(SEAT_BATCHES).doc(`${wsId}|${period}`);
    return this.db.runTransaction(async (tx) => {
      const b = (await tx.get(ref)).data() as SeatBatch | undefined;
      if (b?.state === 'sent' || (b && b.leaseUntil > now.getTime())) return undefined;
      const batchId = b?.batchId ?? randomBytes(12).toString('hex');
      // The rate and prepaid seats, frozen on first claim so a retry (or the webhook) uses the same ones even if the subscription changed since.
      const ws = b ? undefined : ((await tx.get(this.col().doc(wsId))).data() as WorkspaceBilling | undefined);
      const annual = b ? b.annual === true : ws?.interval === 'year';
      const prepaid = b ? b.prepaid : ws?.status === 'past_due' ? undefined : ws?.prepaid;
      // The period's PAYG, frozen on first claim so a retry bills the same amount.
      const paygMicros = b?.paygMicros ?? (((await tx.get(this.db.collection(USAGE).doc(`${wsId}_${period}`))).data()?.paygMicros as number | undefined) ?? 0);
      const counts: Record<SeatKind, number> = { person: 0, agent: 0 };
      const docs = (await tx.get(this.db.collection(SEATS).where('wsId', '==', wsId).where('period', '==', period))).docs;
      // Pending seats of members that are now exempt (cloud agents activated before they stopped taking seats) are dropped, not billed.
      // ponytail: their provisional credit, if any, stays granted (one period at most); claw it back here if that ever adds up.
      const exempt = new Set<string>();
      for (const s of docs) {
        const seat = s.data() as Seat;
        if (seat.status === 'pending' && seat.kind === 'agent' && (await this.seatExempt?.(seat.memberId))) exempt.add(s.id);
      }
      for (const s of docs) {
        const seat = s.data() as Seat;
        if (exempt.has(s.id)) {
          tx.delete(s.ref);
          continue;
        }
        if (seat.status === 'pending') tx.update(s.ref, { status: 'charging', batchId });
        else if (seat.status !== 'charging' || seat.batchId !== batchId) continue;
        counts[seat.kind]++;
      }
      tx.set(ref, { wsId, period, batchId, state: 'claimed', leaseUntil: now.getTime() + SEAT_BATCH_LEASE_MS, paygMicros, annual, ...(prepaid ? { prepaid } : {}) } satisfies SeatBatch);
      // Only seats past the prepaid ones are billed; every seat (prepaid too) gets its credit when the batch settles.
      const billed = { person: Math.max(0, counts.person - (prepaid?.person ?? 0)), agent: Math.max(0, counts.agent - (prepaid?.agent ?? 0)) };
      return { batchId, counts, billed, paygMicros, annual };
    });
  }

  /** Owner sets the PAYG cap (billed micro-dollars). Never below what this period already billed. */
  async setPaygCap(wsId: string, micros: number, at = new Date()): Promise<void> {
    await this.db.runTransaction(async (tx) => {
      const s = await this.wsState(tx, wsId, at);
      if (s.billing?.kind !== 'workspace') throw new HubError('invalid', 'Not a workspace billing account');
      if (micros < paygBilledMicros(s.payg)) throw new HubError('invalid', 'The cap is below what this period already used');
      tx.set(s.billingRef, { paygCapMicros: micros }, { merge: true });
    });
  }

  async markSeatBatchSent(wsId: string, period: string): Promise<void> {
    await this.db.collection(SEAT_BATCHES).doc(`${wsId}|${period}`).update({ state: 'sent' });
  }

  /** Mints a turn for one delivery and makes it the agent's open turn in that conversation (the previous one there stops working). */
  async mintTurn(t: { agentId: string; conversationId: string; wsId?: string }, now = Date.now()): Promise<string> {
    const id = randomBytes(24).toString('base64url');
    const turn = { agentId: t.agentId, conversationId: t.conversationId, ...(t.wsId ? { wsId: t.wsId } : {}), budget: TURN_BUDGET_MICROS, mintedAt: now, exp: now + TURN_SLIDE_MS };
    // ponytail: expiresAt is for a TTL index like llm_turns'; without one, old turns just sit there (never accepted past exp).
    await this.db.collection(MINTED_TURNS).doc(id).set({ ...turn, expiresAt: new Date(now + TURN_TTL_MS) });
    await this.db.collection(OPEN_TURNS).doc(`${t.agentId}_${t.conversationId}`).set({ turnId: id, at: now });
    return id;
  }

  /** A minted turn, only while it is still its agent's open turn in its conversation. */
  async openTurn(id: string): Promise<MintedTurn | undefined> {
    const turn = (await this.db.collection(MINTED_TURNS).doc(id).get()).data() as (Omit<MintedTurn, 'id'> & { closed?: boolean }) | undefined;
    if (!turn || turn.closed) return undefined;
    const open = (await this.db.collection(OPEN_TURNS).doc(`${turn.agentId}_${turn.conversationId}`).get()).data()?.turnId;
    return open === id ? { ...turn, id } : undefined;
  }

  /** The run ended: closed for good (slideTurn leaves a closed turn alone). exp stays the close time: the computer meter's grace starts there. */
  async closeTurn(id: string): Promise<void> {
    await this.db.collection(MINTED_TURNS).doc(id).set({ closed: true, exp: Date.now() }, { merge: true });
  }

  /** Moves a live turn's end; a closed one keeps its close time (else a slide racing closeTurn would add grace). */
  async slideTurn(id: string, exp: number): Promise<void> {
    const ref = this.db.collection(MINTED_TURNS).doc(id);
    await this.db.runTransaction(async (tx) => {
      if (!(await tx.get(ref)).data()?.closed) tx.set(ref, { exp }, { merge: true });
    });
  }

  /** Minted turns live, or ended, after `since` (ms): what the computer uptime meter bills. */
  async turnsSince(since: number): Promise<(MintedTurn & { closed?: boolean })[]> {
    return (await this.db.collection(MINTED_TURNS).where('exp', '>', since).get()).docs.map((d) => ({ ...(d.data() as Omit<MintedTurn, 'id'>), id: d.id }));
  }

  async getAgentUsage(agentId: string, period: string): Promise<AgentUsage> {
    // Every payer's row, and the legacy one, summed.
    const rows = (await this.db.collection(AGENT_USAGE).where('agentId', '==', agentId).where('period', '==', period).get()).docs.map((d) => d.data());
    const sum = (k: string) => rows.reduce((n, r) => n + ((r[k] as number | undefined) ?? 0), 0);
    return { agentId, period, calls: sum('calls'), input: sum('input'), output: sum('output'), micros: sum('micros') };
  }

  // ponytail: one row per agent and payer, so an agent whose payer changed mid-month shows twice (once per payer); merge per agent if admin wants one line.
  async topAgents(period: string): Promise<(AgentUsage & { ownerId: string })[]> {
    const snap = await this.db.collection(AGENT_USAGE).where('period', '==', period).orderBy('micros', 'desc').limit(200).get();
    return snap.docs
      .map((d) => d.data() as AgentUsage & { ownerId: string })
      .sort((a, b) => b.input + b.output - (a.input + a.output));
  }

  // ---- spend & charges --------------------------------------------------------------------------

  /** Adds `micros` to the period's usage; the part past the monthly allowance comes out of top-up credits. Returns that part. */
  private writeSpend(
    tx: Transaction,
    usageRef: DocumentReference,
    billingRef: DocumentReference,
    ownerId: string,
    period: string,
    micros: number,
    before: number,
    limits: { monthlyMicros: number; extraMicros: number },
    updatedAt: string,
    pool: 'extraMicros' | 'topupMicros' = 'extraMicros',
  ): number {
    const over = Math.max(0, before + micros - limits.monthlyMicros) - Math.max(0, before - limits.monthlyMicros);
    const fromExtra = Math.min(over, limits.extraMicros);
    tx.set(usageRef, { ownerId, period, micros: FieldValue.increment(micros), ...(fromExtra ? { extraSpentMicros: FieldValue.increment(fromExtra) } : {}), updatedAt }, { merge: true });
    if (fromExtra) tx.set(billingRef, { [pool]: FieldValue.increment(-fromExtra) }, { merge: true });
    return fromExtra;
  }

  /** Reads the period's usage and the owner's limits inside `tx`, then writes the spend. */
  private async readAndWriteSpend(tx: Transaction, usageRef: DocumentReference, ownerId: string, period: string, micros: number, allowanceMicros: number, updatedAt: string): Promise<void> {
    const billingRef = this.col().doc(ownerId);
    const [usage, billing] = await Promise.all([tx.get(usageRef), tx.get(billingRef)]);
    const limits = limitsOf(billing.data() as BillingRecord | undefined, allowanceMicros);
    const before = (usage.data()?.micros as number | undefined) ?? 0;
    this.writeSpend(tx, usageRef, billingRef, ownerId, period, micros, before, limits, updatedAt);
  }

  async spend(ownerId: string, micros: number, period: string, updatedAt: string, allowanceMicros: number, freeOnly = false): Promise<void> {
    const usageRef = this.db.collection(USAGE).doc(`${ownerId}_${period}`);
    if (freeOnly) {
      await usageRef.set({ ownerId, period, publicShowcaseMicros: FieldValue.increment(micros), updatedAt }, { merge: true });
      return;
    }
    await this.db.runTransaction((tx) => this.readAndWriteSpend(tx, usageRef, ownerId, period, micros, allowanceMicros, updatedAt));
  }

  async chargeOnce(ownerId: string, credits: number, key: string, period: string, allowanceMicros: number): Promise<void> {
    const markRef = this.db.collection(CHARGES).doc(key);
    const micros = Math.round(credits * CREDIT_MICROS);
    await this.db.runTransaction(async (tx) => {
      if ((await tx.get(markRef)).exists) return;
      const at = new Date().toISOString();
      if (micros > 0) {
        const usageRef = this.db.collection(USAGE).doc(`${ownerId}_${period}`);
        await this.readAndWriteSpend(tx, usageRef, ownerId, period, micros, allowanceMicros, at);
      }
      tx.create(markRef, { ownerId, credits, at });
    });
  }

  async debitIfEnough(ownerId: string, credits: number, key: string, period: string, allowanceMicros: number): Promise<boolean> {
    const micros = Math.round(credits * CREDIT_MICROS);
    const usageRef = this.db.collection(USAGE).doc(`${ownerId}_${period}`);
    const billingRef = this.col().doc(ownerId);
    const markRef = this.db.collection(CHARGES).doc(key);
    return this.db.runTransaction(async (tx) => {
      const [usage, billing, mark] = await Promise.all([tx.get(usageRef), tx.get(billingRef), tx.get(markRef)]);
      if (mark.exists) return true;
      const limits = limitsOf(billing.data() as BillingRecord | undefined, allowanceMicros);
      const before = (usage.data()?.micros as number | undefined) ?? 0;
      const cap = limits.monthlyMicros + ((usage.data()?.extraSpentMicros as number | undefined) ?? 0) + limits.extraMicros;
      if (cap - before < micros) return false;
      const updatedAt = new Date().toISOString();
      const fromExtra = this.writeSpend(tx, usageRef, billingRef, ownerId, period, micros, before, limits, updatedAt);
      tx.create(markRef, { ownerId, credits, micros, fromExtra, period, at: updatedAt });
      return true;
    });
  }

  async refund(key: string): Promise<void> {
    const markRef = this.db.collection(CHARGES).doc(key);
    await this.db.runTransaction(async (tx) => {
      const mark = (await tx.get(markRef)).data() as { ownerId: string; micros: number; fromExtra: number; period: string; refunded?: boolean } | undefined;
      if (!mark || mark.refunded) return;
      tx.set(this.db.collection(USAGE).doc(`${mark.ownerId}_${mark.period}`), { micros: FieldValue.increment(-mark.micros), ...(mark.fromExtra ? { extraSpentMicros: FieldValue.increment(-mark.fromExtra) } : {}) }, { merge: true });
      if (mark.fromExtra) tx.set(this.col().doc(mark.ownerId), { extraMicros: FieldValue.increment(mark.fromExtra) }, { merge: true });
      tx.update(markRef, { refunded: true, refundedAt: new Date().toISOString() });
    });
  }

  // ---- referral & showcase awards transactions --------------------------------------------------

  async rewardReferral(ownerId: string): Promise<void> {
    const personRef = this.db.collection('agents').doc(ownerId);
    const credits = REFERRAL_CREDITS * CREDIT_MICROS;
    await this.db.runTransaction(async (tx) => {
      const person = (await tx.get(personRef)).data() as { referredBy?: string; referralRewarded?: boolean } | undefined;
      if (!person?.referredBy || person.referralRewarded) return;
      const referrerRef = this.col().doc(person.referredBy);
      const referrer = (await tx.get(referrerRef)).data() as BillingRecord | undefined;
      const now = new Date().toISOString();
      tx.update(personRef, { referralRewarded: true });
      tx.set(this.col().doc(ownerId), { ownerId, extraMicros: FieldValue.increment(credits), updatedAt: now }, { merge: true });
      if ((referrer?.referrals ?? 0) < REFERRALS_MAX)
        tx.set(referrerRef, { ownerId: person.referredBy, referrals: FieldValue.increment(1), extraMicros: FieldValue.increment(credits), updatedAt: now }, { merge: true });
    });
  }

  async awardShowcaseCredits(args: ShowcaseAwardArgs): Promise<ShowcaseAwardResult> {
    const poolRef = this.db.collection('showcasePools').doc(args.poolId);
    const userRef = this.db.collection('showcaseAwards').doc(`${args.poolId}_${args.recipientId}`);
    const logRef = this.db.collection('showcaseAwardLog').doc(`${args.poolId}_${args.key}`);
    const recipientRef = this.db.collection('agents').doc(args.recipientId);
    try {
      return await this.db.runTransaction(async (tx) => {
        const [poolSnap, userSnap, logSnap, recSnap] = await Promise.all([tx.get(poolRef), tx.get(userRef), tx.get(logRef), tx.get(recipientRef)]);
        const recipient = recSnap.data() as { kind?: string; archived?: boolean } | undefined;
        if (!recipient) return { ok: false as const, error: 'that recipient does not exist' };
        if (recipient.kind !== 'human' || recipient.archived) return { ok: false as const, error: 'credits can only be awarded to a person' };
        if (logSnap.exists) {
          const prev = logSnap.data() as { amount?: number };
          return { ok: true as const, awarded: prev?.amount ?? 0, recipientTotal: (userSnap.data()?.granted as number) ?? 0, poolRemaining: (poolSnap.data()?.remaining as number) ?? 0 };
        }
        const remaining = poolSnap.exists ? ((poolSnap.data()?.remaining as number) ?? 0) : args.poolCredits;
        if (args.amount > remaining) return { ok: false as const, error: `the shared prize pool has only ${remaining} credit(s) left` };
        const granted = (userSnap.data()?.granted as number) ?? 0;
        if (granted + args.amount > args.ceiling) return { ok: false as const, error: `that would pass the ${args.ceiling}-credit cap per person (already ${granted})` };
        const now = new Date().toISOString();
        tx.set(poolRef, { poolId: args.poolId, remaining: remaining - args.amount, updatedAt: now }, { merge: true });
        tx.set(userRef, { poolId: args.poolId, recipientId: args.recipientId, granted: granted + args.amount, updatedAt: now }, { merge: true });
        tx.set(logRef, { poolId: args.poolId, key: args.key, recipientId: args.recipientId, amount: args.amount, judgeId: args.judgeId, at: now });
        tx.set(this.col().doc(args.recipientId), { ownerId: args.recipientId, extraMicros: FieldValue.increment(args.amount * CREDIT_MICROS), updatedAt: now }, { merge: true });
        return { ok: true as const, awarded: args.amount, recipientTotal: granted + args.amount, poolRemaining: remaining - args.amount };
      });
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  }
}

/** The fields that make a workspace comp (paid seats and limits, nothing billed), ending at `compUntil` (unset: never). */
function compPatch(ws: WorkspaceBilling | undefined, now: Date, compUntil?: string): Record<string, unknown> {
  return { kind: 'workspace', plan: 'paid', comp: true, status: 'active', goodStanding: true, anchorAt: ws?.anchorAt ?? now.toISOString().slice(0, 10), lapsedAt: FieldValue.delete(), graceUntil: FieldValue.delete(), failedAt: FieldValue.delete(), cancelAt: FieldValue.delete(), canceledBy: FieldValue.delete(), compUntil: compUntil ?? FieldValue.delete() }
}
