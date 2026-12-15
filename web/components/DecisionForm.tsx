import { PendingButton } from './PendingButton';
import { decideInRoom } from '@/lib/actions';

/** The ask a room's agent put to its side, as a card: the question, its options and a free answer. Only the asked side sees it. */
export function DecisionForm({ ws, back, question, options, id }: { ws: string; back: string; question: string; options: string[]; id: string }) {
  return (
    <form action={decideInRoom.bind(null, ws, back)} className="mb-2 flex flex-col gap-2 rounded-xl border border-[var(--warn-fg)]/30 bg-[var(--warn-bg)] p-3">
      <p className="text-[12px] font-medium text-[var(--warn-fg)]">Your agent needs your decision</p>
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
          Or say what you decided
        </label>
        <input id={id} name="other" placeholder="Or say what you decided" className="input" dir="auto" autoComplete="off" />
        <PendingButton className="btn-primary shrink-0">Send</PendingButton>
      </div>
      <p className="text-[12px] text-[var(--muted)]">Only your side sees this. Your agent takes it back to the room.</p>
    </form>
  );
}
