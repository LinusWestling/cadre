import type { GitDiffFile } from '@aieditor/shared';
import type { ReviewRevision } from '../../domains/git/data.ts';
import type { CommitPair } from '../../domains/git/reviewDiffs.ts';

export type Version = ReviewRevision | 'worktree';
export interface Source {
  path: string;
  version: Version;
}
export type Comparison =
  | 'unstaged'
  | { head: string | null }
  | { base: string }
  | CommitPair
  | { stash: number };

export function reviewSources(
  file: Pick<GitDiffFile, 'path' | 'oldPath' | 'status' | 'binary'>,
  comparison: Comparison,
) {
  let left: Version | null = 'index';
  let right: Version | null = 'worktree';
  if (comparison !== 'unstaged') {
    if ('head' in comparison) {
      left = comparison.head ? { commit: comparison.head } : null;
      right = 'index';
    } else if ('base' in comparison) {
      left = comparison;
    } else if ('stash' in comparison) {
      left = { stash: comparison.stash, parent: true };
      right = { stash: comparison.stash, parent: false };
    } else {
      left = comparison.from ? { commit: comparison.from } : null;
      right = { commit: comparison.to };
    }
  }
  const old = file.oldPath ?? file.path;
  return {
    before:
      !file.binary && left && file.status !== 'added' && file.status !== 'untracked'
        ? { path: old, version: left }
        : undefined,
    after: !file.binary && file.status !== 'deleted' ? { path: file.path, version: right } : undefined,
  };
}

export function versionLabel(version: Version) {
  if (version === 'worktree') return 'Working tree';
  if (version === 'index') return 'Index';
  if (version === 'conflict-base') return 'Merge base';
  if ('commit' in version) return version.commit.slice(0, 10);
  if ('base' in version) return `Base of ${version.base}`;
  return `stash@{${version.stash}}${version.parent ? ' · parent' : ''}`;
}
