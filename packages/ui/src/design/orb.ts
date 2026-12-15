/**
 * The shapes of the activity orb. Every shape is the same number of dots in another arrangement, so one can
 * turn into the next. Coordinates run from -1 to 1, `t` is in seconds.
 */
export type OrbShape = 'think' | 'tool' | 'write' | 'wait' | 'done' | 'failed' | 'rest';

export interface OrbDot {
  x: number;
  y: number;
  /** Radius, in the same unit as the coordinates. */
  r: number;
  /** Opacity, 0 to 1. */
  a: number;
}

export const ORB_DOTS = 26;

/** The shapes of work going on; all others stand still (D58). */
export const orbMoves = (shape: OrbShape): boolean =>
  shape === 'think' || shape === 'tool' || shape === 'write';

const TAU = Math.PI * 2;
const GOLDEN = Math.PI * (3 - Math.sqrt(5));

/** Dots spread evenly over a ball that turns around a slightly tilted axis; the far side is small and faint. */
function ball(i: number, angle: number): OrbDot & { up: number } {
  const up = 1 - (2 * (i + 0.5)) / ORB_DOTS;
  const ring = Math.sqrt(1 - up * up);
  const turn = i * GOLDEN + angle;
  const x = Math.cos(turn) * ring;
  const z = Math.sin(turn) * ring;
  const tilt = 0.42;
  const y = up * Math.cos(tilt) - z * Math.sin(tilt);
  const near = (up * Math.sin(tilt) + z * Math.cos(tilt) + 1) / 2;
  return { x: x * 0.86, y: y * 0.86, r: 0.06 + 0.075 * near, a: 0.2 + 0.8 * near, up };
}

/** Dots at even distances along a line through `points`. */
function along(points: readonly (readonly [number, number])[], i: number, closed = false): OrbDot {
  const line = closed ? [...points, points[0] as readonly [number, number]] : points;
  const lengths = line.slice(1).map(([x, y], n) => {
    const [px, py] = line[n] as readonly [number, number];
    return Math.hypot(x - px, y - py);
  });
  const total = lengths.reduce((a, b) => a + b, 0);
  let left = (total * i) / (closed ? ORB_DOTS : ORB_DOTS - 1);
  let n = 0;
  while (n < lengths.length - 1 && left > (lengths[n] as number)) left -= lengths[n++] as number;
  const [ax, ay] = line[n] as readonly [number, number];
  const [bx, by] = line[n + 1] as readonly [number, number];
  const f = Math.min(1, left / (lengths[n] as number));
  return { x: ax + (bx - ax) * f, y: ay + (by - ay) * f, r: 0.11, a: 1 };
}

const SQUARE = [
  [-0.68, -0.68],
  [0.68, -0.68],
  [0.68, 0.68],
  [-0.68, 0.68],
] as const;
const CHECK = [
  [-0.68, 0.06],
  [-0.2, 0.54],
  [0.7, -0.5],
] as const;

function dot(shape: OrbShape, i: number, t: number): OrbDot {
  switch (shape) {
    case 'think': {
      const { x, y, r, a } = ball(i, t * 0.9);
      const breath = 1 + 0.07 * Math.sin(t * 1.8);
      return { x: x * breath, y: y * breath, r, a };
    }
    case 'tool': {
      const { up, x, y, r, a } = ball(i, t * 2.2);
      // A bright band runs from pole to pole and back.
      const lit = Math.exp(-(((up - Math.cos(t * 2.6)) / 0.3) ** 2));
      return { x, y, r: r + 0.06 * lit, a: Math.min(1, a * 0.75 + 0.6 * lit) };
    }
    case 'write': {
      // Two lines of dots, like text coming in as a wave.
      const row = i % 2 ? 1 : -1;
      const x = -0.86 + (1.72 * Math.floor(i / 2)) / (ORB_DOTS / 2 - 1);
      const wave = Math.sin(x * 3.6 - t * 5);
      return { x, y: row * 0.2 + wave * 0.42, r: 0.085 + 0.035 * wave, a: 0.65 + 0.35 * wave };
    }
    case 'wait':
      return { ...along(SQUARE, i, true), r: 0.085 };
    case 'done':
      return along(CHECK, i);
    case 'failed': {
      const half = ORB_DOTS / 2;
      const p = -0.56 + (1.12 * (i % half)) / (half - 1);
      return { x: p, y: i < half ? p : -p, r: 0.11, a: 1 };
    }
    case 'rest': {
      const turn = (i / ORB_DOTS) * TAU;
      return { x: Math.cos(turn) * 0.72, y: Math.sin(turn) * 0.72, r: 0.085, a: 0.9 };
    }
  }
}

export const orbFrame = (shape: OrbShape, t: number): OrbDot[] =>
  Array.from({ length: ORB_DOTS }, (_, i) => dot(shape, i, t));

/** On the way from one frame to another: `f` from 0 to 1, eased out. */
export function orbBetween(from: readonly OrbDot[], to: readonly OrbDot[], f: number): OrbDot[] {
  const k = 1 - (1 - Math.max(0, Math.min(1, f))) ** 3;
  return to.map((b, i) => {
    const a = from[i] ?? b;
    return {
      x: a.x + (b.x - a.x) * k,
      y: a.y + (b.y - a.y) * k,
      r: a.r + (b.r - a.r) * k,
      a: a.a + (b.a - a.a) * k,
    };
  });
}
