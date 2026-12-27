import { expect, it } from 'vitest';
import { backGesture } from './PhoneHeader.tsx';

it('commits only rightward pulls beyond threshold, ignoring diagonal, upward and short pulls', () => {
  expect(backGesture(120, 12, 390)).toBe(true);
  expect(backGesture(85, 1, 390)).toBe(false);
  expect(backGesture(180, 160, 390)).toBe(false);
  expect(backGesture(-150, 0, 390)).toBe(false);
  expect(backGesture(50, 0, 180)).toBe(false);
});
