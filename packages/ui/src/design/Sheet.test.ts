import { describe, expect, it } from 'vitest';
import { pullDistance, sheetGesture } from './Sheet.tsx';

describe('sheet handle', () => {
  it('treats a small movement as a tap', () => {
    expect(sheetGesture(-3, 5)).toBe('tap');
  });

  it('dismisses on a deliberate downward swipe', () => {
    expect(sheetGesture(12, 48)).toBe('dismiss');
  });

  it('keeps the sheet open for upward, sideways, or short drags', () => {
    expect(sheetGesture(0, -70)).toBe('drag');
    expect(sheetGesture(-70, 50)).toBe('drag');
    expect(sheetGesture(0, 20)).toBe('drag');
  });
});

it('tracks the handle with resistance and never pulls the sheet above its rest position', () => {
  expect(pullDistance(-15, 300)).toBe(0);
  expect(pullDistance(15, 300)).toBeGreaterThan(13);
  expect(pullDistance(500, 300)).toBeLessThan(180);
});
