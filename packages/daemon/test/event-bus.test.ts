import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventBus } from '../src/core/events.ts';

afterEach(() => vi.restoreAllMocks());

describe('EventBus', () => {
  it('takes one listener per module without a warning, and still warns about a leak', () => {
    const warn = vi.spyOn(process, 'emitWarning').mockImplementation(() => {});
    const bus = new EventBus();
    for (let i = 0; i < 11; i++) bus.onAny(() => {});
    expect(warn).not.toHaveBeenCalled();
    for (let i = 11; i < 31; i++) bus.onAny(() => {});
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
