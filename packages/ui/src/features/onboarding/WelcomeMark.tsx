import { useEffect, useRef } from 'react';
import { useMedia } from '../../design/hooks/useMedia.ts';

// Same proportions as MARK in scripts/make-icons.mjs. Sample its links and
// put the dots on sphere surfaces so rotation has depth at every angle.
const dot = 0.118;
const half = 0.197;
const height = 0.366;
const lift = 0.015;
const radius = 0.028;
const vertices = [
  [0, -height / 2 - lift],
  [-half, height / 2 - lift],
  [half, height / 2 - lift],
] as const;

function alongEdge(x: number, y: number, edge: number) {
  const [a, b] = [vertices[edge] ?? vertices[0], vertices[(edge + 1) % 3] ?? vertices[1]];
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy)));
  return (x - a[0] - t * dx) ** 2 + (y - a[1] - t * dy) ** 2 < radius ** 2;
}

function makePoints() {
  let seed = 41;
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  }
  function point(x: number, y: number, z: number, node = -1, localX = 0, localY = 0) {
    const angle = random() * Math.PI * 2;
    const distance = 0.16 + random() * 1.15;
    return {
      x,
      y,
      z,
      node,
      localX,
      localY,
      fromX: Math.cos(angle) * distance,
      fromY: Math.sin(angle) * distance * 0.63,
      fromZ: -0.5 - random() * 2.4,
      delay: random() * 0.48,
      size: 0.56 + random() * 0.66,
      alpha: 0.72 + random() * 0.28,
    };
  }
  const points = [];
  for (let row = 0; row < 100; row++) {
    for (let col = 0; col < 105; col++) {
      const x = (col - 52) * 0.0061 + (random() - 0.5) * 0.0038;
      const y = (row - 51) * 0.0061 + (random() - 0.5) * 0.0038;
      const inside = vertices.some(([vx, vy]) => (x - vx) ** 2 + (y - vy) ** 2 < (dot * 0.9) ** 2);
      if (!inside && vertices.some((_, edge) => alongEdge(x, y, edge))) {
        points.push(point(x, y, (random() - 0.5) * 0.045));
      }
    }
  }
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  const count = 1240;
  vertices.forEach(([x, y], node) => {
    for (let index = 0; index < count; index++) {
      const latitude = 1 - (2 * (index + 0.5)) / count;
      const ring = Math.sqrt(1 - latitude * latitude) * dot;
      const angle = index * goldenAngle + (random() - 0.5) * 0.07;
      points.push(point(x, y, ring * Math.sin(angle), node, ring * Math.cos(angle), latitude * dot));
    }
  });
  return points;
}

const points = makePoints();
const clamp = (n: number) => Math.max(0, Math.min(1, n));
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
      const [cy, sy, cx, sx] = [Math.cos(yaw), Math.sin(yaw), Math.cos(pitch), Math.sin(pitch)];
      const size = Math.min(width * 0.62, height * 0.77, 660);
      const spins = vertices.map((_, index) => {
        const angle = (reduced ? 0 : elapsed * (index === 1 ? -0.00055 : 0.00048)) + index * 0.65;
        return [Math.cos(angle), Math.sin(angle)] as const;
      });
      context.clearRect(0, 0, width, height);
      context.fillStyle = color;
      for (const point of points) {
        const progress = reduced ? 1 : ease(clamp((elapsed / 1440 - point.delay) / 0.67));
        const remain = 1 - progress;
        const rotation = spins[point.node];
        let localX = 0;
        let localZ = point.z;
        let illumination = 0.63;
        let weight = 0.95;
        if (rotation) {
          const [cosine, sine] = rotation;
          localX = point.localX * cosine + point.z * sine;
          localZ = point.z * cosine - point.localX * sine;
          // Shade from the sphere's surface normal in camera space. The far
          // hemisphere and the rim stay visible as fine, quiet points.
          const normal = (point.localY * sx + (localZ * cy - localX * sy) * cx) / dot;
          const front = clamp(normal);
          illumination = 0.13 + front ** 0.7 * 0.86;
          weight = 0.65 + front * 1.17;
        }
        const expansion = progress + zoom * 3.8;
        const x = (point.x + localX) * expansion + point.fromX * (remain + zoom * 0.85);
        const y = (point.y + point.localY) * expansion + point.fromY * (remain + zoom * 0.85);
        const z = localZ * progress + point.fromZ * remain + zoom * (1.05 - localZ);
        const rx = x * cy + z * sy;
        const rz = z * cy - x * sy;
        const ry = y * cx - rz * sx;
        const depth = y * sx + rz * cx;
        const perspective = 1 / Math.max(0.25, 1 - depth * 0.65);
        const left = width * 0.5 + rx * size * perspective;
        const top = height * 0.43 + ry * size * perspective;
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
