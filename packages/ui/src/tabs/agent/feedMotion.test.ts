import { expect, it } from 'vitest';
import { feedShift, isArrival } from './feedMotion.ts';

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
