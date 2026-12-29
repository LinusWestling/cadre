import * as language from '@codemirror/language';
import { expect, it, vi } from 'vitest';
import { importChecks, importDefinition } from './importDefinition.ts';

vi.mock('@codemirror/language', async (original) => {
  const actual = await original<typeof language>();
  return { ...actual, ensureSyntaxTree: vi.fn(actual.ensureSyntaxTree) };
});

it('resumes one interrupted parse for different exports from the same imported file', async () => {
  const read = vi.fn(async () => 'export function save() {}\nexport function load() {}');
  const checks = importChecks('view.ts', read);
  const parse = vi.mocked(language.ensureSyntaxTree).mockReturnValueOnce(null);
  try {
    const lookups = ['save', 'load'].map((name) => checks.verify({ source: './actions', name }));
    expect(await Promise.all(lookups)).toEqual([true, true]);
    expect(read).toHaveBeenCalledTimes(1);
    expect(parse).toHaveBeenCalledTimes(2);
    expect(checks.loading()).toBe(false);
  } finally {
    parse.mockReset();
  }
});

it('stops parsing an imported file if the hover ends between passes', async () => {
  let live = true;
  const parse = vi.mocked(language.ensureSyntaxTree).mockImplementationOnce(() => {
    live = false;
    return null;
  });
  try {
    const target = { source: './actions', name: 'save' };
    expect(
      await importDefinition(
        'view.ts',
        target,
        async () => 'export function save() {}',
        () => live,
      ),
    ).toBeUndefined();
    expect(parse).toHaveBeenCalledTimes(1);
  } finally {
    parse.mockReset();
  }
});
