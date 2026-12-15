import { useEffect, useRef, useState } from 'react';
import { useMedia } from './hooks/useMedia.ts';
import { type OrbDot, type OrbShape, orbBetween, orbFrame, orbMoves } from './orb.ts';

const MORPH_MS = 420;
/** Enough for dots this small, and half the work of every frame. */
const FRAME_MS = 1000 / 30;

/**
 * A little ball of dots that shows what an agent is doing (idea: the AI orbs on 21st.dev; shapes and code are
 * our own). It takes the place of a running lamp, never beside one, and moves only while work goes on.
 * Decorative: say the state in text too. The colour is the text colour.
 */
export function Orb({ shape, className }: { shape: OrbShape; className?: string }) {
  const svg = useRef<SVGSVGElement>(null);
  // Only the first frame is React's; after that the dots are moved directly.
  const [first] = useState(() => orbFrame(shape, 0));
  const shown = useRef<OrbDot[]>(first);
  const drawn = useRef(shape);
  const still = useMedia('(prefers-reduced-motion: reduce)');

  useEffect(() => {
    const dots = svg.current?.children;
    if (!dots) return;
    const draw = (frame: OrbDot[]) => {
      shown.current = frame;
      frame.forEach((d, i) => {
        const el = dots[i];
        el?.setAttribute('cx', d.x.toFixed(3));
        el?.setAttribute('cy', d.y.toFixed(3));
        el?.setAttribute('r', d.r.toFixed(3));
        el?.setAttribute('opacity', d.a.toFixed(2));
      });
    };
    const changed = drawn.current !== shape;
    drawn.current = shape;
    if (still || (!changed && !orbMoves(shape))) {
      draw(orbFrame(shape, 0));
      return;
    }
    const from = shown.current;
    const start = performance.now();
    let last = 0;
    let raf = requestAnimationFrame(function tick(now) {
      const ms = Math.max(0, now - start);
      const ended = ms >= MORPH_MS;
      // A shape at rest needs its last frame; a moving one keeps to the frame limit.
      if (now - last >= FRAME_MS - 2 || (ended && !orbMoves(shape))) {
        last = now;
        const to = orbFrame(shape, ms / 1000);
        draw(ended ? to : orbBetween(from, to, ms / MORPH_MS));
      }
      if (!ended || orbMoves(shape)) raf = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(raf);
  }, [shape, still]);

  return (
    <svg
      ref={svg}
      className={className ? `orb ${className}` : 'orb'}
      viewBox="-1.05 -1.05 2.1 2.1"
      data-shape={shape}
      aria-hidden="true"
    >
      {first.map((d, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a fixed set of dots
        <circle key={i} cx={d.x} cy={d.y} r={d.r} opacity={d.a} />
      ))}
    </svg>
  );
}
