import { copyFile, open, rename, rm } from 'node:fs/promises';
import { fail } from '../../core/errors.ts';
import { opResult, type RepoRef } from './action.ts';
import { fullStatus } from './checkoutStatus.ts';
import { git, runGit } from './runner.ts';
import { checkoutSnapshot } from './task.ts';

/**
 * Hold Git's per-worktree index lock across validation and the write. A normal switch or add
 * outside the daemon also needs this lock. Git operates on the private copy, so we can still
 * compare the original index with the confirmation before publishing any staged changes.
 */
async function lockedIndex<T>(repo: RepoRef, run: (env: { GIT_INDEX_FILE: string }) => Promise<T>) {
  const index = (
    await git(repo.path, ['rev-parse', '--path-format=absolute', '--git-path', 'index'])
  ).trimEnd();
  const lock = `${index}.lock`;
  const file = await open(lock, 'wx').catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'EEXIST') return fail('conflict', 'Git is busy in this checkout. Try again.');
    throw e;
  });
  try {
    await file.close();
    await copyFile(index, lock);
    const result = await run({ GIT_INDEX_FILE: lock });
    // Publish even a conflicted merge so Code review can resolve it.
    await rename(lock, index);
    return result;
  } catch (e) {
    await rm(lock, { force: true });
    throw e;
  }
}

export async function commitTask(repo: RepoRef, message: string, revision: string) {
  const cwd = repo.path;
  const { result, tree, branch, head } = await lockedIndex(repo, async (env) => {
    const snapshot = await checkoutSnapshot(repo);
    const { branch, head, status } = snapshot;
    if (snapshot.revision !== revision || snapshot.blocked || !branch || !head || status.clean)
      return fail('conflict', 'The worktree changed. Review the merge again.');

    // Already-staged deletions and renames need no pathspec. Stage only the reviewed paths.
    const paths = status.entries.filter((e) => e.worktree !== 'unmodified').map((e) => e.path);
    if (paths.length) {
      await git(cwd, ['--literal-pathspecs', 'add', '--pathspec-from-file=-', '--pathspec-file-nul'], {
        env,
        input: `${paths.join('\0')}\0`,
      });
    }
    const tree = (await git(cwd, ['write-tree'], { env })).trim();
    if ((await checkoutSnapshot(repo)).revision !== revision)
      return fail('conflict', 'The worktree changed during staging. Review the merge again.');
    const result = await runGit(cwd, ['commit', '-F', '-'], { env, input: message });
    return { result, tree, branch, head };
  });

  // Hooks may change the index. Check the exact object we hand to the caller, including its parent.
  const op = await opResult(repo, result, 'git commit');
  if (!op.ok) return op;
  const oid = op.status?.branch.oid;
  if (
    !op.status?.clean ||
    op.status.operation ||
    op.status.branch.branch !== branch ||
    !oid ||
    (await git(cwd, ['show', '-s', '--format=%T %P', oid])).trim() !== `${tree} ${head}`
  )
    return fail('conflict', 'Committed, but the worktree changed. Review it before merging.');
  return op;
}

export async function mergeInto(repo: RepoRef, ref: string, expectedBranch: string) {
  const result = await lockedIndex(repo, async (env) => {
    const target = await fullStatus(repo);
    if (target.operation || target.branch.branch !== expectedBranch)
      return fail('conflict', 'The target checkout changed. Review it before merging.');
    return runGit(repo.path, ['merge', '--no-edit', ref], { env });
  });
  const op = await opResult(repo, result);
  if (op.ok && op.status?.branch.branch !== expectedBranch)
    return fail('conflict', 'The target checkout changed during the merge. Check the result in Code review.');
  return op;
}
