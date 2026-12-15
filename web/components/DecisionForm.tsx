import { PendingButton } from './PendingButton';
import { decideInRoom } from '@/lib/actions';

/** The ask a room's agent put to its side: a "🔒 Your agent needs you" button opening a private sheet with the question, its options and a free answer. Only the asked side sees it. */
export function DecisionForm({ ws, back, question, options, id, other }: { ws: string; back: string; question: string; options: string[]; id: string; other?: string }) {
  // ponytail: native popover (light-dismiss, top layer, no JS); full screen on phones via max-sm.
  return (
    <>
      <button type="button" popoverTarget={`${id}-sheet`} className="mb-2 self-start rounded-full border border-[var(--warn-fg)]/30 bg-[var(--warn-bg)] px-3 py-1.5 text-[13px] font-medium text-[var(--warn-fg)]">
        🔒 Your agent needs you
      </button>
      <div
        popover="auto"
        role="dialog"
        id={`${id}-sheet`}
        aria-label="Your agent needs you"
        className="m-auto w-[min(32rem,calc(100vw-2rem))] rounded-xl border border-[var(--border)] bg-[var(--bg)] p-4 text-[var(--fg)] backdrop:bg-black/40 max-sm:h-dvh max-sm:max-h-none max-sm:w-screen max-sm:max-w-none max-sm:rounded-none"
      >
        <form action={decideInRoom.bind(null, ws, back)} className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[12px] font-medium text-[var(--warn-fg)]">🔒 Only your side sees this</p>
            <button type="button" popoverTarget={`${id}-sheet`} popoverTargetAction="hide" className="btn" aria-label="Close">
              ✕
            </button>
          </div>
          <p className="text-sm font-semibold" dir="auto">
            {question}
          </p>
          {options.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {options.map((o) => (
                <PendingButton key={o} name="choice" value={o} className="btn min-h-10" dir="auto">
                  {o}
                </PendingButton>
              ))}
            </div>
          )}
          <div className="flex gap-2">
            <label htmlFor={id} className="sr-only">
              Or tell your agent
            </label>
            <input id={id} name="other" placeholder="Or tell your agent…" className="input" dir="auto" autoComplete="off" />
            <PendingButton className="btn-primary shrink-0">Send</PendingButton>
          </div>
          <p className="text-[12px] text-[var(--muted)]">Your answer goes to your agent, not to {other ?? 'the other side'}.</p>
        </form>
      </div>
    </>
  );
}
