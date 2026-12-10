export type Plan = 'free' | 'pro' | 'team';

/** `billing/{ownerId}`: a person's plan, their Paddle ids, and their top-up balance. */
export interface BillingRecord {
  ownerId: string;
  plan: Plan;
  paddleCustomerId?: string;
  paddleSubscriptionId?: string;
  /** When the paid period ends (and, with cancelAtPeriodEnd, when Pro stops). */
  periodEnd?: string;
  cancelAtPeriodEnd?: boolean;
  /** Top-ups not spent yet, in millionths of a dollar: spent only once the month's allowance is. */
  extraMicros?: number;
  /** Set by an admin (a one-off deal): overrides the plan's allowance and workspace/participant limits. */
  allowanceUsd?: number;
  maxWorkspaces?: number;
  maxParticipants?: number;
  /** A company pool's (workspace's) monthly spend limit in micros, set by its owners: past it, work stops until the month turns. Unset: no limit. */
  budgetMicros?: number;
  /** Team: seats bought (Paddle quantity); each adds TEAM_SEAT_USD to the pool's monthly allowance. */
  seats?: number;
  /** Set on a company's record (it bills its members); a person's own record has none. */
  kind?: 'company';
  /** Company made by POST /companies: its creator. Unique (createdBy_unique index), so concurrent creates make one. */
  createdBy?: string;
  /** Company (a workspace-keyed pool): its display name. Recorded only for now (billing/company.ts). */
  name?: string;
  /** Company: person ids who own it (its buyers, else the workspace's creator): they set its budget and manage its subscription. */
  owners?: string[];
  /** Company: a seat recount didn't finish (Paddle and `seats` may be high); the billing sweep retries it. */
  seatsSyncPending?: boolean;
  /** Company: which recount last set or failed `seatsSyncPending`; only that one may clear it. */
  seatsSyncToken?: string;
  /** Person: a Pro cancel made for a join that failed is still to be undone; the billing sweep retries it. */
  proRestorePending?: boolean;
  /** Person: an undo raced an accept and the Pro cancel is still to be made again; the billing sweep retries it. */
  proCancelPending?: boolean;
  /** People this person brought in whose referral was rewarded (up to REFERRALS_MAX pay them). */
  referrals?: number;
  /** `occurred_at` of the last subscription event applied: an older one arriving late is ignored. */
  subscriptionEventAt?: string;
  /** COLLAB_GATE: when this person's one collaboration trial started (TRIAL_DAYS long; never reset). */
  trialStartedAt?: string;
  /** When the "trial ends soon" reminder went out, so the sweep sends it once. */
  trialReminderSentAt?: string;
  /** Set when the trial starts; claimed (removed) by the one reminder run that sends the "ends soon" email. */
  trialReminderDue?: boolean;
  updatedAt?: string;
}

/** COLLAB_GATE: a Free person's one trial of working with others: 14 days, no card, collaboration only (credits stay Free's). */
export const TRIAL_DAYS = 14;
/** The reminder goes out this many days before the trial ends. */
export const TRIAL_REMINDER_DAYS = 3;
/**
 * COLLAB_GATE: whether the trial also covers an agent with its own computer (hire): a Free person who hasn't used up their
 * trial may hire one, and doing so starts it. Set false to make computers Pro-only again.
 */
export const TRIAL_INCLUDES_COMPUTER = true;
const DAY_MS = 24 * 60 * 60 * 1000;

/** When `rec`'s trial ends (ISO), if it started. */
export function trialEndsAt(rec: BillingRecord | undefined): string | undefined {
  const start = rec?.trialStartedAt ? Date.parse(rec.trialStartedAt) : NaN;
  return Number.isNaN(start) ? undefined : new Date(start + TRIAL_DAYS * DAY_MS).toISOString();
}

/** A person's trial: not started yet, running, or over (it never comes back). */
export function trialState(rec: BillingRecord | undefined, now = Date.now()): 'unused' | 'active' | 'ended' {
  const end = trialEndsAt(rec);
  return !end ? 'unused' : Date.parse(end) > now ? 'active' : 'ended';
}

/** One credit is one cent of internal usage allowance. */
export const CREDIT_MICROS = 10_000;
export const BILLING = 'billing';

/** Each plan's monthly credits (in USD, 1 credit = 1¢: Pro's 15 = 1,500), workspaces it may own, and participants per owned workspace.
 * Free's allowance is the hub's default (LLM_MONTHLY_ALLOWANCE_USD). The workspace owner's plan sets the participant cap. maxWorkspaces counts only workspaces you own; joining others' is unlimited.
 * Going over never removes anyone: nobody new can be added until the owner upgrades. An admin can change one person's
 * limits (maxWorkspaces, maxParticipants). Super admins have none, nor does a self-hosted hub (registry/workspaces.ts). */
const PLAN_LIMITS: Record<Plan, { allowanceUsd?: number; maxWorkspaces: number; maxParticipants: number }> = {
  free: { maxWorkspaces: 2, maxParticipants: 25 },
  pro: { allowanceUsd: 15, maxWorkspaces: 10, maxParticipants: 50 },
  team: { maxWorkspaces: 10, maxParticipants: 50 },
};

/** Team: $25/seat/month buys 1,500 credits ($15) per seat into the company pool; at least 3 seats. */
const TEAM_SEAT_USD = 15;
export const TEAM_MIN_SEATS = 3;

/** What a person's plan gives them right now: monthly allowance and top-up balance (micro-dollars), and agents. */
export interface Limits {
  plan: Plan;
  monthlyMicros: number;
  extraMicros: number;
  maxWorkspaces: number;
  maxParticipants: number;
}

export function limitsOf(rec: BillingRecord | undefined, freeAllowanceMicros: number, now = Date.now()): Limits {
  // Cancelled at period end and the period is over: Free, even if Paddle's final webhook never arrives.
  const lapsed = (rec?.plan === 'pro' || rec?.plan === 'team') && rec.cancelAtPeriodEnd === true && !!rec.periodEnd && Date.parse(rec.periodEnd) <= now;
  const plan = lapsed ? 'free' : (rec?.plan ?? 'free');
  // ponytail: a workspace payer's doc (plan 'paid', PR2) shares this collection; it gets Free person limits. PR5 decides what a paid workspace pool grants.
  const base = PLAN_LIMITS[plan] ?? PLAN_LIMITS.free;
  const allowanceUsd = lapsed ? base.allowanceUsd : (rec?.allowanceUsd ?? (plan === 'team' ? Math.max(TEAM_MIN_SEATS, rec?.seats ?? 0) * TEAM_SEAT_USD : base.allowanceUsd));
  return {
    plan,
    monthlyMicros: allowanceUsd === undefined ? freeAllowanceMicros : Math.round(allowanceUsd * 1_000_000),
    extraMicros: Math.max(0, rec?.extraMicros ?? 0),
    maxWorkspaces: rec?.maxWorkspaces ?? base.maxWorkspaces,
    maxParticipants: rec?.maxParticipants ?? base.maxParticipants,
  };
}

