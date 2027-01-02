import { clamp, markCamera, points } from '../../design/markGeometry.ts';

/**
 * The half of "The code becomes Cadre" that plays in the app. In the browser the points of the code gather into the mark
 * and fly off to the right. Here they come in from the left, are the mark for a moment, and open into the screen below.
 * Neither window knows when the other one began, so this half begins with an empty edge and looks whole by itself.
 *
 * It knows where things stand and two fixed words, and nothing of what stands there. `moment.ts` starts it and can always
 * end it. Each picture is a function of the time alone, but for the mouse, which turns the mark a little.
 */

/** From the left and the top edge of the window: x, y, width, height, and the radius of its corners. */
export type Box = readonly [x: number, y: number, width: number, height: number, round: number];
/** What the mark opens into. Whatever is not on the screen is left out. */
export interface Places {
  /** One for each ball: the top one, the left one and the right one. */
  frames: readonly [Box[], Box[], Box[]];
  /** A small picture, such as the one in the profile button. */
  icon?: Box | undefined;
  /** For the links between the balls. */
  heading?: { box: Box; words: string; font: string; spacing: string } | undefined;
}
export interface Given {
  /** Hides the screen below. */
  curtain: HTMLElement;
  canvas: HTMLCanvasElement;
  places(): Places;
  /** Reduced motion: one short fade, and no points. */
  calm: boolean;
}
export interface Film {
  /** Draws the picture at `time`. False when it is over. `x` and `y` are where the mouse is, from -1 to 1. */
  at(time: number, step: number, x: number, y: number): boolean;
  /** The window has another size. */
  fit(): void;
}

