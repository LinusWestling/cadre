import { type RefObject, useLayoutEffect, useRef } from 'react';
import { useMedia } from '../../design/hooks/useMedia.ts';
import { clamp, markCamera, points } from '../../design/markGeometry.ts';

const DURATION = 1850;
const GATHER = 710;
const OPEN = 880;
const HOLD_LIMIT = OPEN + 2500;
const FADE = 180;
const ease = (n: number) => {
  const t = clamp(n);
  return t * t * (3 - 2 * t);
};
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const composerSelector = '[data-testid="composer"]';
const boundsSelectors = [
  '.top:not(.setup-bar)',
  '[data-testid="session-tree"], [data-testid="session-rail"]',
  '.workspace-pane',
];

const cameraAngle = (x: number, y: number) => Math.atan2(y, x);
const particles = points
  .filter((_, index) => index % 3 !== 2)
  .map((point) => ({
    point,
    angle: cameraAngle(point.x + (Math.sign(point.x) * Math.abs(point.localX)) / 2, point.y + point.localY),
    entry: cameraAngle(point.fromX, point.fromY),
  }))
  .sort((a, b) => a.angle - b.angle);

type Position = { x: number; y: number };
type Bounds = { x: number; y: number; width: number; height: number };

function outlineTargets(rects: Bounds[], width: number, height: number): Position[] {
  const lengths = rects.map((rect) => 2 * (rect.width + rect.height));
  const perimeter = lengths.reduce((sum, length) => sum + length, 0);
  const targets: Position[] = [];
  let distance = 0;
  let index = 0;
  for (let i = 0; i < particles.length; i++) {
    while (distance > (lengths[index] ?? 0) && index + 1 < rects.length) {
      distance -= lengths[index++] ?? 0;
    }
    const rect = rects[index];
    if (!rect) return targets;
    const { x, y, width: w, height: h } = rect;
    const end = w + h;
    if (distance < w) targets.push({ x: x + distance, y });
    else if (distance < end) targets.push({ x: x + w, y: y + distance - w });
    else if (distance < end + w) targets.push({ x: x + w - (distance - end), y: y + h });
    else targets.push({ x, y: y + h - (distance - end - w) });
    distance += perimeter / particles.length;
  }
  return targets.sort(
    (a, b) => cameraAngle(a.x - width / 2, a.y - height / 2) - cameraAngle(b.x - width / 2, b.y - height / 2),
  );
}

