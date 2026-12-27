import { afterEach, expect, it, vi } from 'vitest';
import { releaseAfterClose } from './drawer.ts';

afterEach(() => {
  vi.useRealTimers();
});

it('cancels the old disposal on reversal and releases after the next full close', () => {
  vi.useFakeTimers();
  const dispose = vi.fn();
  const reopen = releaseAfterClose(false, dispose);
  vi.advanceTimersByTime(150);
  reopen?.();
  releaseAfterClose(false, dispose);
  vi.advanceTimersByTime(299);
  expect(dispose).not.toHaveBeenCalled();
  vi.runAllTimers();
  expect(dispose).toHaveBeenCalledTimes(1);
});

it('disposes immediately for reduced motion', () => {
  const dispose = vi.fn();
  releaseAfterClose(true, dispose);
  expect(dispose).toHaveBeenCalledTimes(1);
});
