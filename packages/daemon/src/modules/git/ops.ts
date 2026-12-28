import type { GitOpResult, GitStash } from '@aieditor/shared';
import { fail } from '../../core/errors.ts';
import { act, type RepoRef } from './action.ts';
import { git } from './runner.ts';

export { opResult, type RepoRef } from './action.ts';
export { type DiffQuery, diffFiles, diffList, discard, readDiff, stage, unstage } from './changes.ts';
export { fullStatus, gitDirs, isDirty } from './checkoutStatus.ts';
export { activity, log, showFile } from './history.ts';
export { conflicts, merge, mergeAbort, mergePreview, resolve } from './merge.ts';
export { branches, checkout, createBranch, deleteBranch } from './refs.ts';

/* -------------------------------------------------------- commit / remotes */

export async function commit(
  repo: RepoRef,
  message: string,
  opts: { amend?: boolean | undefined },
): Promise<GitOpResult> {
  const args = ['commit'];
  if (opts.amend) args.push('--amend');
  args.push('-F', '-');
  return act(repo, args, { input: message, display: `git ${args.slice(0, -2).join(' ')}`.trim() });
}

export const fetchRemote = (repo: RepoRef, remote?: string): Promise<GitOpResult> =>
  act(repo, ['fetch', '--prune', ...(remote ? [remote] : [])], { net: true });

export const pull = (repo: RepoRef, ffOnly?: boolean): Promise<GitOpResult> =>
  act(repo, ['pull', ffOnly ? '--ff-only' : '--no-rebase', '--no-edit'], {
    net: true,
    display: ffOnly ? 'git pull --ff-only' : 'git pull',
  });

export async function push(
  repo: RepoRef,
  opts: { setUpstream?: boolean | undefined; remote?: string | undefined },
) {
  const args = ['push'];
  if (opts.setUpstream) {
    const head = await git(repo.path, ['symbolic-ref', '--short', '-q', 'HEAD']).catch(() => '');
    if (!head.trim()) fail('bad_request', 'cannot set an upstream on a detached HEAD');
    args.push('-u', opts.remote ?? 'origin', head.trim());
  } else if (opts.remote) {
    args.push(opts.remote);
  }
  // Never force: there is deliberately no force flag (D10).
  return act(repo, args, { net: true });
}

/* ----------------------------------------------------------------- stash */

const FS = '\x1f';

export async function stashList(repo: RepoRef): Promise<GitStash[]> {
  const out = await git(repo.path, ['stash', 'list', '--format=%gd%x1f%gs%x1f%cI']);
  const res: GitStash[] = [];
  for (const line of out.split('\n')) {
    if (!line) continue;
    const [ref = '', msg = '', date = ''] = line.split(FS);
    const idx = /\{(\d+)\}/.exec(ref);
    res.push({
      index: idx ? Number(idx[1]) : res.length,
      ref,
      message: msg.replace(/^On [^:]+: /, ''),
      date,
    });
  }
  return res;
}

export const stashPush = (
  repo: RepoRef,
  message?: string,
  includeUntracked?: boolean,
): Promise<GitOpResult> => {
  const args = ['stash', 'push'];
  if (includeUntracked) args.push('-u');
  if (message) args.push('-m', message);
  return act(repo, args);
};
export const stashPop = (repo: RepoRef, index: number) => act(repo, ['stash', 'pop', `stash@{${index}}`]);
export const stashApply = (repo: RepoRef, index: number) => act(repo, ['stash', 'apply', `stash@{${index}}`]);
export const stashDrop = (repo: RepoRef, index: number) => act(repo, ['stash', 'drop', `stash@{${index}}`]);
