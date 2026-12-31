import { ORB_DOTS, orbBetween, orbFrame } from '../../../design/orb.ts';
import {
  betweenViews,
  DAY,
  easeInOut,
  easeOut,
  lerp,
  OPENING_S,
  openingView,
  restView,
  seg,
  sun,
  ticks,
  travel,
  type View,
} from './horizonTime.ts';

type Rgb = readonly [number, number, number];
/** The colours of the page it lies on, and the accent it glows in once the lights are down. */
export interface HorizonColors {
  line: Rgb;
  label: Rgb;
  next: Rgb;
  glow: Rgb;
}

const TAU = Math.PI * 2;
// The scene once the lights are down, the same in every theme.
const INK: Rgb = [13, 16, 22];
const NIGHT: Rgb = [6, 8, 14];
const NOON: Rgb = [17, 38, 44];
const EVENING: Rgb = [9, 12, 20];
const HAZE: Rgb = [26, 58, 62];
const WARM: Rgb = [255, 176, 112];
const LABEL: Rgb = [161, 170, 186];

const mix = (a: Rgb, b: Rgb, f: number): Rgb => [
  Math.round(lerp(a[0], b[0], f)),
  Math.round(lerp(a[1], b[1], f)),
  Math.round(lerp(a[2], b[2], f)),
];
const css = (c: Rgb, a = 1) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;

/** The same sky every time. */
const noise = (n: number) => {
  const v = Math.sin(n) * 43758.5453;
  return v - Math.floor(v);
};
const STARS = Array.from({ length: 170 }, (_, i) => {
  const r = (n: number) => noise(i * 127.1 + n * 311.7);
  return {
    x: r(1),
    y: r(2) ** 1.4,
    size: 0.4 + r(3) * 1.1,
    light: 0.25 + r(4) * 0.75,
    depth: 0.4 + r(5) * 0.6,
  };
});

/** Where the orb is and how far the lines reach, for the text around it. */
export interface HorizonFrame {
  width: number;
  height: number;
  x: number;
  y: number;
  reach: number;
  at: number;
}

export interface HorizonOptions {
  now: number;
  next: number;
  colors: HorizonColors;
  /** The card in a chat: smaller type and lower waves. */
  small?: boolean;
  /** Height of the horizon at rest, as a share of the box. */
  base: number;
  /** How high the days rise at rest. */
  rise: number;
}

/**
 * A line of real time. Each hump is a day, each dip a night. One drawing is the resting picture behind the first
 * automation, the opening after it, and the card in a chat. `draw` depends only on the time it is given, and
 * nothing is painted where the page should show through.
 */
export class Horizon {
  readonly #host: HTMLElement;
  readonly #canvas = document.createElement('canvas');
  readonly #resize: ResizeObserver;
  #options: HorizonOptions;
  #width = 0;
  #height = 0;
  #font = '';
  #view: View;
  #shownNext: number;
  #played = 0;
  #aiming = 0;
  #playing = 0;
  /** The integration gets a line of its own. */
  tool = false;
  /** The box whose text gathers into the orb. */
  from: { x: number; y: number; width: number; height: number } | undefined;
  onFrame: ((p: number, frame: HorizonFrame) => void) | undefined;

