import type { ActivityItem } from './hub-types';

/** Mirrors the hub's FRESH_MS (src/chat/activity.ts): working with no write for this long reads as quiet. */
export const FRESH_MS = 5 * 60_000;
/** Mirrors the hub's QUIET_MS: working with no write for this long is over, and the line goes. */
export const QUIET_MS = 30 * 60_000;
/** A wake not picked up after this long stops looking hopeful. */
export const WAKE_STUCK_MS = 2 * 60_000;
/** A run this long shows when it started. */
const STARTED_AFTER_MS = 60_000;

/**
 * live: dots bounce. stuck: a wake nobody picked up (still dots, warning colour). quiet: working with no update for
 * a while (still dots, muted).
 */
export type ActivityTone = 'live' | 'stuck' | 'quiet';

export interface ActivityLine {
  /** The one-line text, at most `max` characters: "Compi · Searching the web · 20s ago". */
  text: string;
  /** The full sentence for screen readers: "Compi is working: Searching the web. Last update 20 seconds ago." */
  label: string;
  tone: ActivityTone;
  /** Where Parly got it, for the tooltip. Missing for records written before #861. */
  source?: string;
  /**
   * `text` untruncated, in the pieces a narrow line gives up (#861 B3): `started` first, then `body` (the agent's
   * text, or the "last:" tail) shortens; `lead` (with the name) and `trail` (the age) stay whole.
   */
  parts: { lead: string; body?: string; trail: string; started?: string };
}

const SOURCE: Record<string, string> = {
  status: 'Source: the agent said so',
  tool: 'Source: Parly saw this tool call',
  push: 'Source: Parly delivered your message',
  inbox: 'Source: Parly delivered your message',
  wake: 'Source: Parly sent a wake',
};

/** "just now" under 10s, then "20s", "2m", "1h 5m". */
export function activityAge(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 10) return 'just now';
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
}

/** activityAge, spelled out for screen readers: "20 seconds", "1 hour 5 minutes". */
function spokenAge(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const unit = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
  if (s < 10) return 'just now';
  if (s < 60) return unit(s, 'second');
  const m = Math.floor(s / 60);
  if (m < 60) return unit(m, 'minute');
  const h = Math.floor(m / 60);
  return m % 60 ? `${unit(h, 'hour')} ${unit(m % 60, 'minute')}` : unit(h, 'hour');
}

/** "20s ago", or "just now" (never "just now ago"). */
const ago = (ms: number) => (ms < 10_000 ? 'just now' : `${activityAge(ms)} ago`);
const spokenAgo = (ms: number) => (ms < 10_000 ? 'just now' : `${spokenAge(ms)} ago`);

const since = (iso: string | undefined, now: number): number => {
  const t = iso ? Date.parse(iso) : Number.NaN;
  return Number.isNaN(t) ? 0 : Math.max(0, now - t);
};

const clip = (s: string, n: number) => (s.length <= n ? s : n <= 1 ? '…' : `${s.slice(0, n - 1).trimEnd()}…`);

/**
 * One agent's activity as one line (#861 B1): what it's doing, how fresh that is, and whether to believe it.
 * `private`: the viewer can't see the conversation (lists only), so the agent's own words stay out.
 * Too long for `max`, it drops "started" first, then the "last:" tail, then shortens the agent's text.
 */
export function formatActivityLine(a: ActivityItem, name: string, opts: { now?: number; max?: number; private?: boolean; stale?: boolean } = {}): ActivityLine {
  const now = opts.now ?? Date.now();
  const max = opts.max ?? 90;
  const age = since(a.at, now);
  const run = since(a.since, now);
  const text = a.text?.trim().replace(/[.…]+$/, '') || undefined;
  const source = a.source ? SOURCE[a.source] : undefined;
  const started = a.state !== 'waking' && run > STARTED_AFTER_MS ? { short: ` · started ${ago(run)}`, spoken: ` Started ${spokenAgo(run)}.` } : undefined;

  // head + [mid, shrinkable] + tail + started: the pieces truncation works through, in its order.
  let tone: ActivityTone = 'live';
  let head: string;
  let mid: string | undefined;
  let tail = '';
  let label: string;
  if (a.state === 'waking') {
    if (age < WAKE_STUCK_MS) {
      head = `Waking ${name}…`;
      label = `Waking ${name}.`;
    } else {
      tone = 'stuck';
      head = `${name} hasn't picked this up · woken ${ago(age)}`;
      label = `${name} hasn't picked this up. Woken ${spokenAgo(age)}.`;
    }
  } else if (a.state === 'reading') {
    head = `${name} picked this up · ${ago(age)}`;
    label = `${name} picked this up ${spokenAgo(age)}.`;
  } else if (opts.private) {
    head = `${name} · working in a private conversation · ${ago(age)}`;
    label = `${name} is working in a private conversation. Last update ${spokenAgo(age)}.`;
  } else if (age >= FRESH_MS) {
    tone = 'quiet';
    head = `${name} · no update for ${activityAge(age)}`;
    if (text) tail = ` · last: ${text}`;
    label = `${name} is working, no update for ${spokenAge(age)}.${text ? ` Last: ${text}.` : ''}`;
  } else if (text) {
    head = `${name} · `;
    mid = text;
    tail = ` · ${ago(age)}`;
    label = `${name} is working: ${text}. Last update ${spokenAgo(age)}.`;
  } else {
    head = `${name} is working · ${ago(age)}`;
    label = `${name} is working. Last update ${spokenAgo(age)}.`;
  }
  if (started) label += started.spoken;
  // The live stream is down (#861 B5): say so, after the age and before "started" (the caller stops the dots).
  const note = opts.stale ? ' · may be out of date' : '';
  if (opts.stale) label += ' May be out of date.';

  const quiet = tone === 'quiet';
  const join = (withStarted: boolean, withTail: boolean) => `${head}${mid ?? ''}${withTail ? tail : ''}${note}${withStarted && started ? started.short : ''}`;
  let line = join(true, true);
  if (line.length > max) line = join(false, true);
  if (line.length > max && quiet) line = join(false, false);
  if (line.length > max && mid) line = `${head}${clip(mid, max - head.length - tail.length - note.length)}${tail}${note}`;
  if (line.length > max) line = clip(line, max);
  // For the component: quiet's "last:" tail is what shortens; otherwise the agent's text, and the age stays.
  const parts = quiet ? { lead: head, body: tail || undefined, trail: note } : { lead: head, body: mid, trail: `${tail}${note}` };
  return { text: line, label, tone, ...(source ? { source } : {}), parts: { ...parts, ...(started ? { started: started.short } : {}) } };
}

/** Whether a record still shows: a working run with no write for QUIET_MS is over (the hub drops it then too). */
export const activityShows = (a: ActivityItem, now = Date.now()): boolean => a.state !== 'working' || since(a.at, now) < QUIET_MS;

/**
 * Ms until any of these lines would read differently: the age ticks every 10s under a minute, then every minute,
 * and quiet, stuck and gone all fall on minute marks. Undefined when there is nothing to tick.
 */
export function nextActivityTick(items: Pick<ActivityItem, 'at' | 'since'>[], now = Date.now()): number | undefined {
  let next: number | undefined;
  for (const a of items) {
    for (const iso of [a.at, a.since]) {
      if (!iso) continue;
      const age = since(iso, now);
      const step = age < 60_000 ? 10_000 : 60_000;
      const wait = step - (age % step);
      if (next === undefined || wait < next) next = wait;
    }
  }
  return next;
}
