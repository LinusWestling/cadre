import { expect, it } from 'vitest';
import { excerptKey, outputSessionName } from './outputMeta.ts';

it('shows the chat title and uses plain language for a missing title', () => {
  expect(outputSessionName('  Make chart  ')).toBe('Make chart');
  expect(outputSessionName(undefined)).toBe('Unknown chat');
  expect(outputSessionName(' ')).toBe('Unknown chat');
});

it('only peeks small Markdown outputs and invalidates the excerpt on project or file changes', () => {
  const file = {
    id: 'a',
    path: 'x.md',
    repoId: 'repo',
    kind: 'markdown',
    origin: 'agent-output',
    size: 1024,
    mtimeMs: 123,
  } as const;
  const key = excerptKey(file);
  expect(key).toBeTruthy();
  expect(excerptKey({ ...file, kind: 'html' })).toBeUndefined();
  expect(excerptKey({ ...file, size: 262145 })).toBeUndefined();
  expect(excerptKey({ ...file, mtimeMs: 124 })).not.toBe(key);
  expect(excerptKey({ ...file, repoId: 'new' })).not.toBe(key);
});
