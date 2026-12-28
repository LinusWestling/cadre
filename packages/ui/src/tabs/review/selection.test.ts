import type { GitFileState, GitStatusEntry } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { changedFiles, changeTargets } from './changes.ts';
import {
  filesStep,
  keepSelection,
  openStep,
  type ReviewItem,
  requested,
  requestedBase,
  stageStep,
  step,
} from './selection.ts';

const entry = (path: string, index: GitFileState, worktree: GitFileState): GitStatusEntry =>
  ({ path, index, worktree }) as GitStatusEntry;

// a.ts: unstaged only · b.ts: staged and unstaged · c.ts: staged only
const changes = changedFiles(
  [
    entry('a.ts', 'unmodified', 'modified'),
    entry('b.ts', 'modified', 'modified'),
    entry('c.ts', 'added', 'unmodified'),
  ],
  '',
);
const byPath = new Map(changes.map((c) => [c.path, c]));

describe('step', () => {
  it('moves and stops at the ends', () => {
    expect(step(changes, { path: 'a.ts', side: 'unstaged' }, 1)).toEqual({ path: 'b.ts', side: 'unstaged' });
    expect(step(changes, { path: 'c.ts', side: 'staged' }, 1)).toEqual({ path: 'c.ts', side: 'staged' });
    expect(step(changes, { path: 'a.ts', side: 'unstaged' }, -1)).toEqual({ path: 'a.ts', side: 'unstaged' });
  });
  it('starts at the first file without a selection, and gives nothing for an empty list', () => {
    expect(step(changes, null, 1)).toEqual({ path: 'a.ts', side: 'unstaged' });
    expect(step([], null, 1)).toBeNull();
  });
});

describe('keepSelection', () => {
  it('keeps the same object while it is still valid', () => {
    const sel = { path: 'b.ts', side: 'staged' as const };
    expect(keepSelection(changes, sel, 'changes', byPath)).toBe(sel);
  });
  it('moves to the side the file still has after staging', () => {
    expect(keepSelection(changes, { path: 'c.ts', side: 'unstaged' }, 'changes', byPath)).toEqual({
      path: 'c.ts',
      side: 'staged',
    });
  });
  it('picks the first file when the selected one is gone, and clears on an empty list', () => {
    expect(keepSelection(changes, { path: 'gone.ts', side: 'unstaged' }, 'changes', byPath)).toEqual({
      path: 'a.ts',
      side: 'unstaged',
    });
    expect(keepSelection([], { path: 'a.ts', side: 'unstaged' }, 'changes', byPath)).toBeNull();
  });
  it('checks base selections against the base list and leaves the file browser alone', () => {
    const base: ReviewItem[] = [{ path: 'x.ts', side: 'base', letter: 'M', cls: 'M' }];
    const sel = { path: 'x.ts', side: 'base' as const };
    expect(keepSelection(base, sel, 'base', byPath)).toBe(sel);
    expect(keepSelection(base, { path: 'a.ts', side: 'unstaged' }, 'base', byPath)).toEqual(sel);
    const any = { path: 'whatever', side: 'unstaged' as const };
    expect(keepSelection([], any, 'files', byPath)).toBe(any);
  });
});

describe('stageStep', () => {
  it('stages an unstaged file and moves to the next unstaged one', () => {
    expect(stageStep(changes, { path: 'a.ts', side: 'unstaged' }, byPath)).toEqual({
      action: 'stage',
      paths: ['a.ts'],
      next: { path: 'b.ts', side: 'unstaged' },
    });
  });
  it('unstages a staged file and moves back when it was the last one', () => {
    expect(stageStep(changes, { path: 'c.ts', side: 'staged' }, byPath)).toEqual({
      action: 'unstage',
      paths: ['c.ts'],
      next: { path: 'b.ts', side: 'staged' },
    });
  });
  it('does nothing for base or stale selections', () => {
    expect(stageStep(changes, { path: 'a.ts', side: 'base' }, byPath)).toBeNull();
    expect(stageStep(changes, { path: 'a.ts', side: 'staged' }, byPath)).toBeNull();
    expect(stageStep(changes, null, byPath)).toBeNull();
  });
});

