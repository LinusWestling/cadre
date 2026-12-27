import { type Activity, moving } from './mapActivity.ts';
export type Dot = [x: number, y: number, radius: number, opacity: number];
const { sin, cos } = Math;
const clamp = (x: number) => Math.min(1, Math.max(0, x));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
export const norm = (x: number) => {
  const u = clamp(x);
  return u * u * (3 - 2 * u);
};
// One persistent index per particle. Branches use twelve rows of 27.
export const initial = Array.from({ length: 640 }, (_, i) => {
  const h = 1 - (2 * (i + 0.5)) / 640,
    r = Math.sqrt(1 - h * h),
    angle = i * 2.399963,
    x = r * sin(angle),
    z = r * cos(angle),
    b = sin(4 * h + x * 2.4) * 0.26;
  return [x, h * cos(b) - z * sin(b), h * sin(b) + z * cos(b)] as const;
});
function square(n: number, size: number): Dot[] {
  const pts: Dot[] = [];
  for (let j = 0; j < n; j++) {
    const pad = n === 26 ? [5, 3, 1][Math.min(j, n - 1 - j)] || 0 : [2, 1][Math.min(j, n - 1 - j)] || 0;
    for (let i = pad; i < n - pad; i++) {
      const x = i / (n - 1) - 0.5,
        y = j / (n - 1) - 0.5;
      pts.push([x * size, y * size, (size / n) * 0.354, 0.96 - 0.31 * (y + 0.5) + 0.07 * cos(x * 4 + y * 4)]);
    }
  }
  return pts;
}
const bigStop = square(26, 86),
  smallStop = square(14, 37);
