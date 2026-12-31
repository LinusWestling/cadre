import { describe, expect, it } from 'vitest';
import { limitOptions } from './limitOptions.ts';

describe('limitOptions', () => {
  it('keeps saved thresholds in order and includes each preset only once', () => {
    expect(limitOptions('idleSleepMin', 45).map((o) => o.value)).toEqual([0, 10, 30, 45, 60, 120]);
    expect(limitOptions('idleSleepMin', 30).map((o) => o.value)).toEqual([0, 10, 30, 60, 120]);
  });

  it.each([
    ['idleSleepMin', 0, 'Never'],
    ['idleSleepMin', 30, 'After 30 min'],
    ['idleSleepMin', 90, 'After 90 min'],
    ['idleSleepMin', 120, 'After 2 h'],
    ['memoryLimitMb', 0, 'No limit'],
    ['memoryLimitMb', 2048, '2 GB'],
    ['memoryStopMb', 0, 'Never'],
    ['memoryStopMb', 6144, 'Above 6 GB'],
    ['memoryStopMb', 5500, 'Above 5500 MB'],
  ] as const)('keeps the numeric %s value %i for %s', (field, value, label) => {
    expect(limitOptions(field, value)).toContainEqual({ value, label });
  });
});
