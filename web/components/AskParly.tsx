'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState, useTransition } from 'react';
import { notifyPanelNav } from '@/components/PanelSlot';
import { askParly } from '@/lib/actions';
import { dmHref } from '@/lib/routes';

/**
 * The "Ask Parly" box at the bottom of the canvas: sends the question to your assistant and opens that DM as a panel.
 * `cards`: the zoom bar is hidden, so the box sits at the very bottom.
 */
export function AskParly({ ws, cards }: { ws: string; cards?: boolean }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [pending, startTransition] = useTransition();
  return (
    <form
      onPointerDown={(e) => e.stopPropagation()}
      onSubmit={(e) => {
        e.preventDefault();
        if (!text.trim() || pending) return;
        setError('');
        startTransition(async () => {
          const res = await askParly(text);
          if (!res.ok) {
            setError(res.error);
            // The input was disabled while sending; give focus back once it's enabled again.
            setTimeout(() => input.current?.focus());
            return;
          }
          setText('');
          const href = dmHref(ws, res.agentId);
          notifyPanelNav(href);
          router.push(href);
        });
      }}
      className={`inset-x-4 z-20 mx-auto max-w-md ${cards ? 'fixed sm:absolute bottom-[calc(1rem+env(safe-area-inset-bottom))]' : 'absolute bottom-16'}`}
    >
      <label htmlFor="ask-parly" className="sr-only">Ask Parly</label>
      <div className="flex items-center gap-1 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-1 shadow-[0_4px_14px_rgba(23,22,28,0.06)] focus-within:ring-2 focus-within:ring-[var(--accent)]">
        <input
          ref={input}
          id="ask-parly"
          value={text}
          onChange={(e) => setText(e.target.value)}
          disabled={pending}
          aria-describedby={error ? 'ask-parly-error' : undefined}
          aria-invalid={error ? true : undefined}
          placeholder="Ask Parly…"
          autoComplete="off"
          className="min-w-0 flex-1 bg-transparent px-2.5 py-1.5 text-base outline-none placeholder:text-[var(--muted)] sm:text-sm"
        />
        <button type="submit" disabled={pending || !text.trim()} className="shrink-0 cursor-pointer rounded-[9px] bg-[var(--accent)] px-3 py-1.5 text-sm text-[var(--accent-fg)] disabled:cursor-default disabled:opacity-50">
          {pending ? 'Sending…' : 'Ask'}
        </button>
      </div>
      {error && <p id="ask-parly-error" role="alert" className="mt-1 rounded-lg bg-[var(--bad-bg)] px-3 py-2 text-sm text-[var(--bad-fg)]">{error}</p>}
    </form>
  );
}