function waveY(x: number, j: number, t: number) {
  const depth = j / 13;
  const center = (x + 0.42) * 0.65;
  return (
    3 +
    14 * depth +
    (14 + 4 * sin(3 * x + t * 0.9)) * sin(x * 7.7 - t + depth * 0.81) * (0.48 + 0.52 * sin(Math.PI * x)) +
    7 * cos(12 * x + t * 0.78 - depth * 0.72) -
    9 * center
  );
}
// Distance to the nearest point on a stroke.
function segment(x: number, y: number, u: number, v: number, p: number, q: number) {
  const t = clamp(((x - u) * (p - u) + (y - v) * (q - v)) / ((p - u) ** 2 + (q - v) ** 2));
  return Math.hypot(x - u - t * (p - u), y - v - t * (q - v));
}
function shape(s: Activity, x: number, y: number) {
  const u = Math.abs(x),
    v = Math.abs(y);
  switch (s) {
    case 'Needs you':
      return Math.abs(u + v - 22) < 3.3 || (u < 2.5 && y >= -10 && y < 4) || Math.hypot(x, y - 9) < 2.7;
    case 'Sign in':
      return (v <= 11 && y >= -4 && u < 17) || (y > 10 && y < 18 && u < 17)
        ? Math.hypot(x, y - 5) > 3.6 && !(u < 1.6 && y > 5 && y < 13)
        : y < -4 && Math.abs(Math.hypot(x, Math.min(0, y + 9)) - 10) < 2.6;
    case 'Paused':
      return Math.abs(u - 10) < 5.5 && v < 19;

    case 'Idle':
      return (
        (Math.hypot(x + 2, y - 1) < 21 && Math.hypot(x - 6, y + 7) > 18.2) ||
        Math.sqrt(Math.abs(x - 12)) + Math.sqrt(Math.abs(y + 8)) < 2.85 ||
        Math.hypot(x - 1, y + 17) < 1.9
      );
    case 'Done':
      return Math.min(segment(x, y, -21, 0, -6, 15), segment(x, y, -6, 15, 22, -16)) < 4.2;
    case 'Failed':
      return Math.abs(u - v) < 5 && u + v < 35;
  }
}
const masks = new Map<string, Dot[]>();
function mask(s: Activity, big: boolean) {
  const key = `${s}-${big}`;
  const cached = masks.get(key);
  if (cached) return cached;
  const pts: Dot[] = [],
    step = big ? 1.4 : 2.28;

  if (s === 'Stopped') {
    const grid = big ? bigStop : smallStop;
    masks.set(key, grid);
    return grid;
  }
  const k = big ? 2.36 : 1;
  for (let j = -21; j <= 21; j++)
    for (let i = -22; i <= 22; i++) {
      const x = (i + 0.5 * (j & 1)) * step,
        y = j * step * 0.92;
      if (shape(s, x, y)) pts.push([x * k, y * k, step * k * 0.438, 0.91 - 0.006 * y + 0.025 * sin(x)]);
    }
  masks.set(key, pts);
  return pts;
}
const N = 324;
function branch(s: Activity, i: number, t: number): Dot {
  const j = Math.floor(i / 27),
    p = i % 27,
    x = p / 26,
    z = j / 11;
  if (s === 'Reading') {
    // Layers of a document, lit by a single moving scan line.
    const layer = Math.floor(j / 4),
      row = j % 4,
      q = (row + (p % 2) * 0.34) / 3.35;
    const dx = (x - 0.5) * 53 + (q - 0.5) * 29,
      dy = (q - x) * 13 + (layer - 1) * 10;
    const d = Math.abs(x - (0.5 - 0.55 * cos(t * 2.85)));
    return [
      dx,
      dy + 1.5 * sin(t * 2.85 - layer * 0.75),
      0.83 + 0.41 * Math.exp(-d * d * 170),
      0.32 + 0.53 * (1 - layer / 3) + 0.45 * Math.exp(-d * d * 120),
    ];
  }
  if (s === 'Editing') {
    // Brackets frame a live code fragment.
    if (j < 4) {
      const f = (i % 54) / 53;
      return [
        (j < 2 ? -1 : 1) * (31 + 13 * (1 - Math.abs(2 * f - 1)) + 1.4 * sin(t * 3)),
        (f - 0.5) * 32,
        1.04,
        0.94,
      ];
    }
    const line = Math.floor((j - 4) / 2),
      f = (i % 27) / 26,
      l = [38, 27, 31, 20][line] ?? 20,
      r = (t * 0.47) % 1;
    const w = line === 2 ? 0.22 + 0.78 * norm(r * 1.55) * (1 - norm((r - 0.78) / 0.22)) : 1;
    return [
      -20 + (line % 3 ? 7 : 0) + f * l * w,
      (line - 1.5) * 9 + ((j % 2) - 0.5) * 1.6,
      0.99,
      line === 2 ? 0.98 : line === 1 ? 0.76 : 0.63,
    ];
  }
  if (s === 'Running') {
    // Command output travels across a bank of discrete columns.
    const q = x * 9 - t * 3.4,
      h = 3 + 17 * (0.5 + 0.5 * sin(q) * cos(x * 4 + t * 0.6)) + 4 * sin(2.4 * q + t);
    const b = Math.abs(z - 0.5) * 2;
    return [x * 88 - 44, (z - 0.5) * h * 2, 1.21 - 0.25 * b, 0.93 - 0.59 * b + 0.12 * sin(q)];
  }
  return [x * 94 - 47, waveY(x, j, t * 1.62) * 0.91 - 2, 0.92, 0.99 - z * 0.62];
}
export function positions(big: boolean, s: Activity, t: number): Dot[] {
  const n = big ? 640 : N,
    out: Dot[] = [];
  if (!moving(s) && s !== 'Stopping') {
    const grid = mask(s, big);
    for (let i = 0; i < n; i++) {
      const j = Math.floor((i * grid.length) / n),
        p = grid[j] ?? [0, 0, 0, 0];
      out[i] = i > 0 && j === Math.floor(((i - 1) * grid.length) / n) ? [p[0], p[1], p[2], 0] : p;
    }
    return out;
  }
  if (!big) {
    for (let i = 0; i < n; i++) {
      const p = branch(s, i, t);
      if (s === 'Stopping') {
        p[0] *= 0.74;
        p[1] *= 0.44;
      }
      out[i] = p;
    }
    return out;
  }
  const spin = t * 0.49,
    cs = cos(spin),
    sn = sin(spin),
    tilt = 0.2 * sin(t * 0.71),
    tiltC = cos(tilt),
    tiltS = sin(tilt);
  const breath = (71 + 1.6 * sin(t * 2.1)) * (s === 'Stopping' ? 0.86 : 1);
  for (let i = 0; i < 640; i++) {
    const p = initial[i];
    if (!p) continue;
    const dx = p[0] * cs + p[2] * sn,
      dz = p[2] * cs - p[0] * sn;
    const x = dx * breath,
      y = (p[1] * tiltC - dz * tiltS) * breath,
      z = dz * tiltC + p[1] * tiltS;
    out[i] = [x, y, 1.37 + z * 0.84, 0.6 + z * 0.39];
  }
  return out;
}
export function blend(from: Dot[], to: Dot[], u: number, big: boolean, s: Activity): Dot[] {
  if (u >= 1) return to;
  if (u <= 0) return from;
  const v = sin(Math.PI * u),
    r = big ? 1 : 0.64;
  return to.map((p, i) => {
    const q = from[i] ?? p,
      offset = s === 'Done' ? p[0] / (big ? 120 : 50) + 0.5 : 0.5 + 0.48 * sin(i * 1.7);
    const w = norm((u - 0.24 * offset) / 0.76),
      swing = sin(w * Math.PI);
    const x = mix(q[0], p[0], w),
      y = mix(q[1], p[1], w),
      a = 0.39 * swing * (0.7 + 0.3 * sin(i * 0.7));
    return [
      x * cos(a) - y * sin(a) + swing * 6 * r * cos(i * 2.4),
      x * sin(a) + y * cos(a) + swing * 9 * r * sin(i * 2.4),
      mix(q[2], p[2], w) * (1 - 0.06 * v),
      mix(q[3], p[3], w) + 0.17 * v,
    ];
  });
}
