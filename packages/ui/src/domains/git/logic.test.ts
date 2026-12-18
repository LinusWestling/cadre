import { describe, expect, it } from 'vitest';
import { baseName, branchRows, canOpenFolder, checkoutBranch, dirName, pollPullRequest } from './logic.ts';

describe('canOpenFolder', () => {
  it('offers the native folder flow to desktop clients only', () => {
    expect(canOpenFolder('desktop')).toBe(true);
    expect(canOpenFolder('device')).toBe(false);
    expect(canOpenFolder(null)).toBe(false);
  });
});

describe('baseName', () => {
  it('takes the last segment', () => {
    expect(baseName('src/app/main.ts')).toBe('main.ts');
    expect(baseName('README.md')).toBe('README.md');
  });
  it('keeps the slash of a directory entry', () => {
    expect(baseName('packages/app/')).toBe('app/');
  });
  it('splits on either separator (Windows)', () => {
    expect(baseName('C:\\x\\b.png')).toBe('b.png');
    expect(baseName('src\\a.ts')).toBe('a.ts');
  });
});

describe('dirName', () => {
  it('is the parent folder, or . at the top', () => {
    expect(dirName('src/app/main.ts')).toBe('src/app');
    expect(dirName('README.md')).toBe('.');
    expect(dirName('packages/app/')).toBe('packages');
  });
});

describe('checkoutBranch', () => {
  const wts = [
    { path: '/dev/app', branch: 'main' },
    { path: '/dev/app.wt/fix-x', branch: 'wt/fix-x' },
    { path: '/dev/app.wt/detached', branch: null },
  ];
  it('finds the branch of the checkout a session works in, main checkout included', () => {
    expect(checkoutBranch(wts, '/dev/app')).toBe('main');
    expect(checkoutBranch(wts, '/dev/app.wt/fix-x/')).toBe('wt/fix-x');
  });
  it('is null for a detached HEAD and undefined for an unknown checkout', () => {
    expect(checkoutBranch(wts, '/dev/app.wt/detached')).toBeNull();
    expect(checkoutBranch(wts, '/elsewhere')).toBeUndefined();
  });
});

describe('branchRows', () => {
  const b = (name: string, date?: string, extra: { remote?: boolean; worktreePath?: string } = {}) => ({
    name,
    remote: extra.remote ?? false,
    ...(extra.worktreePath ? { worktreePath: extra.worktreePath } : {}),
    ...(date ? { lastCommit: { date } } : {}),
  });
  it('puts the session branch first, then the most recent commits, then by name; no remotes', () => {
    const rows = branchRows(
      [
        b('main', '2026-12-01'),
        b('feat/a', '2026-12-10'),
        b('origin/main', '2026-12-11', { remote: true }),
        b('wt/x', '2026-12-05', { worktreePath: '/dev/app.wt/x' }),
        b('old'),
        b('aaa'),
      ],
      'wt/x',
    );
    expect(rows.map((r) => r.name)).toEqual(['wt/x', 'feat/a', 'main', 'aaa', 'old']);
    expect(rows[0]).toEqual({ name: 'wt/x', current: true, inWorktree: false });
    expect(rows.filter((r) => r.current)).toHaveLength(1);
  });
  it('marks branches held by another worktree', () => {
    const rows = branchRows(
      [b('main', '2026-12-01'), b('wt/y', '2026-12-02', { worktreePath: '/w/y' })],
      'main',
    );
    expect(rows.find((r) => r.name === 'wt/y')?.inWorktree).toBe(true);
  });
  it('marks nothing current for a detached HEAD', () => {
    expect(branchRows([b('main')], null).some((r) => r.current)).toBe(false);
  });
});

it('polls a successful empty PR lookup, and pauses while pending or disabled', () => {
  expect(pollPullRequest(null, false)).toBe(true);
  expect(pollPullRequest(undefined, false)).toBe(false);
  expect(pollPullRequest(null, true)).toBe(false);
});