const { PI, atan2, ceil, cos, exp, hypot, imul, max, min, round, sin } = Math;
type Pair = [number, number];
type Random = () => number;
const numbers = (seed: number) => () => {
  seed = (imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 2 ** 32;
};

/* ---------------- curves and times ---------------- */

const ease = (n: number) => {
  const t = clamp(n);
  return t * t * (3 - 2 * t);
};
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
/** `cubic-bezier(.5, 0, .14, 1)` of CSS, as a table. */
const fly = (() => {
  const on = (t: number, a: number, b: number) => 3 * (1 - t) ** 2 * t * a + 3 * (1 - t) * t * t * b + t ** 3;
  const table = Array.from({ length: 258 }, (_, i) => {
    const x = min(1, i / 256);
    let [low, high] = [0, 1];
    for (let n = 0; n < 18; n++) {
      const t = (low + high) / 2;
      if (on(t, 0.5, 0.14) < x) low = t;
      else high = t;
    }
    return x === 0 ? 0 : x === 1 ? 1 : on((low + high) / 2, 0, 1);
  });
  return (n: number) => {
    const at = clamp(n) * 256;
    const i = at | 0;
    return mix(table[i] ?? 1, table[i + 1] ?? 1, at - i);
  };
})();

/** In milliseconds. The screen goes until `dark`. The points come from `comes` to `whole`, and open at `opens`. */
const T = { dark: 240, comes: 160, whole: 820, opens: 610, over: 1230 };
const WAY = T.whole - T.comes;
/** The drawing's own measure for everything after `opens`. */
const K = (T.over - T.opens) / 970;
const LAG = 0.3;
/** Of the calm one: the old screen goes, the new one comes. */
const FADE = 180;
/** How far the balls have turned by themselves along the way. */
const ROLL = 1500;
/** More would not be seen, and a very large window would get slow. */
const PIXELS = 9e6;

/* ---------------- where the points go ---------------- */

/** Along the edge of a box with round corners. */
function outline([bx, by, bw, bh, edge]: Box, n: number, random: Random): Pair[] {
  const [x, y, w, h] = [bx + 0.5, by + 0.5, bw - 1, bh - 1];
  const r = min(edge, w / 2, h / 2);
  const corner = (PI * r) / 2;
  const arc = (ax: number, ay: number, start: number, d: number): Pair => {
    const t = start + d / (r || 1);
    return [ax + r * cos(t), ay + r * sin(t)];
  };
  const sides: [number, (d: number) => Pair][] = [
    [w - 2 * r, (d) => [x + r + d, y]],
    [corner, (d) => arc(x + w - r, y + r, -PI / 2, d)],
    [h - 2 * r, (d) => [x + w, y + r + d]],
    [corner, (d) => arc(x + w - r, y + h - r, 0, d)],
    [w - 2 * r, (d) => [x + w - r - d, y + h]],
    [corner, (d) => arc(x + r, y + h - r, PI / 2, d)],
    [h - 2 * r, (d) => [x, y + h - r - d]],
    [corner, (d) => arc(x + r, y + r, PI, d)],
  ];
  const length = sides.reduce((sum, [side]) => sum + side, 0);
  return Array.from({ length: n }, (_, i) => {
    let d = (length * (i + random() * 0.5)) / n;
    for (const [side, spot] of sides) {
      if (d <= side) return spot(d);
      d -= side;
    }
    return [x + r, y];
  });
}

/** A cloud where a small picture stands. */
const cloud = ([x, y, w, h]: Box, n: number, random: Random): Pair[] =>
  Array.from({ length: n }, () => [x + (w * (random() + random())) / 2, y + (h * (random() + random())) / 2]);

/** In the ink of a word. */
function letters({ box, words, font, spacing }: NonNullable<Places['heading']>, n: number, random: Random) {
  const [x, y, w, h] = box;
  const sharp = 3;
  const pad = document.createElement('canvas');
  pad.width = ceil(w * sharp) + 4;
  pad.height = ceil(h * sharp) + 4;
  const pen = pad.getContext('2d', { willReadFrequently: true });
  if (!pen) return [];
  pen.scale(sharp, sharp);
  pen.font = font;
  pen.letterSpacing = spacing === 'normal' ? '0px' : spacing;
  const { fontBoundingBoxAscent: up, fontBoundingBoxDescent: down } = pen.measureText(words);
  pen.fillText(words, 0, (h - up - down) / 2 + up);
  const { data } = pen.getImageData(0, 0, pad.width, pad.height);
  const ink: number[] = [];
  for (let i = 3; i < data.length; i += 4) if ((data[i] ?? 0) > 120) ink.push(i >> 2);
  if (ink.length === 0) return [];
  return Array.from({ length: n }, (_, i): Pair => {
    const at = ink[min(ink.length - 1, (((i + random()) * ink.length) / n) | 0)] ?? 0;
    return [x + (at % pad.width) / sharp, y + ((at / pad.width) | 0) / sharp];
  });
}

/**
 * Each ball becomes one thing on the screen, and the links between them the heading. A point goes to the place that lies
 * in its own direction, so a ball unrolls into a frame and does not burst. NaN: this one has no place and goes out.
 */
function ends({ frames, icon, heading }: Places): Float32Array {
  const spots = new Float32Array(2 * points.length).fill(Number.NaN);
  const random = numbers(7);
  for (const node of [1, 0, 2, -1]) {
    const angle = (T.opens + ROLL) * (node === 1 ? -0.00055 : 0.00048) + max(0, node) * 0.65;
    const [c, s] = [cos(angle), sin(angle)];
    const mine = points
      .map((point, i) => ({
        i,
        x: node < 0 ? point.x : point.localX * c + point.z * s,
        y: node < 0 ? point.y : point.localY,
        // Every place gets points from all over the ball.
        hand: (point.delay * 7919) % 1,
        node: point.node,
      }))
      .filter((one) => one.node === node)
      .sort((a, b) => a.hand - b.hand);
    const wants: { need: number; box: Box; flat?: boolean; spots(n: number): Pair[] }[] = [];
    if (node < 0) {
      if (heading)
        wants.push({
          need: heading.box[2] * heading.box[3] * (heading.box[3] > 30 ? 0.2 : 0.26),
          box: heading.box,
          flat: true,
          spots: (n) => letters(heading, n, random),
        });
    } else {
      for (const box of frames[node] ?? [])
        wants.push({ need: 3.4 * (box[2] + box[3]), box, spots: (n) => outline(box, n, random) });
      if (node === 0 && icon) wants.push({ need: 170, box: icon, spots: (n) => cloud(icon, n, random) });
    }
    const share = min(1, mine.length / wants.reduce((sum, { need }) => sum + need, 0));
    for (const { need, box, flat, spots: make } of wants) {
      const some = mine.splice(0, round(need * share));
      const places = make(some.length);
      const [mx, my] = [box[0] + box[2] / 2, box[1] + box[3] / 2];
      some.sort((a, b) => (flat ? a.x - b.x : atan2(a.y, a.x) - atan2(b.y, b.x)));
      const far = ([x, y]: Pair) => (flat ? x : atan2((y - my) / box[3], (x - mx) / box[2]));
      places.sort((a, b) => far(a) - far(b));
      some.forEach(({ i }, k) => {
        const spot = places[k];
        if (spot) spots.set(spot, 2 * i);
      });
    }
  }
  return spots;
}

/* ---------------- the film ---------------- */

/** The ball in front comes first, each one round, with some dust behind it. */
const lags = points.map((point) => {
  const late = point.delay / 0.48;
  return clamp(0.5 - 0.5 * (point.x / 0.2)) * 0.7 + 0.3 * late ** 3;
});

function calmFilm(curtain: HTMLElement): Film {
  return {
    fit() {},
    at(time) {
      curtain.style.opacity = `${time < FADE ? ease(time / FADE) : 1 - ease((time - FADE) / FADE)}`;
      return time < 2 * FADE;
    },
  };
}

export function film({ curtain, canvas, places, calm }: Given): Film {
  if (calm) return calmFilm(curtain);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('No canvas');
  const color = getComputedStyle(canvas).color;
  let [W, H, px, py] = [0, 0, 0, 0];
  let to: Float32Array = new Float32Array();
  /** The middle of the mark, and how large it is. */
  let seat = { x: 0, y: 0, size: 0 };
  const fit = () => {
    W = canvas.clientWidth;
    H = canvas.clientHeight;
    const sharp = min(devicePixelRatio || 1, 3, Math.sqrt(PIXELS / max(1, W * H)));
    canvas.width = round(W * sharp);
    canvas.height = round(H * sharp);
    ctx.setTransform(sharp, 0, 0, sharp, 0, 0);
    const low = H < 330;
    seat = {
      x: W / 2,
      y: H * 0.46,
      size: min(W * 0.62, H * (low ? 0.86 : 0.77), 660) * (low ? 0.86 : 0.74),
    };
    to = ends(places());
  };
  fit();

  function draw(time: number) {
    if (!ctx) return;
    const since = time - T.opens;
    const come = fly((time - T.comes - WAY * LAG * 0.4) / (WAY * (1 - LAG * 0.5)));
    const lean = sin(PI * come);
    const look = markCamera(
      sin(time / 4100) * 0.14 + px * 0.14 - 0.21 * ease(since / (570 * K)) + lean * 0.5,
      sin(time / 5700) * 0.085 - py * 0.12,
      time + ROLL * come,
    );
    const zoom = 0.16 * ease(since / (430 * K));
    const fade = 1 - ease((since - 715 * K) / (255 * K));
    const size = seat.size * (1 + 0.42 * lean);
    const unit = max(0.62, min(1.25, size / 420));
    const far = W + 20;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = color;
    points.forEach((point, i) => {
      const v = fly((time - T.comes - (lags[i] ?? 0) * WAY * LAG) / (WAY * (1 - LAG)));
      if (v === 0) return;
      const cx = seat.x - far * (1 - v);
      const cy = seat.y - sin(PI * v) * far * 0.05;
      const seen = look(point, 1, zoom);
      let x = cx + seen.x * size;
      let y = cy + seen.y * size;
      let d = point.size * seen.weight * seen.perspective * unit * 1.06 * (1 + 0.3 * lean);
      let alpha = mix(seen.illumination, max(seen.illumination, 0.8), lean) * point.alpha;
      const open = ease((since - 130 * K * point.delay) / ((700 - 60 * point.delay) * K));
      if (open > 0) {
        const [tx, ty] = [to[2 * i] ?? Number.NaN, to[2 * i + 1] ?? Number.NaN];
        if (Number.isNaN(tx)) alpha *= 1 - ease(open * 1.9);
        else {
          x = mix(x, tx, open);
          y = mix(y, ty, open);
          // A small turn round the middle of the mark on the way.
          const turn = 0.14 * sin(PI * open);
          const [c, s, ox, oy] = [cos(turn), sin(turn), x - cx, y - cy];
          x = cx + ox * c - oy * s;
          y = cy + ox * s + oy * c;
          d = mix(d, 1.4, open);
          alpha = mix(alpha, 0.85 * point.alpha, open);
        }
      }
      if (!(x >= 0 && y >= 0 && x < W && y < H)) return;
      ctx.globalAlpha = alpha * fade;
      ctx.fillRect(x - d / 2, y - d / 2, d, d);
    });
  }

  /** The screen below goes before the points are here, and opens again from the middle of the mark. */
  function open(time: number) {
    const since = time - T.opens;
    const v = ease((since - 300 * K) / (560 * K));
    if (v > 0) {
      const edge = v * (hypot(W, H) / 2 + 200);
      curtain.style.maskImage = `radial-gradient(circle at 50% ${seat.y}px, transparent ${max(0, edge - 240)}px, #000 ${edge}px)`;
    }
    curtain.style.opacity = `${ease(time / T.dark) * (1 - ease((since - 560 * K) / (330 * K)))}`;
  }

  return {
    fit,
    at(time, step, x, y) {
      if (time >= T.over) return false;
      const soft = 1 - exp(-step / 140);
      px += (x - px) * soft;
      py += (y - py) * soft;
      draw(time);
      open(time);
      return true;
    },
  };
}
