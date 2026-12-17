import { expect, it } from 'vitest';
import { outputSessionName } from './outputMeta.ts';

it('shows the chat title and uses plain language for a missing title', () => {
  expect(outputSessionName('  Make chart  ')).toBe('Make chart');
  expect(outputSessionName(undefined)).toBe('Unknown chat');
  expect(outputSessionName(' ')).toBe('Unknown chat');
});