export function WorkspaceEntrance({
  workspace,
  onDone,
}: {
  workspace: RefObject<HTMLDivElement | null>;
  onDone: () => void;
}) {
  const overlay = useRef<HTMLDivElement>(null);
  const curtain = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const reduced = useMedia('(prefers-reduced-motion: reduce)');

  useLayoutEffect(() => {
    const host = workspace.current;
    const element = overlay.current;
    const sheet = curtain.current;
    const surface = canvas.current;
    if (!host || !element || !sheet || !surface) return;
    const departure = host.querySelector<HTMLElement>('.setup-departure');
    const ctx = reduced ? null : surface.getContext('2d');
    const start = performance.now();
    let frame = 0;
    let width = 0;
    let height = 0;
    let ratio = 0;
    let flightStart: number | undefined;
    let partialFlight = false;
    let fadeOnly = false;
    let targets: Position[] = [];
    let lastBounds = '';
    let color = getComputedStyle(surface).color;
    if (!ctx) {
      sheet.hidden = true;
      departure?.classList.add('setup-crossfade');
    }
    let done = false;

    const focus = () => {
      const field = host.querySelector<HTMLTextAreaElement>('.ag-draft [data-testid="composer"] textarea');
      if (!field?.getClientRects().length) return;
      field.focus({ preventScroll: true });
      field.setSelectionRange(field.value.length, field.value.length);
    };
    const finish = (event?: Event) => {
      if (done) return;
      done = true;
      const target = event?.target;
      if (
        !(
          (event?.type === 'pointerdown' || event?.type === 'click') &&
          target instanceof Element &&
          target.closest('button, a, input, select, textarea, [tabindex]')
        )
      )
        focus();
      if (
        event?.type === 'keydown' &&
        event instanceof KeyboardEvent &&
        ['Enter', 'Backspace', 'Delete'].includes(event.key)
      ) {
        event.preventDefault();
        event.stopPropagation();
      }
      // Hide immediately. Other input keeps its native default.
      element.hidden = true;
      onDone();
    };

    const readTargets = (allowPartial: boolean) => {
      const view = element.getBoundingClientRect();
      if (view.width <= 0 || view.height <= 0) return false;
      const dpr = window.devicePixelRatio || 1;
      if (ctx && (width !== view.width || height !== view.height || ratio !== dpr)) {
        width = view.width;
        height = view.height;
        ratio = dpr;
        surface.width = Math.round(width * ratio);
        surface.height = Math.round(height * ratio);
        ctx?.setTransform(ratio, 0, 0, ratio, 0, 0);
      }
      const rects: Bounds[] = [];
      // During a normal entrance the composer also signals that its data has loaded.
      const composer = allowPartial ? composerSelector : `[data-entrance-ready] ${composerSelector}`;
      for (const selector of [...boundsSelectors, composer]) {
        const rect = host.querySelector(selector)?.getBoundingClientRect();
        if (!rect?.width || !rect.height) {
          if (allowPartial) continue;
          return false;
        }
        rects.push({ x: rect.x - view.x, y: rect.y - view.y, width: rect.width, height: rect.height });
      }
      if (rects.length === 0) return false;
      if (!ctx) return true;
      const signature = JSON.stringify(rects);
      if (lastBounds !== signature) {
        lastBounds = signature;
        targets = outlineTargets(rects, width, height);
      }
      return true;
    };

    const draw = (elapsed: number, flight: number) => {
      if (!ctx) return;
      const size = Math.min(width * 0.62, height * 0.77, 660);
      const project = markCamera(
        0.17 * Math.sin(elapsed / 470) - 0.21 * ease(flight / 570),
        0.11 * Math.sin(elapsed / 690),
        elapsed,
      );
      const reveal = ease((flight - 190) / 600);
      const diagonal = Math.hypot(width, height) / 2;
      if (reveal) {
        const radius = reveal * (diagonal + 200);
        sheet.style.maskImage = `radial-gradient(circle at center, transparent ${Math.max(0, radius - 240)}px, black ${radius}px)`;
        sheet.style.opacity = String(1 - ease((flight - 525) / 350));
      }

      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = color;
      const outgoing = 1 - ease((flight - 690) / (DURATION - OPEN - 690));
      let index = 0;
      for (const { point, entry } of particles) {
        const target = targets[index++];
        const gathered = ease((elapsed - 110 - 130 * point.delay) / (GATHER - 110 - 130 * point.delay));
        const launched = ease((flight - 95 * point.delay) / (710 - 95 * point.delay));
        const zoom = 0.73 * ease(flight / 575);
        const { x, y, weight, illumination } = project(point, 1, zoom);
        const theta = entry + 0.62 * gathered;
        const dx = Math.cos(theta);
        const dy = Math.sin(theta);
        const entryRadius = Math.min(
          width / (2 * Math.abs(Math.cos(entry))),
          height / (2 * Math.abs(Math.sin(entry))),
        );
        const edge = entryRadius * lerp(1.015 + 0.22 * point.delay, 0.72, gathered);
        const markX = width / 2 + size * x;
        const markY = height / 2 + size * y;
        const left = lerp(lerp(width / 2 + edge * dx, markX, gathered), target?.x ?? markX, launched);
        const top = lerp(lerp(height / 2 + edge * dy, markY, gathered), target?.y ?? markY, launched);
        if (left < 0 || left >= width || top < 0 || top >= height) continue;
        const side = lerp(point.size * weight * (1.28 + 0.42 * zoom), 1.55, launched);
        ctx.globalAlpha =
          point.alpha *
          outgoing *
          ease((elapsed - 70) / 230) *
          lerp(illumination * lerp(0.86, 1, gathered), 0.85, launched);
        ctx.fillRect(left - side / 2, top - side / 2, side, side);
      }
    };

    const tick = (now: number) => {
      if (done) return;
      const elapsed = now - start;
      if (elapsed >= HOLD_LIMIT + (DURATION - OPEN)) return finish();
      const timedOut = flightStart === undefined && elapsed >= HOLD_LIMIT;
      const ready = readTargets(timedOut || partialFlight);
      if (flightStart === undefined && (timedOut || (ready && (!ctx || elapsed >= OPEN)))) {
        flightStart = now;
        partialFlight = timedOut && ready && !!ctx;
        fadeOnly = !ctx || !ready;
      }

      const flight = flightStart === undefined ? 0 : now - flightStart;
      if (fadeOnly) {
        const fade = ease(flight / FADE);
        const layer = ctx ? element : departure;
        if (layer) layer.style.opacity = String(1 - fade);
        if (fade === 1) return finish();
        draw(elapsed, 0);
      } else {
        if (flight >= DURATION - OPEN) return finish();
        draw(elapsed, flight);
      }
      frame = requestAnimationFrame(tick);
    };

    const theme = new MutationObserver(() => {
      color = getComputedStyle(surface).color;
    });
    theme.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-accent', 'style'],
    });
    window.addEventListener('keydown', finish, true);
    window.addEventListener('pointerdown', finish, true);
    window.addEventListener('click', finish, true);
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      theme.disconnect();
      sheet.hidden = false;
      element.style.removeProperty('opacity');
      departure?.classList.remove('setup-crossfade');
      departure?.style.removeProperty('opacity');
      window.removeEventListener('keydown', finish, true);
      window.removeEventListener('pointerdown', finish, true);
      window.removeEventListener('click', finish, true);
    };
  }, [workspace, onDone, reduced]);

  return (
    <div className="workspace-entrance" ref={overlay} aria-hidden data-testid="workspace-entrance">
      <div className="workspace-entrance-curtain" ref={curtain} />
      <canvas ref={canvas} />
    </div>
  );
}
