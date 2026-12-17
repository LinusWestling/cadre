import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { keepLooking } from './data.ts';

const doc = { visibilityState: 'visible' };
beforeEach(() => {
  doc.visibilityState = 'visible';
  vi.stubGlobal('document', doc);
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('looks again every 4 seconds, only on screen and never over an answer on its way', () => {
  const reload = vi.fn();
  let loading = false;
  const stop = keepLooking(reload, () => loading);
  vi.advanceTimersByTime(8_000);
  expect(reload).toHaveBeenCalledTimes(2);
  doc.visibilityState = 'hidden';
  vi.advanceTimersByTime(60_000);
  expect(reload).toHaveBeenCalledTimes(2);
  doc.visibilityState = 'visible';
  loading = true;
  vi.advanceTimersByTime(12_000);
  expect(reload).toHaveBeenCalledTimes(2);
  loading = false;
  vi.advanceTimersByTime(4_000);
  expect(reload).toHaveBeenCalledTimes(3);
  stop();
  vi.advanceTimersByTime(60_000);
  expect(reload).toHaveBeenCalledTimes(3);
});
