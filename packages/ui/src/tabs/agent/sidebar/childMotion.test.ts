import { expect, it } from 'vitest';
import { shouldAnimateChildren } from './childMotion.ts';

it('animates only pointer expansion, not collapse or keyboard activation', () => {
  expect(shouldAnimateChildren(true, 1)).toBe(true);
  expect(shouldAnimateChildren(false, 1)).toBe(false);
  expect(shouldAnimateChildren(true, 0)).toBe(false);
});
