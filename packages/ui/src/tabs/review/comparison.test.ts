import type { GitCommit, GitDiffFile } from '@aieditor/shared';
import { expect, it } from 'vitest';
import {
  ends,
  matchCommit,
  patchProgress,
  pickEnd,
  reverseEntry,
  reversePatch,
  singleCommit,
} from './comparison.ts';

const commit = {
  oid: 'head',
  parents: ['left', 'right'],
  subject: 'A change',
  author: 'Nora',
  refs: ['feat/sail'],
} as GitCommit;
it('uses the first parent, handles a root, and repoints the visible end after a swap', () => {
  const range = singleCommit(commit);
  expect(ends(range)).toEqual({ from: 'left', to: 'head' });
  const root = { ...commit, oid: 'root', parents: [] };
  expect(ends(singleCommit(root))).toEqual({ from: null, to: 'root' });
  expect(ends(pickEnd(singleCommit(root), 'to', commit))).toEqual(ends(range));
  expect(ends(pickEnd({ ...range, reversed: true }, 'to', root))).toEqual({ from: 'head', to: 'root' });
  expect(ends(pickEnd(range, 'from', commit))).toEqual({ from: 'head', to: 'head' });
  for (const q of ['HEAD', 'nora', 'Sail', ' Change ']) expect(matchCommit(commit, q)).toBe(true);
});
it('reverses rename paths, coordinates, counts and missing-newline markers without mutating Git data', () => {
  const file: GitDiffFile = {
    path: 'new',
    oldPath: 'old',
    binary: false,
    status: 'renamed',
    additions: 2,
    deletions: 1,
    hunks: [
      {
        header: '@@ -4 +7,2 @@ fn',
        id: 'h',
        oldStart: 4,
        newStart: 7,
        oldLines: 1,
        newLines: 2,
        lines: [
          { kind: 'del', text: 'a', oldNo: 4 },
          { kind: 'meta', text: 'no newline' },
          { kind: 'add', text: 'b', newNo: 7 },
          { kind: 'add', text: 'c', newNo: 8 },
        ],
      },
    ],
  };
  const back = reversePatch(file);
  expect(back).toMatchObject({
    path: 'old',
    oldPath: 'new',
    additions: 1,
    deletions: 2,
    hunks: [
      {
        header: '@@ -7,2 +4 @@ fn',
        lines: [
          { kind: 'del', oldNo: 7 },
          { kind: 'del', oldNo: 8 },
          { kind: 'add', newNo: 4 },
          { kind: 'meta' },
        ],
      },
    ],
  });
  expect(reversePatch(back)).toEqual(file);
  expect(reverseEntry({ path: 'a', status: 'added' }).status).toBe('deleted');
});

it('reverses a deletion larger than the JS argument limit followed by context', () => {
  const size = 150000;
  const lines: GitDiffFile['hunks'][number]['lines'] = Array.from({ length: size }, (_, i) => ({
    kind: 'del',
    oldNo: i + 1,
    text: 'line',
  }));
  lines.push({ kind: 'context', oldNo: size + 1, newNo: 1, text: 'tail' });
  const reversed = reversePatch({
    path: 'large',
    status: 'modified',
    binary: false,
    additions: 0,
    deletions: size,
    hunks: [
      {
        id: 'one',
        header: '@@ -1,150001 +1 @@',
        oldStart: 1,
        oldLines: size + 1,
        newStart: 1,
        newLines: 1,
        lines,
      },
    ],
  });
  expect(reversed.hunks[0]?.lines.at(-2)).toMatchObject({ kind: 'add', newNo: size });
  expect(reversed.hunks[0]?.lines.at(-1)).toMatchObject({ kind: 'context', text: 'tail' });
});

it('keeps partial totals marked when another file failed or returned no patch', () => {
  expect(patchProgress(2, 1, 1)).toMatchObject({ incomplete: true, failed: 0 });
  expect(patchProgress(2, 2, 1)).toEqual({
    incomplete: true,
    failed: 1,
    label: '1 of 2 patches read · 1 unavailable',
  });
  expect(patchProgress(2, 2, 2)).toMatchObject({ incomplete: false, failed: 0 });
});
