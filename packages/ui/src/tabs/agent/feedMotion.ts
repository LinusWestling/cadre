import { type RefObject, type UIEvent, useLayoutEffect, useRef } from 'react';
import { reducedMotion, settle } from '../../design/motion.ts';

type Frame<T> = { rows: Map<T, number>; scroll: number; height: number };

/** A capped feed can prepend a row and drop the last one without changing height.
 * Follow a surviving visible row, not the height of the whole list. */
export function feedShift<T>(before: Frame<T>, after: Frame<T>) {
  let fallback = 0;
  for (const [row, top] of before.rows) {
    const next = after.rows.get(row);
    if (next === undefined) continue;
    const y = top - before.scroll;
    if (y >= before.height) break;
    fallback = y - (next - after.scroll);
    if (y >= 0) break;
  }
  return fallback;
}

// The first snapshot of a branch can land long after the lead. It is history.
// React preserves the row node on token updates and tool completion.
export function isArrival(at: string, last: string | undefined, request: boolean) {
  return request || (last !== undefined && at >= last);
}

function markNew(row: HTMLElement, reduce: boolean) {
  const badge = row.querySelector('.am-new');
  badge?.animate?.([{ opacity: 1 }, { opacity: 1, offset: reduce ? 1 : 0.85 }, { opacity: 0 }], {
    duration: 2400,
  });
  if (reduce) return;
  row.animate?.(
    [
      { opacity: 0.25, transform: 'translateY(6px)' },
      { opacity: 1, transform: 'none' },
    ],
    {
      duration: 210,
      easing: settle,
    },
  );
  row
    .querySelector('.am-avatar')
    ?.animate?.([{ borderColor: 'var(--ink)' }, { borderColor: 'var(--ink)', offset: 0.55 }, {}], {
      duration: 1500,
    });
}

// The newest entry is at the top. The real scrollbar is already at its destination.
// The clipped inner list carries the visual offset, never the scroller or its controls.
export function useFeedMotion(
  pinned: {
    scroller: RefObject<HTMLDivElement | null>;
    following: boolean;
    onScroll: (event: UIEvent<HTMLDivElement>) => void;
  },
  active: boolean,
) {
  const previous = useRef<(Frame<HTMLElement> & { size: number }) | undefined>(undefined);
  const motion = useRef<Animation | undefined>(undefined);
  const flow = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const list = flow.current;
    const el = pinned.scroller.current;
    if (!list || !el) return;
    const before = previous.current;
    if (!active || !el.clientHeight) {
      previous.current = undefined;
      motion.current?.cancel();
      return;
    }
    const entries = list.querySelectorAll<HTMLElement>('.am-entry');
    const size = list.offsetHeight;
    const height = el.clientHeight;
    if (!pinned.following) motion.current?.cancel();
    // Streaming tokens usually change neither the row identities nor the layout.
    if (
      before &&
      before.size === size &&
      before.height === height &&
      before.rows.size === entries.length &&
      Array.from(before.rows.keys()).every((row, i) => row === entries[i])
    ) {
      before.scroll = el.scrollTop;
      return;
    }
    const top = list.getBoundingClientRect().top;
    const rows = new Map(Array.from(entries, (row) => [row, row.getBoundingClientRect().top - top] as const));
    const after = { rows, scroll: el.scrollTop, height, size };
    previous.current = after;
    if (!before || before.height !== after.height) {
      motion.current?.cancel();
      return;
    }
    const shift = feedShift(before, after);
    if (!pinned.following) {
      if (Math.abs(shift) >= 0.5) el.scrollTop -= shift;
      after.scroll = el.scrollTop;
    }
    // Keep badges active while reading history, without moving any rows.
    const reduce = !pinned.following || reducedMotion();
    if (reduce) motion.current?.cancel();
    if (Math.abs(shift) >= 0.5 && !reduce && list.animate) {
      const current =
        motion.current?.playState === 'running'
          ? new DOMMatrixReadOnly(getComputedStyle(list).transform).m42
          : 0;
      motion.current?.cancel();
      const distance = Math.min(240, after.height * 0.7);
      const from = Math.max(-distance, Math.min(distance, current + shift));
      motion.current = list.animate([{ transform: `translateY(${from}px)` }, { transform: 'none' }], {
        duration: 240,
        easing: settle,
      });
    }
    const latest = new Map<string, string>();
    for (const row of before.rows.keys()) {
      if (row.dataset.at && !latest.has(row.dataset.owner!)) latest.set(row.dataset.owner!, row.dataset.at);
    }
    for (const row of rows.keys()) {
      if (before.rows.has(row) || row.dataset.send) continue;
      if (isArrival(row.dataset.at ?? '', latest.get(row.dataset.owner!), !!row.dataset.ask))
        markNew(row, reduce);
    }
  });
  useLayoutEffect(() => () => motion.current?.cancel(), []);
  return {
    flow,
    cancel: () => motion.current?.cancel(),
    onScroll: (event: Parameters<typeof pinned.onScroll>[0]) => {
      if (previous.current) previous.current.scroll = event.currentTarget.scrollTop;
      pinned.onScroll(event);
    },
  };
}
