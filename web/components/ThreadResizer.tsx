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
  const endDrag = useRef<(() => void) | null>(null);

  // If the pane unmounts mid-drag, lostpointercapture never reaches the handle, so clean up here.
  useEffect(() => () => endDrag.current?.(), []);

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
      // A 4px line with a 16px invisible grab zone (::before), leaning right off the main column's scrollbar; data-dragging keeps it lit mid-drag.
      className="relative z-20 -mr-1 hidden w-1 shrink-0 cursor-col-resize touch-none before:absolute before:inset-y-0 before:-right-2.5 before:-left-0.5 hover:bg-[var(--accent)] focus-visible:bg-[var(--accent)] data-[dragging]:bg-[var(--accent)] lg:block"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const el = e.currentTarget;
        el.setPointerCapture(e.pointerId);
        el.dataset.dragging = '';
        // Keep the resize cursor and block text selection even when the pointer leaves the 4px handle.
        const body = document.body.style;
        body.cursor = 'col-resize';
        body.userSelect = 'none';
        const right = el.parentElement!.getBoundingClientRect().right;
        // Keep the grab point under the cursor instead of snapping the edge to it on the first move.
        const offset = right - e.clientX - current();
        let last: number | null = null;
        let x = 0;
        let frame = 0;
        // One width update per frame: each one restyles <html> and reflows both columns.
        const move = (ev: PointerEvent) => {
          x = ev.clientX;
          frame ||= requestAnimationFrame(() => {
            frame = 0;
            last = set(right - x - offset);
          });
        };
        const up = () => {
          if (frame) {
            cancelAnimationFrame(frame);
            last = set(right - x - offset);
          }
          if (last !== null) save(last);
          delete el.dataset.dragging;
          body.cursor = '';
          body.userSelect = '';
          el.removeEventListener('pointermove', move);
          el.removeEventListener('lostpointercapture', up);
          endDrag.current = null;
        };
        endDrag.current = up;
        el.addEventListener('pointermove', move);
        // Fires after pointerup and pointercancel, and if capture is lost any other way, so cleanup always runs.
        el.addEventListener('lostpointercapture', up);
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
