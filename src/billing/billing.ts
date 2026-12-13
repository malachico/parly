import { CREDIT_MICROS, TEAM_MIN_SEATS, type BillingRecord, type Plan } from '../lib/plans.js';
export { CREDIT_MICROS, limitsOf, type Limits } from '../lib/plans.js';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Database } from '../db/types.js';
import { HubError } from '../lib/errors.js';
import { companyFields, isCompanyOwner } from './company.js';
import { ANNUAL_SEAT_PRICE_CENTS, BillingStore, paygBilledMicros, SEAT_PRICE_CENTS, type SeatKind } from './store.js';

/**
 * Plans and payments. Paddle is the merchant of record: people pay it (checkout in the web app, Paddle.js), and its
 * webhook tells the hub who is on which plan and who bought a top-up. The hub keeps one billing record per person;
 * the LLM meter reads it for their monthly allowance and top-up balance, and the workspace and participant caps read it for their plan limits.
 */

export interface CreditVoucher {
  code: string;
  /** Absent means 'credits'. A comp voucher has credits 0 and gives the workspace `months` free. */
  kind?: 'comp';
  credits: number;
  months?: number;
  note?: string;
  maxUses: number;
  usedCount: number;
  redeemBefore: string;
  active: boolean;
  createdBy: string;
  createdAt: string;
  disabledBy?: string;
  disabledAt?: string;
}

function voucherCode(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-z0-9_-]{2,40}$/i.test(value.trim())) throw new HubError('invalid', 'Use 2–40 letters, numbers, underscores or hyphens for the voucher code');
  return value.trim().toLowerCase();
}

/** Paddle settings (config.paddle): its API, the webhook's secret, the checkout's public token and the price ids. */
export interface PaddleOptions {
  apiKey: string;
  webhookSecret: string;
  clientToken?: string;
  environment: 'sandbox' | 'production';
  /** Price ids: Pro monthly (and yearly), Team per seat, and one-time top-ups by their dollar value. */
  prices: { pro?: string; proYearly?: string; team?: string; wsYearly?: { person: string; agent: string }; topups?: Record<string, string> };
  fetchImpl?: typeof fetch;
}

