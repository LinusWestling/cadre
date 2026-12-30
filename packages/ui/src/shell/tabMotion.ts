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

/** Moving the workspace exposes wallpaper at its edges. Animate only the tab indicator. */
export function useTabMotion(tab: TabId | null) {
  const body = useRef<HTMLDivElement>(null);
  const selected = useRef<TabId | null>(null);
  // TopBar changes selection immediately, even while a checkout is resolving.
  useLayoutEffect(() => {
    const from = selected.current;
    selected.current = tab;
    const el = body.current;
    if (!from || !tab || from === tab || !el || reducedMotion()) return;
    const buttons = el.parentElement?.querySelectorAll<HTMLButtonElement>('.top .tabs > button');
    const old = buttons?.[TABS.indexOf(from)];
    const next = buttons?.[TABS.indexOf(tab)];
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

  return body;
}
