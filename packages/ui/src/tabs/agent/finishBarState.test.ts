import type { GitDiffFile, PreviewItem, SessionSummary, WorktreeInfo } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { canFinish, changedWorktree, finishBar } from './finishBarState.ts';

const session = { state: 'done', origin: 'user' } as const;
const worktree: WorktreeInfo = {
  path: '/repo.wt/task',
  branch: 'task',
  head: 'abcd',
  isMain: false,
  locked: false,
  changed: 3,
  ahead: 1,
  baseBranch: 'main',
  repoId: 'worktree',
};
const image = (path: string, mtimeMs: number, patch: Partial<PreviewItem> = {}): PreviewItem => ({
  id: path,
  path,
  mtimeMs,
  kind: 'image',
  size: 12,
  origin: 'agent-output',
  repoId: 'worktree',
  sessionId: 'session',
  ...patch,
});

describe('finish bar', () => {
  it('requires an ended turn with no approval, running children or usage-paused children', () => {
    expect(canFinish(session, false, [])).toBe(true);
    expect(canFinish({ ...session, state: 'running' }, false, [])).toBe(false);
    expect(canFinish({ ...session, state: 'paused' }, false, [])).toBe(false);
    expect(canFinish({ ...session, origin: 'subagent' }, false, [])).toBe(false);
    expect(canFinish({ ...session, archived: true }, false, [])).toBe(false);
    expect(canFinish(session, true, [])).toBe(false);
    expect(canFinish(session, false, [{ state: 'running' } as SessionSummary])).toBe(false);
    expect(canFinish(session, false, [{ state: 'paused', usagePause: {} } as SessionSummary])).toBe(false);
  });

  it('requires a loaded, separate worktree with changes or commits ahead', () => {
    expect(changedWorktree([worktree], worktree.path, false)).toBe(worktree);
    expect(changedWorktree([worktree], worktree.path, true)).toBeUndefined();
    expect(changedWorktree([worktree], '/other', false)).toBeUndefined();
    expect(changedWorktree([{ ...worktree, isMain: true }], worktree.path, false)).toBeUndefined();
    expect(changedWorktree([{ ...worktree, changed: 0 }], worktree.path, false)?.ahead).toBe(1);
    expect(changedWorktree([{ ...worktree, ahead: 0 }], worktree.path, false)?.changed).toBe(3);
    expect(changedWorktree([{ ...worktree, changed: 0, ahead: 0 }], worktree.path, false)).toBeUndefined();
    expect(finishBar(undefined, undefined, undefined, [], 'session')).toBeNull();
  });

  it('shows what a merge would bring, else the session’s own totals, and offers the newest preview attributed to this session in this worktree', () => {
    const previews = [
      image('other.png', 10, { sessionId: 'other' }),
      image('old.png', 2),
      image('elsewhere.png', 20, { repoId: 'main' }),
      image('new.png', 3),
    ];
    const diff: GitDiffFile[] = [
      { path: 'a', status: 'modified', binary: false, additions: 2, deletions: 1, hunks: [] },
    ];
    expect(
      finishBar(worktree, { files: 3, additions: 12, deletions: 4 }, undefined, previews, 'session'),
    ).toMatchObject({
      title: '3 files changed +12 −4',
      context: 'In a separate worktree, not yet in main',
      mergeLabel: 'Merge into main',
      preview: { path: 'new.png' },
    });
    expect(
      finishBar(worktree, { files: 1, additions: 5, deletions: 3 }, diff, previews, 'none'),
    ).toMatchObject({
      title: '1 file changed +2 −1',
      preview: undefined,
    });
    // Committed, then undone by hand: nothing is left, whatever the session's own edits add up to.
    expect(finishBar(worktree, { files: 1, additions: 2, deletions: 2 }, [], previews, 'none')).toMatchObject(
      {
        title: 'No files changed',
      },
    );
  });
});
