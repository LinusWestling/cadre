import type { Activity } from './mapActivity.ts';
import { type Dot, norm } from './mapParticles.ts';

const TAU = Math.PI * 2;
const { sin, cos } = Math;
function dot(c: CanvasRenderingContext2D, x: number, y: number, r: number, o: number) {
  c.globalAlpha = Math.max(0, Math.min(1, o));
  c.beginPath();
  c.arc(x, y, r, 0, TAU);
  c.fill();
}
function ring(c: CanvasRenderingContext2D, s: Activity, t: number) {
  c.save();
  c.rotate(t * 0.37);
  const u = s === 'Working' ? 0 : 1;
  for (let j = 0; j < 100; j++) {
    c.rotate(TAU / 100);
    c.globalAlpha = (j % 5 ? 0.28 : 0.65) * (1 - 0.42 * u);
    c.lineWidth = 0.85;
    c.beginPath();
    c.moveTo(0, -88);
    c.lineTo(0, j % 5 ? -86 : -82);
    c.stroke();
  }
  c.lineWidth = 0.8;
  c.globalAlpha = 0.25;
  c.beginPath();
  c.arc(0, 0, 96, 0, TAU);
  c.stroke();
  c.lineWidth = 1.8;
  c.globalAlpha = 1 - 0.56 * u;
  for (const start of [0.85, 3.46]) {
    c.beginPath();
    c.arc(0, 0, 96, start, start + 0.62);
    c.stroke();
  }
  dot(c, 60, -75, 2.9, 1 - 0.6 * u);
  c.restore();
}
function line(
  c: CanvasRenderingContext2D,
  x: number,
  y: number,
  u: number,
  v: number,
  w: number,
  alpha: number,
) {
  c.globalAlpha = alpha;
  c.lineWidth = w;
  c.beginPath();
  c.moveTo(x, y);
  c.lineTo(u, v);
  c.stroke();
}
function art(c: CanvasRenderingContext2D, p: Dot[], s: Activity, t: number, fade: number, big: boolean) {
  if (!big && fade > 0) {
    if (s === 'Working' || s === 'Stopping') {
      for (let j = 0; j < 12; j++) {
        c.globalAlpha = (0.7 - j * 0.042) * fade;
        c.lineWidth = 0.76;
        c.beginPath();
        for (let i = 0; i < 27; i++) {
          const q = p[j * 27 + i];
          if (q) c.lineTo(q[0], q[1]);
        }
        c.stroke();
      }
    }
    if (s === 'Reading') {
      for (let k = 0; k < 3; k++) {
        const dy = (k - 1) * 10 + 1.5 * sin(t * 2.85 - k * 0.75);
        c.globalAlpha = (0.88 - 0.18 * k) * fade;
        c.lineWidth = 0.93;
        c.beginPath();
        for (const [x, y] of [
          [-41, 0],
          [12, -13],
          [41, 0],
          [-12, 13],
        ] as const)
          c.lineTo(x, y + dy);
        c.closePath();
        c.stroke();
      }
      const x = -0.55 * cos(t * 2.85);
      for (let j = 4; j > 0; j--)
        line(
          c,
          x * 53 - 14.5,
          -16.5 - x * 13 + 1.5 * sin(t * 2.85),
          x * 53 + 14.5,
          -3.5 - x * 13 + 1.5 * sin(t * 2.85),
          j * 1.6,
          (j === 1 ? 0.93 : 0.12) * fade,
        );
    }
    if (s === 'Editing') {
      const [x, y] = p[269] ?? [0, 0];
      line(c, x + 3, y - 5, x + 3, y + 4, 1.8, fade);
    }
  }
  for (const [x, y, r, o] of p) if (o > 0.001) dot(c, x, y, r, o);
}

export function paint(
  c: CanvasRenderingContext2D,
  p: Dot[],
  s: Activity,
  t: number,
  u: number,
  big: boolean,
) {
  const { width: w, height: h } = c.canvas;
  c.setTransform(w / (big ? 202 : 100), 0, 0, h / (big ? 202 : 65), w / 2, h / 2);
  c.clearRect(-101, -101, 202, 202);
  art(c, p, s, t, norm((u - 0.62) / 0.38), big);
  if (big) ring(c, s, t);
  if ((s === 'Needs you' || s === 'Done') && u < 1) {
    const f = Math.max(0, (u - 0.45) / 0.55);
    c.globalAlpha = sin(Math.PI * f) * 0.46;
    c.beginPath();
    c.arc(0, 0, (21 + 10 * f) * (big ? 2.45 : 1), 0, TAU);
    c.lineWidth = 1;
    c.stroke();
  }
}
