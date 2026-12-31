/* The time behind the horizon: what stretch of it is in view, and where the traveller is at each moment. */

export const DAY = 86_400_000;
/** How long the opening plays, in seconds. */
export const OPENING_S = 5.4;

const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
export const lerp = (a: number, b: number, f: number) => a + (b - a) * f;
/** How far `p` is through the stretch from `a` to `b`, 0 to 1. */
export const seg = (p: number, a: number, b: number) => clamp((p - a) / (b - a));
export const easeOut = (f: number) => 1 - (1 - f) ** 3;
export const easeInOut = (f: number) => (f < 0.5 ? 4 * f * f * f : 1 - (-2 * f + 2) ** 3 / 2);

/** Milliseconds across the picture, and the moment in its middle. */
export interface View {
  width: number;
  centre: number;
}

/** The whole wait, from now to a little past the next run. */
export function restView(now: number, next: number): View {
  const wait = Math.max(next - now, 3_600_000);
  return { width: wait * 1.24, centre: now + wait * 0.52 };
}

/** Between two views. Widths go by ratio, so a month and an hour both zoom evenly. */
export function betweenViews(a: View, b: View, f: number): View {
  return {
    width: Math.exp(lerp(Math.log(a.width), Math.log(b.width), f)),
    centre: lerp(a.centre, b.centre, f),
  };
}

/** Where the traveller is `p` seconds into the opening. */
export const travel = (p: number, now: number, next: number) => lerp(now, next, easeInOut(seg(p, 0.8, 3.5)));

/** The camera closes in from the whole wait to a little more than a day around the traveller. */
export function openingView(p: number, rest: View, now: number, next: number): View {
  const close = { width: Math.min(rest.width, DAY * 1.25), centre: travel(p, now, next) };
  return betweenViews(rest, close, easeInOut(seg(p, 0.35, 1.6)));
}

/** Height of the sun, -1 to 1: up at 07, down at 19. */
export function sun(t: number) {
  const d = new Date(t);
  return Math.cos(((d.getHours() + d.getMinutes() / 60 - 13) / 24) * Math.PI * 2);
}

export interface Tick {
  at: number;
  label: string;
}

/** Hours for less than about a day; else the days at noon, every other day or only Mondays when they get dense. */
export function ticks({ width, centre }: View): Tick[] {
  const from = centre - width / 2;
  const to = centre + width / 2;
  const days = width / DAY;
  const out: Tick[] = [];
  if (days <= 1.05) {
    const hours = days * 24;
    const step = (hours > 14 ? 3 : hours > 5 ? 1 : 0.5) * 3_600_000;
    // Local time, so the labels fall on whole hours in every time zone.
    const start = new Date(from).setHours(0, 0, 0, 0);
    for (let at = start + Math.ceil((from - start) / step) * step; at < to; at += step) {
      const d = new Date(at);
      const two = (n: number) => String(n).padStart(2, '0');
      out.push({ at, label: `${two(d.getHours())}:${two(d.getMinutes())}` });
    }
    return out;
  }
  const d = new Date(from);
  d.setHours(12, 0, 0, 0);
  for (; d.getTime() < to; d.setDate(d.getDate() + 1)) {
    if (days > 16 ? d.getDay() !== 1 : days > 9 && d.getDate() % 2) continue;
    const label =
      days > 16
        ? `${d.getDate()} ${d.toLocaleDateString('en', { month: 'short' })}`
        : d.toLocaleDateString('en', { weekday: 'short' });
    out.push({ at: d.getTime(), label });
  }
  return out;
}
