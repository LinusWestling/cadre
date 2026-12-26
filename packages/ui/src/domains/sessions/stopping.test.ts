import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStopper, STOP_AGAIN_MS } from './stopping.ts';

describe('stopping a session', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('is stopping from the press and asks once however often it is pressed', async () => {
    const stopper = createStopper();
    const cancel = vi.fn(async () => true);
    void stopper.press('a', cancel);
    expect(stopper.asked()).toBe('a');
    await stopper.press('a', cancel);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('gives the button back when the stop did not go through', async () => {
    const stopper = createStopper();
    await stopper.press('a', async () => false);
    expect(stopper.asked()).toBeUndefined();
  });

  it('can be asked again when the session still works later', async () => {
    const stopper = createStopper();
    await stopper.press('a', async () => true);
    vi.advanceTimersByTime(STOP_AGAIN_MS - 1);
    expect(stopper.asked()).toBe('a');
    vi.advanceTimersByTime(1);
    expect(stopper.asked()).toBeUndefined();
  });

  it('a late failure for one chat leaves the stop of another alone', async () => {
    const stopper = createStopper();
    let fail = (_: boolean) => {};
    const first = stopper.press('a', () => new Promise((r) => (fail = r)));
    void stopper.press('b', () => new Promise(() => {}));
    fail(false);
    await first;
    expect(stopper.asked()).toBe('b');
  });
});
