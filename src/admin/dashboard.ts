/**
 * Pure math behind GET /admin/dashboard: buckets, funnel, account flags and MRR. Plain records in, numbers out;
 * Admin.dashboard does the reads. All buckets are UTC, zero-filled and oldest first.
 */

const DAY = 86_400_000;

const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** `days` daily buckets ending today: rows are {day:'YYYY-MM-DD', count} (several rows per day are summed). */
export function dayBuckets(rows: { day: string; count: number }[], now: number, days = 30): { day: string; count: number }[] {
  const out = Array.from({ length: days }, (_, i) => ({ day: dayOf(now - (days - 1 - i) * DAY), count: 0 }));
  const at = new Map(out.map((b, i) => [b.day, i]));
  for (const r of rows) {
    const i = at.get(r.day);
    if (i !== undefined) out[i]!.count += r.count;
  }
  return out;
}

/** `weeks` 7-day buckets ending today (the last one holds today and the 6 days before it); `week` is its first day. */
export function weekBuckets(isoDates: string[], now: number, weeks = 12): { week: string; count: number }[] {
  const end = Date.parse(dayOf(now)) + DAY;
  const out = Array.from({ length: weeks }, (_, i) => ({ week: dayOf(end - (weeks - i) * 7 * DAY), count: 0 }));
  for (const iso of isoDates) {
    const t = Date.parse(iso);
    if (!(t < end)) continue;
    const i = weeks - 1 - Math.floor((end - 1 - t) / (7 * DAY));
    if (i >= 0) out[i]!.count++;
  }
  return out;
}

export interface FunnelInput {
  people: number;
  /** People who own at least one connected (non-human) agent. */
  connected: number;
  /** People who sent at least one message. */
  sent: number;
  /** People in a workspace with 2+ people. */
  team: number;
  /** People in a paying workspace. */
  paid: number;
}

export function funnel(f: FunnelInput): { step: string; count: number }[] {
  return [
    { step: 'Signed up', count: f.people },
    { step: 'Connected an agent', count: f.connected },
    { step: 'Sent a message', count: f.sent },
    { step: 'Workspace with 2+ people', count: f.team },
    { step: 'Paid', count: f.paid },
  ];
}

export interface AccountInput {
  createdAt: string;
  msgs7d: number;
  msgsPrev7d: number;
  /** Any message before the last 7 days within the loaded window. */
  activeBefore: boolean;
  seatsUsed: number;
  seatsMax: number;
  usedMicros?: number;
  capMicros?: number;
  graceUntil?: string;
  agents: number;
}

export type AccountFlag = 'new' | 'growing' | 'near_limit' | 'quiet' | 'grace_ends' | 'never_connected';

/** Flags for one workspace; `days` is the dashboard range. "Near limit" only means something on free plans, the caller passes seatsMax 0 otherwise. */
export function accountFlags(a: AccountInput, now: number, days: number): AccountFlag[] {
  const flags: AccountFlag[] = [];
  if (Date.parse(a.createdAt) >= now - days * DAY) flags.push('new');
  if (a.msgs7d >= 10 && a.msgs7d > a.msgsPrev7d * 1.5) flags.push('growing');
  const seats = a.seatsMax > 0 && a.seatsUsed >= a.seatsMax * 0.8;
  const credits = !!a.capMicros && (a.usedMicros ?? 0) >= a.capMicros * 0.8;
  if (seats || credits) flags.push('near_limit');
  if (a.activeBefore && a.msgs7d === 0) flags.push('quiet');
  const grace = a.graceUntil ? Date.parse(a.graceUntil) : NaN;
  if (grace >= now && grace <= now + 7 * DAY) flags.push('grace_ends');
  if (a.agents === 0) flags.push('never_connected');
  return flags;
}

export interface BillingInput {
  plan?: string;
  paddleSubscriptionId?: string;
  comp?: unknown;
  interval?: string;
  prepaid?: { person?: number; agent?: number };
}

export const isPaying = (b: BillingInput | undefined): boolean => !!b && b.plan === 'paid' && !!b.paddleSubscriptionId && !b.comp;

type Prices = { person: number; agent: number };

/** Monthly revenue in cents of one workspace: paid seats × price (annual price when billed yearly). Counts the larger of prepaid and seated per kind. */
export function mrrCents(b: BillingInput | undefined, seats: { person: number; agent: number }, monthly: Prices, annual: Prices): number {
  if (!isPaying(b)) return 0;
  const price = b!.interval === 'year' ? annual : monthly;
  // Yearly: prepaid seats, plus any seats past them billed monthly at the annual rate (store.ts claimSeatBatch).
  const n = { person: Math.max(b!.prepaid?.person ?? 0, seats.person), agent: Math.max(b!.prepaid?.agent ?? 0, seats.agent) };
  return n.person * price.person + n.agent * price.agent;
}
