import type { Presence } from './hub-types';
import { ago } from './labels';

/** Truthful presence description with source and freshness timestamp. Never invents working state. */
export function presenceLabel(p: Presence, now = Date.now()): { text: string; color: string; dot: string; stale: boolean } {
  // Cloud agents (the hub answers for them) are always there.
  if (p.state === 'listening' && p.source === 'runs on Parly') return { text: 'Cloud agent · thinks and writes, no computer', color: 'var(--ok-fg)', dot: 'var(--ok-fg)', stale: false };
  if (p.state === 'listening' && p.source === 'room moderator') return { text: 'Room moderator · run by Parly', color: 'var(--ok-fg)', dot: 'var(--ok-fg)', stale: false };
  if (p.state === 'listening') {
    return {
      text: `Listening · ${p.source}, checked ${p.checkedAt ? ago(p.checkedAt, now) : 'just now'}`,
      color: 'var(--ok-fg)',
      dot: 'var(--ok-fg)',
      stale: false,
    };
  }
  if (p.state === 'wakes') {
    return {
      text: `Asleep · wakes when messaged (${p.source})`,
      color: 'var(--muted)',
      dot: 'var(--muted)',
      stale: false,
    };
  }
  if (p.state === 'posts') {
    return {
      text: p.source === 'schedule' ? 'Posts scheduled messages · can’t be messaged' : 'Webhook · posts when called · can’t be messaged',
      color: 'var(--muted)',
      dot: 'var(--muted)',
      stale: false,
    };
  }
  if (p.state === 'person') {
    return {
      text: p.lastSeen ? `Person · seen ${ago(p.lastSeen, now)}` : 'Person',
      color: 'var(--muted)',
      dot: 'var(--ok-fg)',
      stale: false,
    };
  }
  const seenMs = Date.parse(p.lastSeen);
  const hours = Number.isNaN(seenMs) ? 99 : (now - seenMs) / 3_600_000;
  const stale = hours >= 2;
  return {
    text: p.lastSeen ? `${stale ? 'Dozing' : 'Quiet'} · last seen ${ago(p.lastSeen, now)}` : 'Quiet',
    color: stale ? 'var(--warn-fg)' : 'var(--muted)',
    dot: 'var(--border-strong)',
    stale,
  };
}