/** Checks Paddle's `Paddle-Signature: ts=…;h1=…` over the raw body, within five minutes of `now`. Supports multiple `h1` signatures (e.g. during secret rotation). */
export function verifyPaddleSignature(raw: Buffer, header: string | undefined, secret: string, now = Date.now()): boolean {
  if (!header) return false;
  const parts = header.split(';').map((p) => p.trim());
  let ts: number | undefined;
  const signatures: string[] = [];
  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k === 'ts') ts = Number(v);
    else if (k === 'h1' && /^[0-9a-f]{64}$/i.test(v)) signatures.push(v);
  }
  if (!ts || signatures.length === 0 || Math.abs(now / 1000 - ts) > 300) return false;
  const expected = createHmac('sha256', secret).update(`${ts}:`).update(raw).digest();
  return signatures.some((sig) => {
    const given = Buffer.from(sig, 'hex');
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

type PaddleEvent = { event_id: string; event_type: string; occurred_at?: string; data: Record<string, any> };

/** pending decision (a): YES. Flip to false to leave a past_due-lapsed workspace's Paddle subscription to dunning. */
const CANCEL_SUB_ON_FAILED_LAPSE = true;

export class Billing {
  private readonly fetchImpl: typeof fetch;
  readonly store: BillingStore;

  constructor(
    db: Database,
    readonly paddle?: PaddleOptions,
    /** COLLAB_GATE on: a top-up for a workspace is that workspace's own (spent past its monthly credits), not a company pool's. */
    private readonly collabGate = false,
  ) {
    this.store = new BillingStore(db);
    this.fetchImpl = paddle?.fetchImpl ?? fetch;
  }

  async get(ownerId: string): Promise<BillingRecord | undefined> {
    return this.store.getBilling(ownerId);
  }

  /** Set (`credits`, a non-negative number) or remove (`null`) a company pool's monthly budget. The caller checks it may. */
  async setBudget(workspaceId: string, credits: unknown): Promise<void> {
    if (credits !== null && (typeof credits !== 'number' || !Number.isFinite(credits) || credits < 0 || !Number.isSafeInteger(Math.round(credits * CREDIT_MICROS)))) {
      throw new HubError('invalid', 'Budget must be a number of credits, 0 or more, or null to remove it');
    }
    await this.store.setBudget(workspaceId, credits === null ? null : Math.round(credits * CREDIT_MICROS));
  }

  /** Set a workspace's pay-as-you-go cap, in dollars (0 = none). The caller checks it may. */
  async setPaygCap(workspaceId: string, dollars: unknown): Promise<void> {
    if (typeof dollars !== 'number' || !Number.isFinite(dollars) || dollars < 0 || !Number.isSafeInteger(Math.round(dollars * 1_000_000))) {
      throw new HubError('invalid', 'The cap must be a number of dollars, 0 or more');
    }
    await this.store.setPaygCap(workspaceId, Math.round(dollars * 1_000_000));
  }

  async createVoucher(adminId: string, input: { code?: unknown; kind?: unknown; credits?: unknown; months?: unknown; maxUses?: unknown; validUntil?: unknown; expiresAt?: unknown; note?: unknown }): Promise<CreditVoucher> {
    const code = input.code === undefined ? randomBytes(6).toString('hex') : voucherCode(input.code);
    const kind = input.kind ?? 'credits';
    if (kind !== 'credits' && kind !== 'comp') throw new HubError('invalid', "Voucher kind must be 'credits' or 'comp'");
    const { credits, months, maxUses = 1, note } = input;
    const validUntil = input.validUntil ?? input.expiresAt;
    if (kind === 'credits' && (typeof credits !== 'number' || !Number.isSafeInteger(credits) || credits <= 0 || !Number.isSafeInteger(credits * CREDIT_MICROS))) throw new HubError('invalid', 'Credits must be a positive whole number');
    if (kind === 'comp' && (typeof months !== 'number' || !Number.isSafeInteger(months) || months <= 0 || months > 120)) throw new HubError('invalid', 'Months must be a whole number from 1 to 120');
    if (typeof maxUses !== 'number' || !Number.isSafeInteger(maxUses) || maxUses <= 0) throw new HubError('invalid', 'Maximum users must be a positive whole number');
    if (note !== undefined && (typeof note !== 'string' || note.length > 200)) throw new HubError('invalid', 'Note must be text of at most 200 characters');
    let redeemBefore = '9999-12-31T00:00:00.000Z';
    if (validUntil !== undefined) {
      const day = typeof validUntil === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(validUntil) ? new Date(`${validUntil}T00:00:00.000Z`) : new Date(NaN);
      if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== validUntil) throw new HubError('invalid', 'Choose a valid redeem-by date');
      redeemBefore = new Date(day.getTime() + 86_400_000).toISOString();
      if (redeemBefore <= new Date().toISOString()) throw new HubError('invalid', 'Redeem-by date must not have passed');
    }
    const voucher: CreditVoucher = {
      code,
      ...(kind === 'comp' ? { kind, credits: 0, months: months as number } : { credits: credits as number }),
      ...(note ? { note: note as string } : {}),
      maxUses,
      usedCount: 0,
      redeemBefore,
      active: true,
      createdBy: adminId,
      createdAt: new Date().toISOString(),
    };
    const created = await this.store.createVoucher(voucher);
    if (!created) throw new HubError('conflict', 'This voucher code already exists');
    return voucher;
  }

  async listVouchers(): Promise<CreditVoucher[]> {
    // shortcut: latest 100 vouchers; add cursor pagination when admins need older campaigns.
    return this.store.listVouchers(100);
  }

  async disableVoucher(codeInput: unknown, adminId: string): Promise<void> {
    const res = await this.store.disableVoucher(voucherCode(codeInput), adminId);
    if (res === 'not_found') throw new HubError('not_found', 'Invalid voucher code');
  }

  async redeemVoucher(ownerId: string, codeInput: unknown): Promise<{ creditsAdded: number; extraCredits: number }> {
    const res = await this.store.redeemVoucher(ownerId, voucherCode(codeInput));
    switch (res.outcome) {
      case 'not_found':
        throw new HubError('not_found', 'Invalid voucher code');
      case 'already_used':
        throw new HubError('conflict', 'You have already used this voucher');
      case 'disabled':
        throw new HubError('conflict', 'This voucher has been disabled');
      case 'expired':
        throw new HubError('invalid', 'This voucher has expired');
      case 'usage_limit':
        throw new HubError('conflict', 'This voucher has reached its usage limit');
      case 'overflow':
        throw new HubError('invalid', 'Credit balance would exceed its supported limit');
      case 'workspace_only':
        throw new HubError('invalid', "This voucher gives a workspace free months. Redeem it from the workspace's billing page.");
      case 'ok':
        return { creditsAdded: res.creditsAdded, extraCredits: res.extraCredits };
    }
  }

  /** A workspace owner redeems a voucher for the workspace (credits to its balance, or free months). */
  async redeemWsVoucher(wsId: string, codeInput: unknown): Promise<{ kind: 'credits'; creditsAdded: number } | { kind: 'comp'; months: number; compUntil: string }> {
    const res = await this.store.redeemWsVoucher(wsId, voucherCode(codeInput));
    switch (res.outcome) {
      case 'not_found':
        throw new HubError('not_found', 'That voucher code does not exist. Check it for typos.');
      case 'already_used':
        throw new HubError('conflict', 'This workspace has already used this voucher.');
      case 'disabled':
        throw new HubError('conflict', 'This voucher has been disabled. Ask whoever gave it to you for a new one.');
      case 'expired':
        throw new HubError('invalid', 'This voucher has expired. Ask whoever gave it to you for a new one.');
      case 'usage_limit':
        throw new HubError('conflict', 'This voucher has been used as many times as it allows. Ask whoever gave it to you for a new one.');
      case 'overflow':
        throw new HubError('invalid', 'Credit balance would exceed its supported limit');
      case 'not_workspace':
        throw new HubError('invalid', 'Not a workspace billing account');
      case 'paddle_paid':
        throw new HubError('conflict', "This workspace already pays through Paddle, so free months can't be added. Use the voucher on a free workspace.");
      case 'undated_comp':
        throw new HubError('conflict', "This workspace is already free with no end date; it doesn't need this voucher.");
      case 'ok':
        return res.kind === 'credits' ? { kind: 'credits', creditsAdded: res.creditsAdded } : { kind: 'comp', months: res.months, compUntil: res.compUntil };
    }
  }

  /** An admin sets someone's plan, and optionally their own allowance and workspace/participant limits (one-off deals). */
  async setPlan(ownerId: string, change: { plan: Plan; allowanceUsd?: number | null; maxWorkspaces?: number | null; maxParticipants?: number | null }): Promise<BillingRecord> {
    return this.store.setPlan(ownerId, change);
  }

  /** Paddle's customer portal for this person: cards, invoices, cancelling. */
  async portalUrl(ownerId: string): Promise<string> {
    const rec = await this.get(ownerId);
    if (!this.paddle || !rec?.paddleCustomerId) throw new HubError('not_found', 'No Paddle subscription to manage');
    const res = await this.fetchImpl(`${this.apiBase()}/customers/${encodeURIComponent(rec.paddleCustomerId)}/portal-sessions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.paddle.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify(rec.paddleSubscriptionId ? { subscription_ids: [rec.paddleSubscriptionId] } : {}),
    });
    if (!res.ok) throw new HubError('unavailable', `Paddle answered HTTP ${res.status}`);
    return ((await res.json()) as { data: { urls: { general: { overview: string } } } }).data.urls.general.overview;
  }

  /**
   * Pro ends at its period's end (Paddle then sends the update): for a person a company now covers. No-op without Paddle or a
   * subscription; `force` sends it even if a webhook already marked it cancelled (an undo since may not have reached us yet).
   */
  async cancelAtPeriodEnd(ownerId: string, force = false): Promise<boolean> {
    const rec = await this.get(ownerId);
    if (!this.paddle || rec?.plan !== 'pro' || !rec.paddleSubscriptionId || (rec.cancelAtPeriodEnd && !force)) return false;
    const res = await this.fetchImpl(`${this.apiBase()}/subscriptions/${encodeURIComponent(rec.paddleSubscriptionId)}/cancel`, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.paddle.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ effective_from: 'next_billing_period' }),
    });
    if (!res.ok) throw new HubError('unavailable', `Paddle answered HTTP ${res.status}`);
    return true;
  }

  /** Undoes cancelAtPeriodEnd (the join it was for failed): Paddle drops the scheduled cancel. */
  async resumePro(ownerId: string): Promise<void> {
    const rec = await this.get(ownerId);
    if (!this.paddle || !rec?.paddleSubscriptionId) return;
    const res = await this.fetchImpl(`${this.apiBase()}/subscriptions/${encodeURIComponent(rec.paddleSubscriptionId)}`, {
      method: 'PATCH',
      headers: { authorization: `Bearer ${this.paddle.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ scheduled_change: null }),
    });
    if (!res.ok) throw new HubError('unavailable', `Paddle answered HTTP ${res.status}`);
  }

  /**
   * People left a Team: its subscription drops to `quantity` (the caller counts who's left, never under the minimum) from the
   * next invoice, no proration. Only ever lowers. No-op without Paddle or a Team subscription. Throws if Paddle refuses, so the
   * caller keeps the member. Returns the new quantity, or undefined when nothing was sent.
   */
  async lowerSeats(companyId: string, quantity: number): Promise<number | undefined> {
    const rec = await this.get(companyId);
    if (!this.paddle?.prices.team || rec?.plan !== 'team' || !rec.paddleSubscriptionId) return undefined;
    if (quantity >= (rec.seats ?? 0)) return undefined;
    const res = await this.fetchImpl(`${this.apiBase()}/subscriptions/${encodeURIComponent(rec.paddleSubscriptionId)}`, {
      method: 'PATCH',
      headers: { authorization: `Bearer ${this.paddle.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ items: [{ price_id: this.paddle.prices.team, quantity }], proration_billing_mode: 'do_not_bill' }),
    });
    if (!res.ok) throw new HubError('unavailable', `Paddle answered HTTP ${res.status}`);
    return quantity;
  }

  /**
   * Bills each paid workspace's last period of seats, in arrears on its anniversary: one Paddle charge per period on the $0
   * card-holder subscription. A sweep that crashed after sending looks its batch up first, so a retry never charges twice.
   * Then turns lapsed workspaces free and hands their ids to `onLapse`. Never throws; returns how many batches it sent.
   */
  async chargeSeats(now = new Date(), onLapse?: (wsIds: string[]) => Promise<void>): Promise<number> {
    const n = await this.sendSeatBatches(now);
    // pending decision (a): a workspace lapsed after 7 days past_due has its Paddle subscription cancelled too (a hub-side cancel always does).
    const lapsed = await this.store.lapseWorkspaces(now, CANCEL_SUB_ON_FAILED_LAPSE).catch((err) => (console.error('workspace lapse failed', err), []));
    await this.cancelSubs();
    await this.store.expireComps(now).catch((err) => console.error('comp expiry failed', err));
    await onLapse?.(lapsed.map((l) => l.wsId)).catch((err) => console.error('workspace lapse failed', err));
    return n;
  }

  /** Cancels the Paddle subscriptions lapses left behind; one Paddle refuses for good (4xx, e.g. already cancelled) is dropped, others retry next sweep. */
  private async cancelSubs(): Promise<void> {
    if (!this.paddle) return;
    const due = await this.store.subCancelsDue().catch((err) => (console.error('listing subscription cancels failed', err), []));
    for (const { wsId, subscriptionId } of due) {
      try {
        const r = await this.fetchImpl(`${this.apiBase()}/subscriptions/${encodeURIComponent(subscriptionId)}/cancel`, {
          method: 'POST',
          headers: { authorization: `Bearer ${this.paddle.apiKey}`, 'content-type': 'application/json' },
          body: JSON.stringify({ effective_from: 'immediately' }),
        });
        const final = r.ok || (r.status >= 400 && r.status < 500 && ![401, 403, 408, 429].includes(r.status));
        if (!r.ok) console.error(`cancelling ${wsId}'s subscription: Paddle answered HTTP ${r.status}${final ? '' : ', retrying next sweep'}`);
        if (final) await this.store.subCancelled(wsId, subscriptionId);
      } catch (err) {
        console.error(`cancelling ${wsId}'s subscription failed, retrying next sweep`, err);
      }
    }
  }

  private async sendSeatBatches(now: Date): Promise<number> {
    if (!this.paddle) return 0;
    let n = 0;
    for (const { wsId, period, subscriptionId } of await this.store.seatBatchesDue(now)) {
      try {
        const batch = await this.store.claimSeatBatch(wsId, period, now);
        if (!batch) continue;
        const custom_data = { kind: 'seats', wsId, period, batchId: batch.batchId };
        const items = (['person', 'agent'] as SeatKind[]).filter((k) => batch.billed[k] > 0).map((k) => ({
          quantity: batch.billed[k],
          price: {
            description: `${k} seat, ${period}`,
            product: { name: k === 'person' ? 'Person seat' : 'Agent seat', tax_category: 'standard' },
            unit_price: { amount: String((batch.annual ? ANNUAL_SEAT_PRICE_CENTS : SEAT_PRICE_CENTS)[k]), currency_code: 'USD' },
            custom_data,
          },
        }));
        // Usage past the pool, at the same cost ×2 as pool credit, rides the same charge. The webhook grants no credit for it (no seat docs).
        if (batch.paygMicros > 0) {
          items.push({
            quantity: 1,
            price: {
              description: `usage over pool, ${period}`,
              product: { name: 'Usage', tax_category: 'standard' },
              unit_price: { amount: String(Math.ceil(paygBilledMicros(batch.paygMicros) / 10_000)), currency_code: 'USD' },
              custom_data,
            },
          });
        }
        if (items.length && !(await this.seatBatchCharged(subscriptionId, batch.batchId))) {
          const res = await this.fetchImpl(`${this.apiBase()}/subscriptions/${encodeURIComponent(subscriptionId)}/charge`, {
            method: 'POST',
            headers: { authorization: `Bearer ${this.paddle.apiKey}`, 'content-type': 'application/json' },
            body: JSON.stringify({ effective_from: 'immediately', items, on_payment_failure: 'apply_change' }),
            signal: AbortSignal.timeout(60_000),
          });
          if (!res.ok) throw new HubError('unavailable', `Paddle answered HTTP ${res.status}`);
        }
        // Every seat prepaid and no usage: nothing for Paddle to charge, so the hub settles the batch itself (seats charged, monthly credit granted).
        // A retry finds the event seen.
        else if (!items.length && batch.counts.person + batch.counts.agent > 0)
          await this.store.handleSeatEvent(`prepaid_${batch.batchId}`, 'seats.prepaid', wsId, period, batch.batchId, 'completed', `prepaid_${batch.batchId}`, now.toISOString());
        await this.store.markSeatBatchSent(wsId, period);
        n++;
      } catch (err) {
        console.error('seat charge failed', wsId, period, err);
      }
    }
    return n;
  }

  /** Seats a yearly subscription paid for, from its signed webhook's item quantities on the yearly prices. */
  private prepaidSeats(items: { price?: { id?: string }; quantity?: number }[] | undefined): Record<SeatKind, number> | undefined {
    const y = this.paddle?.prices.wsYearly;
    if (!y) return undefined;
    const qty = (id: string) => (items ?? []).filter((i) => i.price?.id === id).reduce((n, i) => n + (i.quantity ?? 0), 0);
    return { person: qty(y.person), agent: qty(y.agent) };
  }

  /** Whether Paddle already has a transaction for this batch (a sweep crashed between charging and marking it sent). */
  private async seatBatchCharged(subscriptionId: string, batchId: string): Promise<boolean> {
    // ponytail: checks the newest page of the subscription's transactions only. Page with `after` if a crashed batch can sit behind 50 newer ones.
    const res = await this.fetchImpl(`${this.apiBase()}/transactions?subscription_id=${encodeURIComponent(subscriptionId)}&order_by=created_at[DESC]&per_page=50`, {
      headers: { authorization: `Bearer ${this.paddle!.apiKey}` },
    });
    if (!res.ok) throw new HubError('unavailable', `Paddle answered HTTP ${res.status}`);
    const txns = ((await res.json()) as { data?: { items?: { price?: { custom_data?: { batchId?: string } } }[] }[] }).data ?? [];
    return txns.some((t) => (t.items ?? []).some((i) => i.price?.custom_data?.batchId === batchId));
  }

  private apiBase(): string {
    return this.paddle?.environment === 'production' ? 'https://api.paddle.com' : 'https://sandbox-api.paddle.com';
  }

  /**
   * One webhook event, at most once (Paddle retries): a subscription sets the person's plan; a completed
   * transaction for a top-up adds to their balance. Who it is comes from the checkout's `custom_data`:
   * `billingAccountId` (a company owner buying for the company pool, keyed by the workspace id) or `ownerId`.
   */
  async handle(event: PaddleEvent): Promise<'done' | 'seen' | 'ignored'> {
    const d = event.data;
    const isSub = event.event_type.startsWith('subscription.');
    const teamPrice = this.paddle?.prices.team;
    const teamItem = isSub && teamPrice ? (d.items ?? []).find((i: { price?: { id?: string } }) => i.price?.id === teamPrice) : undefined;
    // custom_data comes from the client, so a pool id (billingAccountId) counts only on a top-up that names a real workspace,
    // or on a Team-price subscription whose ownerId owns that company (`isCompanyOwner`; as forgeable as Pro's ownerId, so it is no stronger
    // than the trust Pro already puts in it); a pool keeps its first Team subscription (store), and a Team subscription never lands on ownerId's own doc.
    // A subscription a pool already holds stays there whatever its price (the Team price id may rotate); no other subscription
    // touches a workspace-keyed doc, and a paying Team subscription under 3 seats grants nothing.
    const poolId: string | undefined = d.custom_data?.billingAccountId;
    const pool = !poolId
      ? undefined
      : event.event_type === 'transaction.completed'
        ? (await this.store.isCompany(poolId)) ? poolId : undefined
        : teamItem && d.custom_data?.ownerId && isCompanyOwner(await this.store.getBilling(poolId), await this.store.workspace(poolId), d.custom_data.ownerId)
          ? poolId
          : undefined;
    const now = new Date().toISOString();

    // A workspace checkout (started by its owner, `startWsCheckout`) names custom_data.wsId + checkoutNonce. Its first webhook,
    // subscription.created or transaction.completed in whichever order Paddle sends them, links the subscription; later ones are known.
    const subId: string | undefined = isSub ? d.id : event.event_type === 'transaction.completed' ? d.subscription_id : undefined;
    if (d.custom_data?.wsId && subId && !(await this.store.ownerOfSubscription(subId))) {
      const interval: string | undefined = isSub
        ? d.billing_cycle?.interval
        : (d.items ?? []).map((i: { price?: { billing_cycle?: { interval?: string } } }) => i.price?.billing_cycle?.interval).find(Boolean);
      const paid = isSub ? d.status === 'active' : true;
      return this.store.linkWsSubscription(event.event_id, event.event_type, String(d.custom_data.wsId), d.custom_data.checkoutNonce, {
        subscriptionId: subId,
        customerId: d.customer_id,
        interval,
        prepaid: paid ? this.prepaidSeats(d.items) : undefined,
      }, event.occurred_at, now);
    }

    if (isSub) {
      const known = d.id ? await this.store.ownerOfSubscription(d.id) : undefined;
      if (known && ((await this.store.getBilling(known)) as { kind?: string } | undefined)?.kind === 'workspace')
        return this.store.handleWsSubscriptionEvent(event.event_id, event.event_type, known, d, now, this.prepaidSeats(d.items), event.occurred_at);
      const knownPool = known && (await this.store.isCompany(known)) ? known : undefined;
      const toPool = knownPool ?? pool;
      const person = toPool || teamItem ? undefined : (d.custom_data?.ownerId ?? known);
      if (person && (await this.store.isCompany(person))) return this.store.markEventSeen(event.event_id, event.event_type, now);
      const seats = toPool ? Number((teamItem ?? d.items?.[0])?.quantity) || 0 : 0;
      if (toPool && seats < TEAM_MIN_SEATS && ['active', 'trialing', 'past_due'].includes(d.status ?? '')) {
        console.warn(`billing: ignoring ${event.event_type} ${d.id}: Team needs ${TEAM_MIN_SEATS}+ seats, got ${seats}`);
        return this.store.markEventSeen(event.event_id, event.event_type, now);
      }
      // Company metadata, set only where missing: a buyer checkout verified (pool, not an existing one) owns it, else the workspace's creator.
      const buyer = pool && !knownPool ? d.custom_data?.ownerId : undefined;
      const company = toPool ? companyFields(toPool, await this.store.workspace(toPool), buyer) : undefined;
      const outcome = await this.store.handleSubscriptionEvent(event.event_id, event.event_type, toPool ?? person, d, event.occurred_at, now, toPool ? { seats } : undefined, company);
      // Team covers its owners now, so their own Pro ends at its period's end. Runs on redeliveries too ('seen'), so a
      // Paddle failure here throws, the webhook answers 5xx and Paddle's retry finishes it; cancelAtPeriodEnd skips done ones.
      if (toPool && ['active', 'trialing'].includes(d.status ?? '')) {
        for (const o of (await this.store.getBilling(toPool))?.owners ?? []) await this.cancelAtPeriodEnd(o);
      }
      return outcome;
    }
    // A seat batch's charge (chargeSeats): only its workspace's own subscription counts, whatever the custom_data says.
    const seats = (d.items ?? []).map((i: { price?: { custom_data?: Record<string, string> } }) => i.price?.custom_data).find((c: { kind?: string } | undefined) => c?.kind === 'seats');
    const seatOutcome = ({ 'transaction.completed': 'completed', 'transaction.payment_failed': 'failed', 'transaction.past_due': 'failed' } as const)[event.event_type as 'transaction.completed'];
    if (seats && seatOutcome) {
      if (!d.subscription_id || (await this.store.ownerOfSubscription(d.subscription_id)) !== seats.wsId) return this.store.markEventSeen(event.event_id, event.event_type, now);
      return this.store.handleSeatEvent(event.event_id, event.event_type, seats.wsId, seats.period, seats.batchId, seatOutcome, d.id, now);
    }
    const ownerId: string | undefined =
      pool ??
      d.custom_data?.ownerId ??
      (d.subscription_id
        ? await this.store.ownerOfSubscription(d.subscription_id)
        : d.customer_id
          ? await this.store.ownerOfCustomer(d.customer_id)
          : undefined);
    if (event.event_type === 'transaction.completed') {
      const topups = this.paddle?.prices.topups ?? {};
      const usd = (d.items ?? []).reduce((sum: number, i: { price?: { id?: string }; quantity?: number }) => {
        const pack = Object.entries(topups).find(([, id]) => id === i.price?.id)?.[0];
        return sum + (pack ? Number(pack) * (i.quantity ?? 1) : 0);
      }, 0);
      if (!usd) return this.store.markEventSeen(event.event_id, event.event_type, now);
      const micros = Math.round(usd * 1_000_000);
      // Bigger packs grant more credit than they charge, so a refund scales by granted/charged (refunds arrive as money).
      const charged = Number(d.details?.totals?.subtotal) * CREDIT_MICROS;
      const scale = charged > 0 ? micros / charged : 1;
      // A top-up's ownerId is unverified (anyone may top up a pool), so it never adds an owner: a new company's owner is the workspace's creator.
      const wsPayer = !!pool && this.collabGate && (await this.store.isWorkspace(pool));
      const company = pool ? companyFields(pool, await this.store.workspace(pool)) : undefined;
      return this.store.handleTopupTransaction(event.event_id, event.event_type, ownerId, d.id, pool ? undefined : d.customer_id, micros, now, company, scale, wsPayer);
    }
    if (event.event_type === 'adjustment.updated' || event.event_type === 'adjustment.created') {
      // ponytail: derive refund cents from Paddle's adjustment totals.subtotal or items[].amount (before tax)
      const subtotal = d.totals?.subtotal !== undefined ? Number(d.totals.subtotal) : NaN;
      const cents = Number.isFinite(subtotal)
        ? subtotal
        : (d.items ?? []).reduce((sum: number, i: { amount?: string | number; totals?: { subtotal?: string | number } }) => {
            const amt = Number(i.amount ?? i.totals?.subtotal ?? 0);
            return sum + (Number.isFinite(amt) ? amt : 0);
          }, 0);
      const refundMicros = Math.round(cents * CREDIT_MICROS);
      return this.store.handleAdjustmentEvent(event.event_id, event.event_type, ownerId, d.id, d.transaction_id, d.status, d.action, refundMicros, now);
    }
    return this.store.markEventSeen(event.event_id, event.event_type, now);
  }
}
