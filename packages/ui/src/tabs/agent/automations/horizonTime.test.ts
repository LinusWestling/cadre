import { describe, expect, it } from 'vitest';
import { DAY, OPENING_S, openingView, restView, sun, ticks, travel } from './horizonTime.ts';

const HOUR = 3_600_000;
/** A local moment, so the expectations hold in every time zone. */
const local = (day: number, hour = 0, minute = 0) => new Date(2026, 5, day, hour, minute, 0, 0).getTime();
const two = (n: number) => String(n).padStart(2, '0');
const clock = (at: number) => {
  const d = new Date(at);
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
};

describe('the traveller', () => {
  const now = local(15, 9);
  const next = now + 30 * HOUR;

  it('starts at now and arrives at the next run', () => {
    expect(travel(0, now, next)).toBe(now);
    expect(travel(0.8, now, next)).toBe(now);
    expect(travel(OPENING_S, now, next)).toBe(next);
    expect(travel(3.5, now, next)).toBe(next);
  });

  it('only ever moves forward', () => {
    let last = now;
    for (let p = 0; p <= OPENING_S; p += 0.05) {
      const at = travel(p, now, next);
      expect(at).toBeGreaterThanOrEqual(last);
      expect(at).toBeLessThanOrEqual(next);
      last = at;
    }
  });
});

describe('the view', () => {
  const now = local(15, 9);
  const next = now + 30 * HOUR;
  const rest = restView(now, next);

  it('shows a whole wait of at least an hour', () => {
    expect(restView(now, now + 10 * 60_000).width).toBe(restView(now, now + HOUR).width);
    expect(rest.width).toBeGreaterThan(next - now);
    expect(rest.centre).toBeGreaterThan(now);
    expect(rest.centre).toBeLessThan(next);
  });

  it('starts the opening on the resting view', () => {
    const start = openingView(0, rest, now, next);
    expect(start.centre).toBe(rest.centre);
    expect(Math.abs(start.width - rest.width) / rest.width).toBeLessThan(1e-12);
  });

  it('never shows more than the resting view while it closes in', () => {
    for (let p = 0; p <= OPENING_S; p += 0.02) {
      const view = openingView(p, rest, now, next);
      expect(view.width).toBeGreaterThan(0);
      expect(view.width).toBeLessThanOrEqual(rest.width * (1 + 1e-12));
      // The traveller is always in the picture.
      expect(view.centre).toBeGreaterThanOrEqual(now);
      expect(view.centre).toBeLessThanOrEqual(next);
    }
  });

  it('ends a little more than a day wide, on the next run', () => {
    const end = openingView(OPENING_S, rest, now, next);
    expect(end.centre).toBe(next);
    expect(Math.abs(end.width - DAY * 1.25) / (DAY * 1.25)).toBeLessThan(1e-12);
  });

  it('closes in on a short wait without going below a day and a quarter', () => {
    const soon = now + 2 * HOUR;
    const short = restView(now, soon);
    const end = openingView(OPENING_S, short, now, soon);
    expect(end.width).toBeCloseTo(Math.min(short.width, DAY * 1.25), 6);
    expect(end.width).toBeGreaterThan(0);
  });
});

describe('the ticks along the horizon', () => {
  const within = (view: { width: number; centre: number }, at: number) =>
    at >= view.centre - view.width / 2 && at < view.centre + view.width / 2;

  it('marks hours when less than a day is in view', () => {
    const view = { width: 20 * HOUR, centre: local(15, 9, 30) };
    const list = ticks(view);
    expect(list.length).toBeGreaterThan(3);
    let last = -Infinity;
    for (const tick of list) {
      expect(within(view, tick.at)).toBe(true);
      expect(tick.at).toBeGreaterThan(last);
      expect(tick.label).toBe(clock(tick.at));
      expect(tick.label).toMatch(/^\d\d:\d\d$/);
      // Whole hours, in local time.
      expect(new Date(tick.at).getMinutes()).toBe(0);
      last = tick.at;
    }
    // 20 hours: every third hour at most.
    for (let i = 1; i < list.length; i++) expect(list[i]!.at - list[i - 1]!.at).toBeLessThanOrEqual(3 * HOUR);
  });

  it('marks every day at noon when a few days are in view', () => {
    const view = { width: 5 * DAY, centre: local(15, 12) };
    const list = ticks(view);
    expect(list.length).toBeGreaterThanOrEqual(5);
    for (const tick of list) {
      const d = new Date(tick.at);
      expect(within(view, tick.at)).toBe(true);
      expect(d.getHours()).toBe(12);
      expect(tick.label).toBe(d.toLocaleDateString('en', { weekday: 'short' }));
    }
  });

  it('marks every other day when a fortnight is in view', () => {
    const view = { width: 12 * DAY, centre: local(15, 12) };
    const list = ticks(view);
    expect(list.length).toBeGreaterThan(3);
    for (const tick of list) {
      const d = new Date(tick.at);
      expect(d.getHours()).toBe(12);
      expect(d.getDate() % 2).toBe(0);
      expect(tick.label).toBe(d.toLocaleDateString('en', { weekday: 'short' }));
    }
  });

  it('marks Mondays with their date when months are in view', () => {
    const view = { width: 40 * DAY, centre: local(15, 12) };
    const list = ticks(view);
    expect(list.length).toBeGreaterThanOrEqual(4);
    for (const tick of list) {
      const d = new Date(tick.at);
      expect(d.getDay()).toBe(1);
      expect(d.getHours()).toBe(12);
      expect(tick.label).toBe(`${d.getDate()} ${d.toLocaleDateString('en', { month: 'short' })}`);
    }
  });
});

describe('the sun', () => {
  it('is up in the middle of the day and down in the middle of the night', () => {
    expect(sun(local(15, 13))).toBeGreaterThan(0.99);
    expect(sun(local(15, 10))).toBeGreaterThan(0);
    expect(sun(local(15, 23))).toBeLessThan(0);
    expect(sun(local(15, 1))).toBeLessThan(-0.99);
  });

  it('crosses the horizon at seven in the morning and seven in the evening', () => {
    expect(Math.abs(sun(local(15, 7)))).toBeLessThan(1e-9);
    expect(Math.abs(sun(local(15, 19)))).toBeLessThan(1e-9);
    expect(sun(local(15, 8))).toBeGreaterThan(0);
    expect(sun(local(15, 20))).toBeLessThan(0);
  });
});
