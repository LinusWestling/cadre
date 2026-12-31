import { expect, it } from 'vitest';
import { heldAfter } from './useHandover.ts';

const a = { key: 'a.md', value: { file: 'a' } };
const b = { key: 'b.md', value: { file: 'b' } };

it('keeps the current document while the next one loads, so the pane is never empty', () => {
  expect(heldAfter(a, b, true)).toBe(a);
});
it('takes over at once when there is nothing to wait for', () => {
  expect(heldAfter(a, b, false)).toBe(b);
});
it('follows a change within the same document without a wait, and settles', () => {
  const selection = { key: 'a.md', value: { file: 'a', line: 4 } };
  expect(heldAfter(a, selection, true)).toBe(selection);
  expect(heldAfter(a, { ...a }, true)).toBe(a);
});
