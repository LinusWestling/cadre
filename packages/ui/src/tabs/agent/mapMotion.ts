import { type RefObject, useCallback, useLayoutEffect, useRef, useState } from 'react';
import { reducedMotion, settle } from '../../design/motion.ts';
import type { useStickToBottom } from './useStickToBottom.ts';

export { observeTheme as watchMapTheme } from '../../state/theme.ts';

// Both panes keep their layout so quick reversals can play the same animations backwards.
export function useMapMotion(root: RefObject<HTMLDivElement | null>, open: boolean, available: boolean) {
  const active = useRef<Animation[]>([]);
  const previous = useRef(false);
  const seen = useRef(false);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const finish = () => {
      el.classList.remove('am-moving');
      for (const a of active.current) {
        a.onfinish = null;
        a.cancel();
      }
      active.current = [];
    };
    const changed = previous.current !== open;
    previous.current = open;
    if (!changed || !available || reducedMotion() || !document.documentElement.hasAttribute('data-pointer')) {
      finish();
      return;
    }
    if (active.current.length) {
      el.classList.add('am-moving');
      for (const a of active.current) a.reverse();
      return;
    }
    const orb = el.querySelector('.am-core');
    if (!orb?.animate) return;
    const quick = seen.current;
    seen.current = true;
    const duration = quick ? 320 : 600;
    el.classList.add('am-moving');
    const play = (node: Element, frames: Keyframe[]) => {
      const first = frames[0];
      if (first?.offset) frames.unshift({ ...first, offset: 0 });
      const a = node.animate(frames, { duration, direction: open ? 'normal' : 'reverse', fill: 'both' });
      active.current.push(a);
    };
    play(orb, [
      { opacity: 0, transform: 'scale(0.75) rotate(-52deg)', easing: settle },
      { opacity: 1, transform: 'none' },
    ]);
    const pane = el.querySelector('.am-thread');
    if (pane)
      play(pane, [
        { opacity: 1, transform: 'none' },
        { opacity: 0, transform: 'translateY(-14px)', offset: 0.38 },
        { opacity: 0 },
      ]);
    for (const selector of [
      '.am-brief',
      '.am-caption',
      '.am-count',
      '.am-feed',
      '.am-node',
      '.am-wire',
      '.am-paper',
    ]) {
      el.querySelectorAll(selector).forEach((node, i) => {
        if (i >= 10) return;
        const start = quick ? 0.07 : Math.min(0.4, 0.1 + i * 0.09);
        if (selector === '.am-wire') {
          play(node, [
            { strokeDashoffset: 1, offset: start, easing: settle },
            { strokeDashoffset: 0, offset: 1 },
          ]);
        } else {
          const shift = selector === '.am-feed' || selector === '.am-node';
          play(node, [
            {
              opacity: 0,
              transform: shift
                ? `translateX(${(selector === '.am-node' ? -1 : 1) * (quick ? 10 : 48)}px) scale(${selector === '.am-node' ? 0.89 : 1})`
                : 'none',
              offset: start,
              easing: settle,
            },
            { opacity: 1, transform: 'none', offset: selector === '.am-paper' ? 0.45 : 1 },
          ]);
        }
      });
    }
    const first = active.current[0];
    if (first) first.onfinish = finish;
  }, [root, open, available]);
  useLayoutEffect(
    () => () => {
      for (const a of active.current) {
        a.onfinish = null;
        a.cancel();
      }
      active.current = [];
    },
    [],
  );
}

// Both levels use the graph's layout offsets so an in-progress transform never distorts a connector.
type Layout = Pick<HTMLElement, 'offsetLeft' | 'offsetTop' | 'offsetWidth' | 'offsetHeight'>;
export function wirePath(source: Layout, node: Layout, fromLead: boolean) {
  const tx = node.offsetLeft;
  const ty = node.offsetTop + node.offsetHeight / 2;
  const compact = tx < source.offsetLeft + source.offsetWidth;
  const x = source.offsetLeft + (compact ? (fromLead ? 29 : 20) : source.offsetWidth * (fromLead ? 0.97 : 1));
  const y = source.offsetTop + source.offsetHeight * (compact ? 1 : 0.5);
  const mid = (tx + x) / 2;
  return compact
    ? `M${x} ${y} V${ty - 18} Q${x} ${ty} ${tx} ${ty}`
    : `M${x} ${y} C${mid} ${y} ${mid} ${ty} ${tx} ${ty}`;
}

export function useWires(ids: string, selected: string) {
  const graph = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: redraw when branches change
  useLayoutEffect(() => {
    const el = graph.current;
    const lead = el?.querySelector<HTMLElement>('.am-lead');
    if (!el || !lead) return;
    const nodes = new Map(
      Array.from(el.querySelectorAll<HTMLElement>('[data-agent]'), (node) => [node.dataset.agent, node]),
    );
    const signals = el.querySelectorAll<SVGPathElement>('.am-signal');
    const draw = () => {
      signals.forEach((signal) => {
        const node = nodes.get(signal.dataset.signal);
        const source = nodes.get(node?.dataset.parent);
        if (!node || !source) return;
        const d = wirePath(source, node, source === lead);
        signal.previousElementSibling?.setAttribute('d', d);
        signal.setAttribute('d', d);
      });
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(el);
    for (const node of nodes.values()) observer.observe(node);
    return () => observer.disconnect();
  }, [ids]);
  useLayoutEffect(() => {
    const el = graph.current;
    if (!el || !selected) return;
    const target = el.querySelector<HTMLElement>(`[data-agent="${CSS.escape(selected)}"]`);
    target?.scrollIntoView({ block: 'nearest' });
    const pulse = el.querySelector(`.am-signal[data-signal="${CSS.escape(selected)}"]`);
    if (!reducedMotion() && pulse?.animate) {
      const a = pulse.animate(
        [
          { strokeDashoffset: 0.13, opacity: 1 },
          { strokeDashoffset: -1, opacity: 1 },
        ],
        { duration: 420, easing: 'ease-in-out' },
      );
      return () => a.cancel();
    }
  }, [selected]);
  return graph;
}

// A child chat consumes its initial target once, after its transcript loads.
// A lead event returns to the mounted chat, preserving independent scroll.
export function useMapJump(
  idOfLead: string,
  initialItem: string | undefined,
  onMapOpen: (id: string, item?: string) => void,
  map: { chat: () => void; active: boolean },
  pinned: ReturnType<typeof useStickToBottom>,
  loaded: boolean,
) {
  const [target, jump] = useState(initialItem);
  const returnToChat = map.chat;
  const pin = pinned.pin;
  const openActivity = useCallback(
    (id: string, item?: string) => {
      if (id !== idOfLead) return onMapOpen(id, item);
      if (!item) pin();
      jump(item);
      returnToChat();
    },
    [idOfLead, onMapOpen, returnToChat, pin],
  );
  useLayoutEffect(() => {
    if (!loaded || !target || map.active) return;
    const scroller = pinned.scroller.current;
    const el =
      scroller?.querySelector<HTMLElement>(`[data-user-item-id="${CSS.escape(target)}"]`) ??
      scroller?.querySelector<HTMLElement>('[data-map-target]')?.nextElementSibling;
    if (el) pinned.reveal(el);
    jump(undefined);
  }, [loaded, target, map.active, pinned]);
  return { target, openActivity };
}
