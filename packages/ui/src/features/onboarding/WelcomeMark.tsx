import { useEffect, useRef } from 'react';
import { useMedia } from '../../design/hooks/useMedia.ts';

import { clamp, markCamera, points } from '../../design/markGeometry.ts';

const ease = (n: number) => 1 - (1 - n) ** 3;

export function WelcomeMark({ leaving, visible }: { leaving: boolean; visible: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const time = useRef(0);
  const leavingRef = useRef(leaving);
  leavingRef.current = leaving;
  const reduced = useMedia('(prefers-reduced-motion: reduce)');

  useEffect(() => {
    const canvas = ref.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context || !visible) return;

    let width = 0;
    let height = 0;
    let color = '';
    let frame = 0;
    let elapsed = time.current;
    let leaveTime: number | undefined;
    let last = 0;
    let px = 0;
    let py = 0;
    let targetX = 0;
    let targetY = 0;

    function draw(delta: number) {
      if (!context) return;
      if (leavingRef.current && leaveTime === undefined) leaveTime = elapsed;
      const flight = leaveTime === undefined ? 0 : clamp((elapsed - leaveTime) / 495);
      const zoom = flight ** 2;
      const turn = reduced ? 0 : Math.sin(elapsed / 4100) * 0.14;
      px += (targetX - px) * (1 - Math.exp(-delta / 140));
      py += (targetY - py) * (1 - Math.exp(-delta / 140));
      const yaw = turn + px * 0.14;
      const pitch = reduced ? 0 : Math.sin(elapsed / 5700) * 0.085 - py * 0.12;
      const size = Math.min(width * 0.62, height * 0.77, 660);
      const project = markCamera(yaw, pitch, reduced ? 0 : elapsed);
      context.clearRect(0, 0, width, height);
      context.fillStyle = color;
      for (const point of points) {
        const progress = reduced ? 1 : ease(clamp((elapsed / 1440 - point.delay) / 0.67));
        const { x, y, perspective, illumination, weight } = project(point, progress, zoom);
        const left = width * 0.5 + x * size;
        const top = height * 0.43 + y * size;
        if (left < 0 || top < 0 || left >= width || top >= height) continue;
        const side = Math.max(0.42, point.size * weight * perspective * Math.min(1.25, size / 420));
        context.globalAlpha = illumination * point.alpha * (0.32 + 0.68 * progress) * (1 - flight ** 2.5);
        context.fillRect(left, top, side, side);
      }
    }

    function tick(now: number) {
      if (document.hidden) return;
      const delta = last ? Math.min(now - last, 48) : 0;
      last = now;
      elapsed += delta;
      time.current = elapsed;
      draw(delta);
      frame = requestAnimationFrame(tick);
    }

    function resize() {
      if (!canvas || !context) return;
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      const ratio = window.devicePixelRatio || 1;
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      // Resolve the theme token as a real color before passing it to Canvas.
      color = getComputedStyle(canvas).color;
      draw(0);
    }

    function onVisibility() {
      cancelAnimationFrame(frame);
      last = 0;
      if (!document.hidden && !reduced) frame = requestAnimationFrame(tick);
    }

    function pointer(event: PointerEvent) {
      if (!canvas || event.pointerType !== 'mouse') return;
      const bounds = canvas.getBoundingClientRect();
      targetX = clamp((event.clientX - bounds.left) / bounds.width) * 2 - 1;
      targetY = clamp((event.clientY - bounds.top) / bounds.height) * 2 - 1;
    }
    function clearPointer() {
      targetX = 0;
      targetY = 0;
    }

    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    const theme = new MutationObserver(resize);
    theme.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-accent', 'style'],
    });
    resize();
    onVisibility();
    window.addEventListener('resize', resize);
    window.addEventListener('pointermove', pointer);
    document.addEventListener('pointerleave', clearPointer);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      theme.disconnect();
      window.removeEventListener('resize', resize);
      window.removeEventListener('pointermove', pointer);
      document.removeEventListener('pointerleave', clearPointer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [reduced, visible]);

  return <canvas className="setup-mark" ref={ref} aria-hidden />;
}
