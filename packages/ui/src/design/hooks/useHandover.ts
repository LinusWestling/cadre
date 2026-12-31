import { useCallback, useEffect, useInsertionEffect, useLayoutEffect, useRef, useState } from 'react';

export interface Held<T> {
  key: string;
  value: T;
}

/**
 * A successor with nothing to show takes over anyway after this long, with whatever it says about loading. Long:
 * on a busy computer an answer can take over a second, and an empty pane then flashes the wallpaper.
 */
export const HANDOVER_MS = 3000;

/** What is on screen after `next` was asked for: still the old view, unless there is nothing to wait for. */
export function heldAfter<T>(held: Held<T>, next: Held<T>, waits: boolean): Held<T> {
  if (held.key === next.key ? held.value === next.value : waits) return held;
  return next;
}

/**
 * Keep a pane's current content until what replaces it is ready, so the pane is never empty in between: on a
 * glass skin an empty pane shows the wallpaper. Render `shown`, and `value` too while they differ (hidden, with
 * `data-incoming` on its `PaneContent`). Call `ready(key)` once the newcomer has painted something to see.
 */
export function useHandover<T>(value: T, key: string, waits: boolean) {
  const next = { key, value };
  const [held, setHeld] = useState<Held<T>>(next);
  const now = heldAfter(held, next, waits);
  // During render: a view with nothing to wait for must not appear one frame late.
  if (now !== held) setHeld(now);
  const latest = useRef(next);
  // Before every layout effect: a newcomer that is ready as it mounts reports from its own, ahead of this one's.
  useInsertionEffect(() => {
    latest.current = next;
  });
  const ready = useCallback((of: string) => {
    // A newcomer that was itself replaced has no say any more.
    if (latest.current.key === of) setHeld(latest.current);
  }, []);
  const waiting = now.key !== key;
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => ready(key), HANDOVER_MS);
    return () => clearTimeout(timer);
  }, [waiting, key, ready]);
  return { shown: now.value, ready };
}

/** Report once `done`, before the browser paints it. */
export function useReady(onReady: () => void, done: boolean) {
  useLayoutEffect(() => {
    if (done) onReady();
  }, [done, onReady]);
}
