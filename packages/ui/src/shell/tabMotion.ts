import { useLayoutEffect, useRef } from 'react';
import { reducedMotion, settle } from '../design/motion.ts';
import type { TabId } from '../state/app.tsx';

export const TABS = ['agent', 'review', 'preview'] as const;

export function tabDirection(from: TabId | null, to: TabId | null) {
  return from && to ? Math.sign(TABS.indexOf(to) - TABS.indexOf(from)) : 0;
}

/** Animate the mounted destination. No snapshot or delayed tab handoff. */
export function useTabMotion(tab: TabId | null, pending: boolean) {
  const body = useRef<HTMLDivElement>(null);
  const previous = useRef<TabId | null>(null);
  useLayoutEffect(() => {
    // A worktree lookup temporarily hides both panels. Wait for the real destination.
    if (pending && tab) return;
    const from = previous.current;
    previous.current = tab;
    const direction = tabDirection(from, tab);
    const el = body.current;
    if (!direction || !el?.animate || reducedMotion()) return;
    const timing = { duration: 220, easing: settle };
    const panel = el.animate(
      [
        { opacity: 0.45, transform: `translateX(${direction * 16}px)` },
        { opacity: 1, transform: 'none' },
      ],
      timing,
    );
    const buttons = el.parentElement?.querySelectorAll<HTMLButtonElement>('.top .tabs > button');
    const old = from && buttons?.[TABS.indexOf(from)];
    const next = tab && buttons?.[TABS.indexOf(tab)];
    const indicator =
      old && next?.offsetWidth
        ? next.animate(
            [
              {
                transform: `translateX(${old.offsetLeft - next.offsetLeft}px) scaleX(${old.offsetWidth / next.offsetWidth})`,
              },
              { transform: 'none' },
            ],
            { ...timing, pseudoElement: '::before' },
          )
        : undefined;
    return () => {
      indicator?.cancel();
      panel.cancel();
    };
  }, [tab, pending]);
  return body;
}
