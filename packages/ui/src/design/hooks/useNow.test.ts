import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { tickWhileVisible } from './useNow.ts';

let doc: EventTarget & { visibilityState: string };
const show = (state: string) => {
  doc.visibilityState = state;
  doc.dispatchEvent(new Event('visibilitychange'));
};
beforeEach(() => {
  doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  vi.stubGlobal('document', doc);
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('ticks only on screen, and at once on return', () => {
  const tick = vi.fn();
  const off = tickWhileVisible(1000, tick);
  vi.advanceTimersByTime(2000);
  expect(tick).toHaveBeenCalledTimes(3);
  show('hidden');
  expect(vi.getTimerCount()).toBe(0);
  vi.advanceTimersByTime(60_000);
  expect(tick).toHaveBeenCalledTimes(3);
  show('visible');
  expect(tick).toHaveBeenCalledTimes(4);
  vi.advanceTimersByTime(1000);
  expect(tick).toHaveBeenCalledTimes(5);
  off();
  show('visible');
  vi.advanceTimersByTime(5000);
  expect(tick).toHaveBeenCalledTimes(5);
});