  constructor(host: HTMLElement, options: HorizonOptions) {
    this.#host = host;
    this.#options = options;
    this.#view = restView(options.now, options.next);
    this.#shownNext = options.next;
    this.#canvas.className = 'auto-sky';
    this.#canvas.setAttribute('aria-hidden', 'true');
    host.prepend(this.#canvas);
    this.#resize = new ResizeObserver(() => this.#fit());
    this.#resize.observe(host);
    this.#fit();
  }

  #fit() {
    const density = Math.min(2, window.devicePixelRatio || 1);
    // Measured here, so that drawing never waits for a layout.
    this.#width = this.#host.clientWidth;
    this.#height = this.#host.clientHeight;
    this.#font = getComputedStyle(this.#host).fontFamily;
    this.#canvas.width = this.#width * density;
    this.#canvas.height = this.#height * density;
    this.#canvas.getContext('2d')?.setTransform(density, 0, 0, density, 0, 0);
    this.seek(this.#played);
  }

  recolor(colors: HorizonColors) {
    this.#options = { ...this.#options, colors };
    this.seek(this.#played);
  }

  /** Another schedule: the line stretches or tightens to the new moment from wherever it is. */
  aim(now: number, next: number, ms: number) {
    cancelAnimationFrame(this.#aiming);
    const from = this.#view;
    const to = restView(now, next);
    const oldNext = this.#shownNext;
    this.#options = { ...this.#options, now, next };
    const step = (f: number) => {
      this.#view = betweenViews(from, to, f);
      this.#shownNext = lerp(oldNext, next, f);
      this.seek(this.#played);
    };
    if (!ms) return step(1);
    const start = performance.now();
    const tick = (t: number) => {
      const f = seg(t, start, start + ms);
      step(easeOut(f));
      if (f < 1) this.#aiming = requestAnimationFrame(tick);
    };
    this.#aiming = requestAnimationFrame(tick);
  }

  /** Play from where it is. `ended` runs at the end, not when it is stopped. */
  play(rate: number, ended: () => void) {
    this.stop();
    let last = performance.now();
    const tick = (t: number) => {
      // A slow frame slows the scene instead of skipping part of it.
      this.seek(this.#played + (Math.min(50, t - last) / 1000) * rate);
      last = t;
      if (this.#played < OPENING_S) this.#playing = requestAnimationFrame(tick);
      else ended();
    };
    this.#playing = requestAnimationFrame(tick);
  }

  stop() {
    cancelAnimationFrame(this.#playing);
    cancelAnimationFrame(this.#aiming);
    this.#view = restView(this.#options.now, this.#options.next);
    this.#shownNext = this.#options.next;
  }

  seek(p: number) {
    this.#played = Math.min(OPENING_S, Math.max(0, p));
    const frame = this.#draw(this.#played);
    if (frame) this.onFrame?.(this.#played, frame);
  }

  dispose() {
    this.stop();
    this.#resize.disconnect();
    this.#canvas.remove();
  }

  #draw(p: number): HorizonFrame | undefined {
    const g = this.#canvas.getContext('2d');
    const W = this.#width;
    const H = this.#height;
    if (!g || !W || !H) return;
    const { now, next, colors, small = false } = this.#options;
    const { from, tool } = this;
    /** The lights go down, the camera closes in, and at the end the waves flatten and the light comes up. */
    const film = easeInOut(seg(p, 0.1, 1));
    const zoom = easeInOut(seg(p, 0.35, 1.6));
    const arrival = easeInOut(seg(p, 3.3, 4.2));
    const waves = 1 - arrival;
    const at = travel(p, now, next);
    const view = openingView(p, this.#view, now, next);
    const span = W * (small ? 0.92 : 0.9);
    const X = (t: number) => W / 2 + ((t - view.centre) / view.width) * span;
    const T = (x: number) => view.centre + ((x - W / 2) / span) * view.width;
    const base = lerp(H * this.#options.base, H * (small ? 0.3 : 0.34), easeInOut(seg(p, 0.2, 1.5)));
    // Many days close together get lower waves, so they stay readable.
    const dense = Math.min(1, Math.max(0.35, 9 / (view.width / DAY)));
    const rise = lerp(this.#options.rise, small ? 26 : Math.min(110, H * 0.17), zoom) * waves * dense;
    const Y = (t: number) => base - sun(t) * rise;
    const line = mix(colors.line, colors.glow, film);
    const label = mix(colors.label, LABEL, film);
    const upcoming = mix(colors.next, WARM, film);

    g.globalAlpha = 1;
    g.clearRect(0, 0, W, H);

    // Sky and ground, only as far as the lights are down.
    const height = sun(at);
    const day = Math.min(1, Math.max(0, (height + 0.15) / 0.9));
    if (film) {
      g.globalAlpha = film;
      const sky = g.createLinearGradient(0, 0, 0, base);
      sky.addColorStop(0, css(mix(NIGHT, NOON, day * 0.75)));
      sky.addColorStop(1, css(mix(EVENING, mix(NOON, HAZE, 0.6), day)));
      g.fillStyle = sky;
      g.fillRect(0, 0, W, base + 1);
      const ground = g.createLinearGradient(0, base, 0, H);
      ground.addColorStop(0, css(mix(NIGHT, NOON, day * 0.5)));
      ground.addColorStop(1, css(INK));
      g.fillStyle = ground;
      g.fillRect(0, base, W, H - base);
    }

    // Stars wheel past with the hours and go out by day.
    const starlight = film * (1 - Math.min(1, Math.max(0, (height + 0.1) / 0.35)));
    if (starlight > 0.01) {
      g.fillStyle = '#dfe9f5';
      for (const s of STARS) {
        const x = (((s.x - ((at - now) / DAY) * 0.33 * s.depth) % 1) + 1) % 1;
        g.globalAlpha = starlight * s.light * 0.85;
        g.beginPath();
        g.arc(x * W, s.y * base * 0.96, s.size, 0, TAU);
        g.fill();
      }
    }

    // Every dawn on the way, and the one it arrives in.
    const x = X(at);
    const y = Y(at);
    const dawn = film * Math.exp(-(((height - 0.22) / 0.3) ** 2)) * 0.75 * waves + arrival;
    if (dawn > 0.01) {
      const light = g.createRadialGradient(x, base + 6, 0, x, base + 6, Math.max(W * 0.55, 260));
      light.addColorStop(0, css([255, 214, 170], 0.95));
      light.addColorStop(0.13, css(WARM, 0.62));
      light.addColorStop(0.3, css([235, 130, 110], 0.26));
      light.addColorStop(0.58, css(colors.glow, 0.13));
      light.addColorStop(1, css(colors.glow, 0));
      g.fillStyle = light;
      g.globalAlpha = dawn;
      g.fillRect(0, 0, W, base + 1);
      // Its reflection on the ground.
      g.save();
      g.globalAlpha = dawn * 0.35;
      g.translate(0, base * 2);
      g.scale(1, -1);
      g.fillRect(0, base * 2 - H, W, H - base);
      g.restore();
    }

    g.globalAlpha = lerp(0.5, 0.25, film);
    g.strokeStyle = css(line, 0.5);
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(0, base + 0.5);
    g.lineTo(W, base + 0.5);
    g.stroke();

    if (waves > 0.01) {
      const wave = (a: number, b: number) => {
        const path = new Path2D();
        path.moveTo(a, Y(T(a)));
        for (let px = a + 3; px < b; px += 3) path.lineTo(px, Y(T(px)));
        path.lineTo(b, Y(T(b)));
        return path;
      };
      const whole = wave(0, W);
      const start = Math.max(0, X(now));
      const covered = Math.min(W, x);
      const behind = covered > start ? wave(start, covered) : undefined;
      // Days above the horizon, nights fainter below it.
      for (const above of [true, false]) {
        g.save();
        g.beginPath();
        g.rect(0, above ? 0 : base, W, above ? base : H - base);
        g.clip();
        if (above) {
          const body = new Path2D(whole);
          body.lineTo(W, base);
          body.lineTo(0, base);
          const fill = g.createLinearGradient(0, base - rise, 0, base);
          fill.addColorStop(0, css(line, 0.13));
          fill.addColorStop(1, css(line, 0));
          g.globalAlpha = waves;
          g.fillStyle = fill;
          g.fill(body);
        }
        g.strokeStyle = css(line);
        g.globalAlpha = waves * (above ? 0.5 : 0.18);
        g.lineWidth = 1.4;
        g.stroke(whole);
        if (behind) {
          g.globalAlpha = waves * (above ? 1 : 0.6);
          g.lineWidth = 2.2;
          g.stroke(behind);
        }
        g.restore();
      }

      const font = this.#font;
      g.font = `500 ${small ? 10 : 11}px ${font}`;
      g.textAlign = 'center';
      g.fillStyle = css(label);
      g.globalAlpha = waves * 0.95;
      for (const tick of ticks(view)) g.fillText(tick.label, X(tick.at), base + (small ? 14 : 20));

      // The moment it will run.
      const nx = X(this.#shownNext);
      const ny = Y(this.#shownNext);
      const top = base - Math.max(rise, 24);
      g.globalAlpha = waves;
      g.strokeStyle = css(upcoming);
      g.fillStyle = css(upcoming, 0.18);
      g.lineWidth = 1.6;
      g.beginPath();
      g.arc(nx, ny, small ? 5 : 7, 0, TAU);
      g.fill();
      g.stroke();
      g.globalAlpha = waves * 0.6;
      g.setLineDash([2, 4]);
      g.beginPath();
      g.moveTo(nx, ny - (small ? 7 : 10));
      g.lineTo(nx, top - (small ? 10 : 20));
      g.stroke();
      g.setLineDash([]);
      g.globalAlpha = waves * (1 - film);
      g.fillStyle = css(upcoming);
      g.font = `600 ${small ? 11 : 12}px ${font}`;
      const edge = nx > W - 70;
      g.textAlign = edge ? 'right' : 'center';
      const moment = new Date(this.#shownNext);
      const time = moment.toLocaleTimeString('en', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
      g.fillText(
        `${moment.toLocaleDateString('en', { weekday: 'short' })} ${time}`,
        nx + (edge ? 8 : 0),
        top - (small ? 16 : 28),
      );
    }

    // What is left of the line ties the integration, the agent and the repository together.
    const reach = Math.min(210, W * 0.29);
    const tie = easeInOut(seg(p, 3.9, 4.7));
    if (tie) {
      const gap = small ? 26 : 58;
      const far = lerp(gap, reach - (small ? 20 : 30), tie);
      g.globalAlpha = 1;
      g.lineWidth = 1.6;
      g.strokeStyle = css(line, 0.75);
      for (const side of tool ? [-1, 1] : [1]) {
        g.beginPath();
        g.moveTo(x + side * gap, base + 0.5);
        g.lineTo(x + side * far, base + 0.5);
        g.stroke();
      }
      const spark = seg(p, 4.45, 5.25);
      if (spark > 0 && spark < 1) {
        g.fillStyle = '#fff';
        g.globalAlpha = Math.sin(spark * Math.PI);
        g.beginPath();
        g.arc(lerp(tool ? x - reach : x, x + reach, spark), base + 0.5, 3, 0, TAU);
        g.fill();
      }
    }

    // The prompt gathers into the orb.
    const size =
      lerp(small ? 8 : 11, small ? 22 : 46, arrival) * (1 + 0.35 * Math.sin(Math.PI * seg(p, 0.55, 1.1)));
    const oy = lerp(y, base, arrival);
    const gather = seg(p, 0, 1.05);
    if (from && gather > 0 && gather < 1) {
      const count = 110;
      g.fillStyle = css(line);
      for (let i = 0; i < count; i++) {
        const delay = (((i * 37) % count) / count) * 0.4;
        const f = easeInOut(seg(gather, delay, 1));
        const sx = from.x + 18 + ((i % 22) / 22) * Math.min(from.width - 36, 520);
        const sy = from.y + 20 + Math.floor(i / 22) * 18;
        g.globalAlpha = Math.min(1, p * 6) * (1 - f * 0.4);
        g.beginPath();
        g.arc(
          lerp(sx, x, f) + Math.sin(f * Math.PI) * (i % 2 ? 40 : -26),
          lerp(sy, oy, f),
          lerp(1.7, 1.1, f),
          0,
          TAU,
        );
        g.fill();
      }
    }
    const speed = Math.sin(Math.PI * seg(p, 0.8, 3.5));
    if (speed > 0.02) {
      g.fillStyle = css(line);
      for (let i = 1; i < 26; i++) {
        const t = at - view.width * 0.0085 * i * speed;
        if (t < now) break;
        g.globalAlpha = (1 - i / 26) * 0.55 * speed;
        g.beginPath();
        g.arc(X(t), Y(t), Math.max(0.6, size * 0.34 * (1 - i / 26)), 0, TAU);
        g.fill();
      }
    }

    // Room for the orb: the line fades out behind it, into the scene or into the page.
    const room = size * lerp(1.9, 1.28, arrival);
    const hole = g.createRadialGradient(x, oy, 0, x, oy, room);
    hole.addColorStop(0, css(INK, 0.95));
    hole.addColorStop(lerp(0.5, 0.93, arrival), css(INK, lerp(0.7, 0.95, arrival)));
    hole.addColorStop(1, css(INK, 0));
    g.fillStyle = hole;
    for (const [mode, alpha] of [
      ['destination-out', 1 - film],
      ['source-over', film],
    ] as const) {
      g.globalCompositeOperation = mode;
      g.globalAlpha = alpha;
      g.beginPath();
      g.arc(x, oy, room, 0, TAU);
      g.fill();
    }
    g.globalCompositeOperation = 'source-over';
    if (arrival > 0.02) {
      g.globalAlpha = arrival * 0.9;
      g.strokeStyle = css([255, 226, 196]);
      g.lineWidth = small ? 1 : 1.5;
      g.beginPath();
      g.arc(x, oy, size * 1.27, 0, TAU);
      g.stroke();
    }
    const dots = orbBetween(orbFrame('rest', 0), orbFrame('think', p * 1.6), seg(p, 0.5, 1.1));
    g.fillStyle = css(mix(line, [235, 255, 252], arrival * 0.5));
    for (let i = 0; i < ORB_DOTS; i++) {
      const dot = dots[i];
      if (!dot) continue;
      g.globalAlpha = dot.a;
      g.beginPath();
      g.arc(x + dot.x * size, oy + dot.y * size, Math.max(0.7, dot.r * size), 0, TAU);
      g.fill();
    }
    g.globalAlpha = 1;
    return { width: W, height: H, x, y: oy, reach, at };
  }
}
