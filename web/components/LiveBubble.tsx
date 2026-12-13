import { ActivityDots } from '@/components/ActivityBar';
import type { ActivityLine } from '@/lib/activityLine';

/** A canvas creature's live line (#861): a quiet run is muted and still, never "Idle"; the full line is the tooltip. */
export function LiveBubble({ line }: { line: ActivityLine }) {
  const quiet = line.tone === 'quiet';
  return (
    <div
      data-live-bubble
      data-tone={line.tone}
      title={line.label}
      style={{ opacity: quiet ? 0.72 : 1 }}
      className="flex max-w-[160px] items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs leading-snug shadow-[0_6px_16px_rgba(23,22,28,0.08)]"
    >
      <span suppressHydrationWarning className={`line-clamp-2 min-w-0 ${quiet ? 'text-[var(--muted)]' : ''}`}>
        {line.text}
      </span>
      <ActivityDots tone={line.tone} />
    </div>
  );
}
