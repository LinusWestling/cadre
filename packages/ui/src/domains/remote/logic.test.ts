import { expect, it } from 'vitest';
import { pushStatus } from './logic.ts';

it('requires both subscription and explicit desktop approval for delivery', () => {
  expect(pushStatus(true, true)).toBe('on');
  expect(pushStatus(true, false)).toBe('pending');
  expect(pushStatus(true)).toBe('pending');
  expect(pushStatus(false, true)).toBe('off');
  expect(pushStatus(false, false)).toBe('off');
});
