/** Same-document View Transitions for channel↔thread, skipped under prefers-reduced-motion. */

export function prefersReducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Pure gate used by runViewTransition (and the check). */
export function canStartViewTransition(opts: { reduceMotion: boolean; hasApi: boolean }): boolean {
  return !opts.reduceMotion && opts.hasApi;
}

/** Run `update` inside a view transition when supported and motion is allowed; otherwise sync. */
export function runViewTransition(update: () => void): void {
  const hasApi = typeof document !== 'undefined' && typeof document.startViewTransition === 'function';
  if (!canStartViewTransition({ reduceMotion: prefersReducedMotion(), hasApi })) {
    update();
    return;
  }
  document.startViewTransition(update);
}