describe('requested', () => {
  it('loads the first requested base file even when the sidebar is sorted differently', () => {
    const files = [{ path: 'a.ts' }, { path: 'z.ts' }];
    expect(requestedBase(['missing', 'z.ts', 'a.ts'], files)).toEqual({ path: 'z.ts', side: 'base' });
  });
  it('prefers the requested side, else the side the first file has', () => {
    expect(requested({ paths: ['c.ts', 'b.ts'], side: 'unstaged' }, byPath)).toEqual({
      path: 'b.ts',
      side: 'unstaged',
    });
    expect(requested({ paths: ['c.ts'], side: 'unstaged' }, byPath)).toEqual({
      path: 'c.ts',
      side: 'staged',
    });
    expect(requested({ paths: ['nope.ts'], side: 'staged' }, byPath)).toBeNull();
  });
});

describe('openStep', () => {
  const want = { repoId: 'wt1', branch: 'wt/feature', base: 'main' };
  it('compares with the base only once the requested repo and branch are shown', () => {
    expect(openStep(want, 'main-repo', 'main')).toBe('wait');
    expect(openStep(want, 'wt1', null)).toBe('wait');
    expect(openStep(want, 'wt1', 'wt/feature')).toBe('base');
  });
  it('treats a files request as files, whatever repo is shown', () => {
    expect(openStep({ paths: ['a.ts'], side: 'unstaged' }, undefined, null)).toBe('files');
  });
});

describe('filesStep', () => {
  const want = { paths: ['x.ts', 'b.ts'], side: 'unstaged' as const };
  const gone = { paths: ['done.ts'], side: 'unstaged' as const };
  const o = {
    ready: true,
    sidebar: 'changes' as const,
    changeByPath: byPath,
    base: 'main',
    baseFiles: undefined,
  };
  it('waits until the checkout on screen is the one that was asked for', () => {
    expect(filesStep(want, { ...o, ready: false })).toEqual({ do: 'wait' });
  });
  it('picks an uncommitted change, from any list', () => {
    expect(filesStep(want, o)).toEqual({ do: 'pick', sel: { path: 'b.ts', side: 'unstaged' } });
    expect(filesStep(want, { ...o, sidebar: 'files' })).toEqual({ do: 'list', sidebar: 'changes' });
  });
  it('shows work that was committed against the branch the copy was made from', () => {
    expect(filesStep(gone, o)).toEqual({ do: 'list', sidebar: 'base' });
    expect(filesStep(gone, { ...o, sidebar: 'base' })).toEqual({ do: 'wait' });
    expect(filesStep(gone, { ...o, sidebar: 'base', baseFiles: [{ path: 'done.ts' }] })).toEqual({
      do: 'pick',
      sel: { path: 'done.ts', side: 'base' },
    });
  });
  it('gives up quietly when the file is nowhere to be found', () => {
    expect(filesStep(gone, { ...o, base: undefined })).toEqual({ do: 'pick', sel: null });
    expect(filesStep(gone, { ...o, sidebar: 'base', baseFiles: [] })).toEqual({ do: 'pick', sel: null });
  });
});

it('keeps the original path on the renamed side only, including intent-to-add renames', () => {
  const files = changedFiles(
    [
      { ...entry('new.ts', 'unmodified', 'renamed'), origPath: 'old.ts' },
      { ...entry('other.ts', 'renamed', 'modified'), origPath: 'first.ts' },
    ],
    '',
  );
  expect(changeTargets(files)).toEqual([
    { side: 'unstaged', path: 'new.ts', oldPath: 'old.ts' },
    { side: 'unstaged', path: 'other.ts' },
    { side: 'staged', path: 'other.ts', oldPath: 'first.ts' },
  ]);
});
