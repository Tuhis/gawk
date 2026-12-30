import { useSyncExternalStore } from 'react';

/** The portal's phone breakpoint: the R70 bottom-bar pattern applies below it. */
export const NARROW_QUERY = '(max-width: 720px)';

function query(): MediaQueryList | null {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(NARROW_QUERY) : null;
}

function subscribe(cb: () => void) {
  const mq = query();
  if (!mq) return () => undefined;
  mq.addEventListener('change', cb);
  return () => mq.removeEventListener('change', cb);
}

/**
 * True under 720 px. The stylesheet already moves the decision panel to the
 * bottom of the screen there; this is what lets a component show one step's
 * buttons at a time in that bar, rather than everything at once.
 */
export function useNarrow(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => query()?.matches ?? false,
    () => false,
  );
}
