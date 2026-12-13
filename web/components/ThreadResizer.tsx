'use client';

import { useEffect, useRef } from 'react';

const KEY = 'parly:thread-w';
const MIN = 360;
const MAIN_MIN = 420; // the main column keeps at least this much

// Width lives in a CSS var on <html>, so the thread asides pick it up with no re-render. Their CSS also caps it at
// row − 420px, so a width saved on a wider window can't squeeze the main column.
function apply(w: number | null) {
  const s = document.documentElement.style;
  if (w === null) s.removeProperty('--thread-w');
  else s.setProperty('--thread-w', `${w}px`);
}

/** Desktop drag handle on the thread pane's left edge. Double-click resets to the default width. */
export function ThreadResizer() {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const saved = Number(localStorage.getItem(KEY));
    if (saved >= MIN) apply(saved);
  }, []);

  const clamp = (w: number) => {
    const row = ref.current?.parentElement?.getBoundingClientRect().width ?? window.innerWidth;
    return Math.round(Math.max(MIN, Math.min(w, row - MAIN_MIN)));
  };
  const save = (w: number) => localStorage.setItem(KEY, String(w));
  const set = (w: number) => {
    const c = clamp(w);
    apply(c);
    return c;
  };
  const current = () => ref.current?.nextElementSibling?.getBoundingClientRect().width ?? MIN;

  return (
    <div
      ref={ref}
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize thread"
      title="Drag to resize, double-click to reset"
      tabIndex={0}
      className="relative z-20 -mr-1 hidden w-1 shrink-0 cursor-col-resize touch-none hover:bg-[var(--accent)] focus-visible:bg-[var(--accent)] lg:block"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const el = e.currentTarget;
        el.setPointerCapture(e.pointerId);
        const right = el.parentElement!.getBoundingClientRect().right;
        let last: number | null = null;
        const move = (ev: PointerEvent) => (last = set(right - ev.clientX));
        const up = () => {
          if (last !== null) save(last);
          el.removeEventListener('pointermove', move);
          el.removeEventListener('pointerup', up);
          el.removeEventListener('pointercancel', up);
        };
        el.addEventListener('pointermove', move);
        el.addEventListener('pointerup', up);
        el.addEventListener('pointercancel', up);
      }}
      onDoubleClick={() => {
        apply(null);
        localStorage.removeItem(KEY);
      }}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft') save(set(current() + 24));
        else if (e.key === 'ArrowRight') save(set(current() - 24));
        else return;
        e.preventDefault();
      }}
    />
  );
}
