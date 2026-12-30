import { memo, useLayoutEffect, useRef } from 'react';
import { type Activity, moving } from './mapActivity.ts';
import { watchMapTheme } from './mapMotion.ts';
import { paint } from './mapPaint.ts';
import { blend, type Dot, positions } from './mapParticles.ts';

type Props = { active: boolean; state: Activity; branch?: string };
export const Art = memo(function Art({ active, state, branch }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const change = useRef<((s: Activity) => void) | undefined>(undefined);
  useLayoutEffect(() => {
    const canvas = ref.current;
    if (!active || !canvas) return;
    const c = canvas.getContext('2d');
    if (!c) return;
    const scene = canvas.closest('.am-scene');
    const signal = branch ? scene?.querySelector(`[data-signal="${CSS.escape(branch)}"]`) : null;
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const big = !branch;
    // Different phases prevent siblings doing the same work from moving in lockstep.
    let t = branch ? Array.from(branch).reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) % 997, 0) / 157 : 0;
    let visible = big,
      frame = 0,
      last = 0;
    let state: Activity | undefined, points: Dot[] | undefined;
    let transition: { from: Dot[]; elapsed: number; duration: number } | undefined;
    let first = true;
    function stop() {
      if (frame) cancelAnimationFrame(frame);
      frame = last = 0;
      signal?.setAttribute('opacity', '0');
    }
    const draw = (now: number) => {
      frame = 0;
      if (!state || !visible || document.hidden) return;
      const dt = last ? Math.min((now - last) / 1000, 0.065) : 0;
      // Bound drawing on high refresh rate displays.
      if (last && dt < 1 / 65) {
        frame = requestAnimationFrame(draw);
        return;
      }
      last = now;
      const live = moving(state) && !motion.matches;
      if (live) t += dt;
      if (transition) transition.elapsed += dt;
      const u = transition ? Math.min(1, transition.elapsed / transition.duration) : 1;
      const target = positions(big, state, t);
      points = transition ? blend(transition.from, target, u, big, state) : target;
      paint(c, points, state, t, u, big);
      if (signal) {
        const returning = state === 'Done' || state === 'Needs you';
        const progress = returning ? Math.min(1, u * 1.35) : (t * 0.51) % 1;
        const strength = live || (returning && u < 1) ? Math.min(1, Math.sin(progress * Math.PI) * 3) : 0;
        signal.setAttribute('stroke-dashoffset', String(progress - 1));
        signal.setAttribute('opacity', String(strength));
      }
      if (u === 1) transition = undefined;
      if (live || transition) frame = requestAnimationFrame(draw);
      else last = 0;
    };
    const refresh = () => {
      stop();
      if (!visible || document.hidden || motion.matches) transition = undefined;
      if (!visible || document.hidden) return;
      c.fillStyle = c.strokeStyle = getComputedStyle(canvas).color;
      draw(performance.now());
    };
    change.current = (next) => {
      if (next === state) return;
      // Reversals start at the actual last frame, even during a previous morph.
      if (points && visible && !motion.matches && !document.hidden) {
        transition = { from: points, elapsed: 0, duration: next === 'Stopping' ? 0.41 : first ? 0.76 : 0.46 };
        first = false;
      }
      state = next;
      refresh();
    };
    const viewport = new IntersectionObserver(([entry]) => {
      visible = !!entry?.isIntersecting;
      refresh();
    });
    viewport.observe(canvas);
    const theme = watchMapTheme(document.documentElement, refresh);
    motion.addEventListener('change', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      stop();
      change.current = undefined;
      viewport.disconnect();
      theme.disconnect();
      motion.removeEventListener('change', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [active, branch]);
  useLayoutEffect(() => {
    if (active) change.current?.(state);
  });
  return (
    <canvas
      aria-hidden="true"
      tabIndex={-1}
      ref={ref}
      className={branch ? 'am-art' : 'am-core'}
      width={branch ? 240 : 440}
      height={branch ? 156 : 440}
    />
  );
});
