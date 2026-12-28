import type { GitCommit, GitDiffFile } from '@aieditor/shared';
import { expect, it } from 'vitest';
import { ends, matchCommit, pickEnd, reverseEntry, reversePatch, singleCommit } from './comparison.ts';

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
