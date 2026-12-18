import { expect, it } from 'vitest';
import { trustOption } from './nativeTrust.ts';

it('names only known Claude trust choices without changing their meaning', () => {
  expect(trustOption('Yes, I trust this folder')).toBe('Trust this folder');
  expect(trustOption('Yes, proceed')).toBe('Trust this folder');
  expect(trustOption('No, exit')).toBe('Cancel task');
  expect(trustOption('No, inspect first')).toBe('No, inspect first');
});
