import { expect, it } from 'vitest';
import { initialOffset } from './history.ts';

it('opens a long transcript at the latest exchange and keeps direct jumps and short chats intact', () => {
  expect(initialOffset(400, undefined)).toBe(388);
  expect(initialOffset(400, 'early')).toBe(0);
  expect(initialOffset(9, undefined)).toBe(0);
});
