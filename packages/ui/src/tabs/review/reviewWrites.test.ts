import type { GitOpResult, GitStatus, GitStatusEntry } from '@aieditor/shared';
import { expect, it, vi } from 'vitest';
import { createReviewWrites, latestStatus, projectedStatus } from './reviewWrites.ts';

const entry = (
  path: string,
  index: GitStatusEntry['index'] = 'unmodified',
  worktree: GitStatusEntry['worktree'] = 'modified',
): GitStatusEntry => ({ path, index, worktree });
const base: GitStatus = {
  repoId: 'repo',
  at: '1',
  clean: false,
  branch: { branch: 'main', oid: 'abc', upstream: null, ahead: 0, behind: 0 },
  entries: [entry('a'), entry('b', 'modified'), entry('c', 'untracked', 'untracked')],
  counts: { staged: 1, unstaged: 2, untracked: 1, conflicted: 0 },
};
const result = (status: GitStatus, ok = true): GitOpResult => ({
  ok,
  status,
  command: 'git',
  stdout: '',
  stderr: '',
  exitCode: ok ? 0 : 1,
});
function deferred() {
  let resolve!: (r: GitOpResult) => void;
  const promise = new Promise<GitOpResult>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function setup() {
  const writes = createReviewWrites();
  const get = () => writes.get('repo');
  const status = () => projectedStatus(latestStatus(base, get().confirmed), get());
  const hold = deferred();
  const stage = () => writes.stage('repo', { action: 'stage', paths: ['a'] }, () => hold.promise);
  const commit = vi.fn(async () =>
    result({ ...base, at: '4', branch: { ...base.branch, oid: 'next' }, entries: [entry('b')] }),
  );
  const push = vi.fn(async () =>
    result({ ...base, at: '5', branch: { ...base.branch, oid: 'next' }, entries: [entry('b')] }, false),
  );
  writes.edit('repo', '  my message  ');
  return { writes, get, status, hold, stage, commit, push };
}

it('checks files before staging returns, removes only staged changes on commit and orders push last', async () => {
  const { writes, status, hold, stage, commit, push, get } = setup();
  const queued = stage();
  expect(status().counts).toEqual({ staged: 2, unstaged: 1, untracked: 1, conflicted: 0 });
  const staged = status();
  const done = writes.commit(base, commit, push);
  expect(get().message).toBe('');
  expect(status().entries).toEqual([entry('b'), entry('c', 'untracked', 'untracked')]);
  expect(commit).not.toHaveBeenCalled();
  expect(await writes.commit(base, commit, push)).toBe(false);
  writes.edit('repo', 'next message');
  hold.resolve(result({ ...staged, at: '2' }));
  await queued;
  expect(await done).toBe(true);
  expect(commit).toHaveBeenCalledTimes(1);
  expect(push).toHaveBeenCalledTimes(1);
  expect(get().message).toBe('next message');
  expect(status().branch.oid).toBe('next');
  expect(get().progress).toBeUndefined();
});

it('stages all including untracked files, and rolls back a blocked commit without pushing a partial index', async () => {
  const { writes, status, hold, commit, push, get } = setup();
  const pending = writes.stage('repo', { action: 'stage' }, () => hold.promise);
  expect(status().counts).toEqual({ staged: 3, unstaged: 0, untracked: 0, conflicted: 0 });
  expect(status().entries[2]).toEqual(entry('c', 'added', 'unmodified'));
  const done = writes.commit(base, commit, push);
  expect(status().clean).toBe(true);
  hold.resolve(result(base, false));
  await pending;
  expect(await done).toBe(false);
  expect(commit).not.toHaveBeenCalled();
  expect(push).not.toHaveBeenCalled();
  expect(status()).toEqual(base);
  expect(get().message).toBe('  my message  ');
});

it('keeps new drafts isolated across checkouts and restores only an untouched draft after failure', async () => {
  const { writes, get, status, hold, push } = setup();
  const done = writes.commit(base, () => hold.promise, push);
  writes.edit('other', 'other message');
  writes.edit('repo', 'new draft');
  hold.resolve(result(base, false));
  expect(await done).toBe(false);
  expect(push).not.toHaveBeenCalled();
  expect(get().message).toBe('new draft');
  expect(writes.get('other').message).toBe('other message');
  expect(status()).toEqual(base);
});

it('keeps a later toggle over an earlier confirmation and accepts fresher watcher data', async () => {
  const { writes, status, hold, stage, get } = setup();
  const first = stage();
  const after = status();
  const second = deferred();
  const undo = writes.stage('repo', { action: 'unstage', paths: ['a'] }, () => second.promise);
  expect(status().entries).toEqual(base.entries);
  hold.resolve(result({ ...after, at: '2' }));
  await first;
  expect(status().entries).toEqual(base.entries);
  second.resolve(result({ ...base, at: '3' }));
  await undo;
  expect(status().at).toBe('3');
  expect(latestStatus({ ...base, at: '4' }, get().confirmed).at).toBe('4');
});

it('does not commit when a write loses its reply or the checkout changes', async () => {
  for (const r of [undefined, result({ ...base, branch: { ...base.branch, branch: 'other' } })]) {
    const { writes, commit, push } = setup();
    void writes.stage('repo', { action: 'stage' }, async () => r);
    expect(await writes.commit(base, commit, push)).toBe(false);
    expect(commit).not.toHaveBeenCalled();
  }
});

it('cancels the queued commit if Git staged fewer or more paths than shown', async () => {
  for (const entries of [
    base.entries,
    [entry('a', 'modified', 'unmodified'), entry('b', 'modified'), entry('extra', 'added', 'unmodified')],
  ]) {
    const { writes, stage, hold, commit, get } = setup();
    const blocked = vi.fn();
    const pending = stage();
    const done = writes.commit(base, commit, undefined, blocked);
    hold.resolve(result({ ...base, entries, at: '2' }));
    await pending;
    expect(await done).toBe(false);
    expect(blocked).toHaveBeenCalledOnce();
    expect(commit).not.toHaveBeenCalled();
    expect(get().message).toBe('  my message  ');
  }
});

it('preserves the original message on commit failure unless the user edited the next draft', async () => {
  for (const edited of [true, false]) {
    const { writes, hold, get, push } = setup();
    const done = writes.commit(base, () => hold.promise, push);
    if (edited) {
      writes.edit('repo', 'discard this');
      writes.edit('repo', '');
    }
    hold.resolve(result(base, false));
    expect(await done).toBe(false);
    expect(push).not.toHaveBeenCalled();
    expect(get().message).toBe(edited ? '' : '  my message  ');
  }
});

it('reconciles an unstage-all reply and releases its snapshot once the watcher catches up', async () => {
  const { writes, status, hold, get } = setup();
  const queued = writes.stage('repo', { action: 'unstage' }, () => hold.promise);
  expect(status().counts).toEqual({ staged: 0, unstaged: 2, untracked: 1, conflicted: 0 });
  const after = { ...status(), at: '2' };
  hold.resolve(result(after));
  await queued;
  writes.observed(base);
  expect(get().confirmed).toEqual(after);
  writes.observed(after);
  expect(get().confirmed).toBeUndefined();
});

it('protects the checkout from branch changes and early pushes during a queued commit', async () => {
  const { writes, status, hold, stage, commit } = setup();
  const queued = stage();
  const after = status();
  expect(writes.blocks('repo', 'git.checkout')).toBe(true);
  expect(writes.blocks('other', 'git.checkout')).toBe(false);
  const done = writes.commit(base, commit);
  expect(writes.blocks('repo', 'git.push')).toBe(true);
  expect(writes.blocks('repo', 'git.commit')).toBe(false);
  hold.resolve(result({ ...after, at: '2' }));
  await queued;
  expect(await done).toBe(true);
  expect(writes.blocks('repo', 'git.checkout')).toBe(false);
  expect(writes.blocks('repo', 'git.push')).toBe(false);
});

it('projects both paths of an unstaged rename before a rapid restage', async () => {
  const { writes, get, hold, commit } = setup();
  const rename = {
    ...base,
    entries: [{ ...entry('new', 'renamed', 'unmodified'), origPath: 'old' }],
    counts: { ...base.counts, unstaged: 0, untracked: 0 },
  };
  const reset = writes.stage('repo', { action: 'unstage', paths: ['new', 'old'] }, () => hold.promise);
  const split = projectedStatus(rename, get());
  expect(split.entries).toEqual([
    entry('old', 'unmodified', 'deleted'),
    entry('new', 'untracked', 'untracked'),
  ]);
  expect(split.counts).toEqual({ staged: 0, unstaged: 1, untracked: 1, conflicted: 0 });
  const add = deferred();
  const again = writes.stage('repo', { action: 'stage', paths: ['new'] }, () => add.promise);
  const after = projectedStatus(rename, get());
  expect(after.entries).toEqual([entry('old', 'unmodified', 'deleted'), entry('new', 'added', 'unmodified')]);
  const done = writes.commit(rename, commit);
  hold.resolve(result({ ...split, at: '2' }));
  await reset;
  add.resolve(result({ ...after, at: '3' }));
  await again;
  expect(await done).toBe(true);
});

it.each([true, false])(
  'accepts a nested repository recorded by Git without a slash (bulk %s)',
  async (bulk) => {
    const { writes, hold, commit } = setup();
    const nested = {
      ...base,
      entries: [{ ...entry('nested/', 'untracked', 'untracked'), nestedRepo: true }],
      counts: { ...base.counts, unstaged: 0, staged: 0 },
    };
    const pending = writes.stage(
      'repo',
      { action: 'stage', paths: bulk ? undefined : ['nested/'] },
      () => hold.promise,
    );
    const queued = writes.commit(nested, commit);
    hold.resolve(
      result({
        ...nested,
        at: '2',
        entries: [{ ...entry('nested', 'added', 'unmodified'), submodule: true }],
        counts: { ...nested.counts, untracked: 0, staged: 1 },
      }),
    );
    await pending;
    expect(await queued).toBe(true);
    expect(commit).toHaveBeenCalledOnce();
  },
);
