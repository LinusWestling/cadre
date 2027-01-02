import { useLayoutEffect } from 'react';
import { expect, it, vi } from 'vitest';
import { feedShift, isArrival, useFeedMotion } from './feedMotion.ts';

const frame = (scroll: number, rows: [string, number][]) => ({ height: 100, scroll, rows: new Map(rows) });
it('compensates for a pinned append, even at the fixed history cap', () => {
  const before = frame(60, [
    ['a', 0],
    ['b', 80],
  ]);
  expect(
    feedShift(
      before,
      frame(140, [
        ['a', 0],
        ['b', 80],
        ['c', 160],
      ]),
    ),
  ).toBe(80);
  expect(
    feedShift(
      before,
      frame(60, [
        ['b', 0],
        ['c', 80],
      ]),
    ),
  ).toBe(80);
});
it('holds the same visible update when a new one arrives above a reader', () => {
  const before = frame(70, [
    ['b', 0],
    ['a', 80],
  ]);
  expect(
    feedShift(
      before,
      frame(70, [
        ['c', 0],
        ['b', 60],
        ['a', 140],
      ]),
    ),
  ).toBe(-60);
});

it('keeps the reading anchor when older rows change, with or without browser anchoring', () => {
  const before = frame(140, [
    ['a', 0],
    ['b', 80],
    ['c', 160],
  ]);
  expect(
    feedShift(
      before,
      frame(140, [
        ['b', 0],
        ['c', 80],
        ['d', 160],
      ]),
    ),
  ).toBe(80);
  expect(
    feedShift(
      before,
      frame(60, [
        ['b', 0],
        ['c', 80],
        ['d', 160],
      ]),
    ),
  ).toBe(0);
  expect(feedShift(before, frame(140, [['other', 160]]))).toBe(0);
});

it('marks new rows and requests, skipping first snapshots and older backfill', () => {
  expect(isArrival('12:01', undefined, false)).toBe(false);
  expect(isArrival('12:01', '12:02', false)).toBe(false);
  expect(isArrival('12:01', '12:01', false)).toBe(true);
  expect(isArrival('12:02', '12:01', false)).toBe(true);
  expect(isArrival('12:01', undefined, true)).toBe(true);
});

vi.mock('react', () => ({ useLayoutEffect: vi.fn(), useRef: (current: unknown) => ({ current }) }));
vi.mock('../../design/motion.ts', () => ({ reducedMotion: () => false, settle: 'linear' }));

it('marks new activity and requests without moving a reader away from older rows', () => {
  const scroller = { clientHeight: 100, scrollTop: 10 };
  const badge = vi.fn();
  const animate = vi.fn();
  const row = (at: string, top: number, ask = '') => ({
    dataset: { owner: 'one', at, ask },
    getBoundingClientRect: () => ({ top }),
    animate,
    querySelector: (key: string) => (key === '.am-new' ? { animate: badge } : null),
  });
  const entries = [row('12:00', 0)];
  const result = useFeedMotion(
    { following: false, scroller: { current: scroller } } as Parameters<typeof useFeedMotion>[0],
    true,
  );
  result.flow.current = {
    querySelectorAll: () => entries,
    offsetHeight: 200,
    getBoundingClientRect: () => ({ top: 0 }),
    animate,
  } as unknown as HTMLDivElement;
  const measure = vi.mocked(useLayoutEffect).mock.calls[0]![0];
  measure();
  entries.push(row('12:01', 100), row('12:02', 140, 'request'));
  measure();
  expect(badge).toHaveBeenCalledTimes(2);
  expect(animate).not.toHaveBeenCalled();
  expect(scroller.scrollTop).toBe(10);
});
