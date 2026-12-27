import { useCallback, useLayoutEffect, useRef } from 'react';

export type Origin = Pick<DOMRectReadOnly, 'left' | 'top' | 'width' | 'height'>;
export const settle = 'cubic-bezier(.2,.8,.2,1)';

/** Sample the input modality once. Subsequent clicks must not replay entrances. */
export function markPointerOpen(node: HTMLElement | null) {
  if (!node || reducedMotion() || !document.documentElement.hasAttribute('data-pointer')) return;
  const trigger = node.previousElementSibling;
  if (!trigger?.matches('button,[role="button"]') || !node.animate) {
    node.classList.add('pointer-open');
    return;
  }
  const frames = revealFrames(trigger.getBoundingClientRect(), node.getBoundingClientRect());
  if (!frames.length) return;
  const motion = node.animate(frames, { duration: 245, easing: settle });
  return () => motion.cancel();
}

export function reducedMotion() {
  return typeof window === 'undefined' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

/** No snapshots of a workspace. Reveal the real surface at its final layout size. */
export function revealFrames(from: Origin, to: Origin) {
  const x = from.left + from.width / 2 - to.left - to.width / 2;
  const y = from.top + from.height / 2 - to.top - to.height / 2;
  const inset = (small: number, large: number) => Math.max(0, (large - small) / 2);
  if (!to.width || !to.height || !from.width || !from.height) return [];
  return [
    {
      transform: `translate(${x}px,${y}px)`,
      clipPath: `inset(${inset(from.height, to.height)}px ${inset(from.width, to.width)}px round 16px)`,
      opacity: 0.55,
    },
    { transform: 'translate(0,0)', clipPath: 'inset(0px 0px round 0px)', opacity: 1 },
  ];
}

export function useReveal(origin: Origin | null | undefined, duration = 380) {
  const consumed = useRef<Origin | null>(null);
  return useCallback(
    (el: HTMLElement | null) => {
      if (!el || !origin || consumed.current === origin || reducedMotion() || !el.animate) return;
      const frames = revealFrames(origin, el.getBoundingClientRect());
      if (!frames.length) return;
      const motion = el.animate(frames, { duration, easing: settle });
      motion.onfinish = () => {
        consumed.current = origin;
      };
      return () => {
        motion.onfinish = null;
        motion.cancel();
      };
    },
    [origin, duration],
  );
}

/** Measure only the explicitly folded group. Search, auto-reveals and bulk folds stay instant. */
export function useFoldMotion(folded: boolean) {
  const node = useRef<HTMLDivElement>(null);
  const height = useRef<number | null>(null);
  const prepare = (event: { detail: number }) => {
    if (event.detail && !reducedMotion() && node.current)
      height.current = node.current.getBoundingClientRect().height;
  };
  useLayoutEffect(() => {
    const el = node.current;
    const before = height.current;
    height.current = null;
    if (!el || before === null || !el.animate) return;
    const after = el.getBoundingClientRect().height;
    if (Math.abs(after - before) > 480 || before === after) return;
    const effect = el.animate(
      [
        { height: `${before}px`, overflow: 'clip' },
        { height: `${after}px`, overflow: 'clip' },
      ],
      { duration: folded ? 165 : 240, easing: settle },
    );
    return () => effect.cancel();
  }, [folded]);
  return { node, prepare };
}
