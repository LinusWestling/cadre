import { useLayoutEffect, useRef } from 'react';
import { reducedMotion, settle } from '../design/motion.ts';
import type { TabId } from '../state/app.tsx';

export const TABS = ['agent', 'plan', 'review', 'preview'] as const;

export function visitedTabs(visited: ReadonlySet<string>, tab: TabId, split: boolean) {
  if (visited.has(tab) && (!split || visited.has('preview'))) return visited;
  const next = new Set(visited).add(tab);
  if (split) next.add('preview');
  return next;
}

export function tabDirection(from: TabId | null, to: TabId | null) {
  return from && to ? Math.sign(TABS.indexOf(to) - TABS.indexOf(from)) : 0;
}

/** Animate the mounted destination. No snapshot or delayed tab handoff. */
export function useTabMotion(tab: TabId | null, pending: boolean) {
  const body = useRef<HTMLDivElement>(null);
  const selected = useRef<TabId | null>(null);
  const displayed = useRef<TabId | null>(null);
  // TopBar changes selection immediately, even while a checkout is resolving.
  useLayoutEffect(() => {
    const from = selected.current;
    selected.current = tab;
    const el = body.current;
    if (!tabDirection(from, tab) || !el?.animate || reducedMotion()) return;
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
            { duration: 220, easing: settle, pseudoElement: '::before' },
          )
        : undefined;
    return () => indicator?.cancel();
  }, [tab]);

  useLayoutEffect(() => {
    if (pending && tab) return;
    const direction = tabDirection(displayed.current, tab);
    displayed.current = tab;
    const el = body.current;
    if (!direction || !el?.animate || reducedMotion()) return;
    // Opacity on this ancestor cuts the panels' backdrop blur off from the wallpaper.
    const panel = el.animate([{ transform: `translateX(${direction * 16}px)` }, { transform: 'none' }], {
      duration: 220,
      easing: settle,
    });
    return () => panel.cancel();
  }, [tab, pending]);
  return body;
}
