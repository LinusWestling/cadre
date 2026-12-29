import { type RefObject, useCallback, useLayoutEffect, useRef, useState } from 'react';
import { type Origin, reducedMotion, settle } from '../../design/motion.ts';
import type { useStickToBottom } from './useStickToBottom.ts';

export function orbit(seed: Origin, core: Origin) {
  const dx = seed.left + seed.width / 2 - core.left - core.width / 2;
  const dy = seed.top + seed.height / 2 - core.top - core.height / 2;
  return `translate(${dx}px,${dy}px) scale(${seed.width / core.width}) rotate(-52deg)`;
}

// Unlike SVG, an already painted bitmap doesn't inherit token changes.
export function watchMapTheme(root: HTMLElement, refresh: () => void) {
  const observer = new MutationObserver(refresh);
  observer.observe(root, {
    attributes: true,
    attributeFilter: ['data-theme', 'data-skin', 'data-base', 'data-accent', 'style'],
  });
  return observer;
}

// A cloned canvas is blank. On reversal replace the full bitmap, including
// transparent pixels where the previous pose used to be.
export function copyOrb(orb: HTMLCanvasElement, flight: HTMLCanvasElement) {
  const context = flight.getContext('2d');
  if (!context) return;
  context.clearRect(0, 0, flight.width, flight.height);
  context.drawImage(orb, 0, 0);
}

// Measure at rest, before starting the shared flight. Both panes have final
// layout throughout. On quick reversals play the same animations backwards.
export function useMapMotion(root: RefObject<HTMLDivElement | null>, open: boolean, available: boolean) {
  const active = useRef<Animation[]>([]);
  const previous = useRef(false);
  const seen = useRef(false);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const finish = () => {
      el.classList.remove('am-moving');
      el.querySelector('.am-flight')?.remove();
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
    const seed = el.querySelector('.am-seed')?.getBoundingClientRect();
    const orb = el.querySelector<HTMLCanvasElement>('.am-core');
    const core = orb?.getBoundingClientRect();
    if (!seed?.width || !orb?.animate || !core?.width) return;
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
    // A scrollable graph clips the orb at the graph edge. Transfer the
    // illustration only, leaving both scroll containers at their own offsets.
    const scene = el.getBoundingClientRect();
    const flight = orb.cloneNode(false) as HTMLCanvasElement;
    copyOrb(orb, flight);
    flight.setAttribute('class', 'am-flight');
    Object.assign(flight.style, {
      left: `${core.left - scene.left}px`,
      top: `${core.top - scene.top}px`,
      width: `${core.width}px`,
      height: `${core.height}px`,
    });
    el.append(flight);
    play(flight, [
      { transform: orbit(seed, core), easing: settle },
      { transform: 'none', offset: 0.94 },
      { transform: 'none' },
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

// Use layout offsets so an in-progress transform never distorts a connector.
export function useWires(ids: string, selected: string) {
  const graph = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: redraw when branches change
  useLayoutEffect(() => {
    const el = graph.current;
    const lead = el?.querySelector<HTMLElement>('.am-lead');
    if (!el || !lead) return;
    const draw = () => {
      const nodes = el.querySelectorAll<HTMLElement>('.am-node');
      const stack = el.querySelector<HTMLElement>('.am-stack');
      if (!stack) return;
      const compact = stack.offsetTop >= lead.offsetTop + lead.offsetHeight;
      const x = lead.offsetLeft + (compact ? 29 : lead.offsetWidth * 0.97);
      const y = lead.offsetTop + lead.offsetHeight * (compact ? 1 : 0.5);
      el.querySelectorAll('.am-wire').forEach((wire, i) => {
        const node = nodes[i];
        if (!node) return;
        const tx = stack.offsetLeft,
          ty = stack.offsetTop + node.offsetTop + node.offsetHeight / 2;
        const mid = (tx + x) / 2;
        const d = compact
          ? `M${x} ${y} V${ty - 18} Q${x} ${ty} ${tx} ${ty}`
          : `M${x} ${y} C${mid} ${y} ${mid} ${ty} ${tx} ${ty}`;
        wire.setAttribute('d', d);
        wire.nextElementSibling?.setAttribute('d', d);
      });
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(el);
    observer.observe(lead);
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
