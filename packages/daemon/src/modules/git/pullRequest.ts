import type { GitPullRequest, ParsedParams } from '@aieditor/shared';
import { planIssue } from '@aieditor/shared';
import { fail } from '../../core/errors.ts';
import type { RepoRef } from './action.ts';
import { runGit } from './runner.ts';
import { checkoutSnapshot, githubOrigin } from './task.ts';
import { taskProcess } from './taskProcess.ts';

type Lookup = ParsedParams<'git.pullRequest'>;
type Create = ParsedParams<'git.createPullRequest'>;

export function ciStatus(rollup: unknown): GitPullRequest['ci'] {
  if (!Array.isArray(rollup) || !rollup.length) return 'none';
  let pending = false;
  let unknown = false;
  let success = false;
  for (const check of rollup) {
    // CheckRun has status + conclusion. StatusContext has a single state.
    const value = check?.conclusion || check?.state || check?.status;
    if (
      ['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'STALE'].includes(
        value,
      )
    )
      return 'failed';
    if (['PENDING', 'EXPECTED', 'QUEUED', 'REQUESTED', 'WAITING', 'IN_PROGRESS'].includes(value))
      pending = true;
    else if (value === 'SUCCESS') success = true;
    else if (value !== 'NEUTRAL' && value !== 'SKIPPED') unknown = true;
  }
  return pending ? 'pending' : unknown ? 'unknown' : success ? 'passed' : 'none';
}

async function gh(repo: RepoRef, args: string[], signal: AbortSignal) {
  const result = await taskProcess(repo.path, 'gh', args, signal);
  if (result.code !== 0)
    fail('git_failed', result.stderr.trim() || 'GitHub CLI failed. Run gh auth login and try again.');
  return result.stdout.trim();
}

function json(raw: string) {
  try {
    return JSON.parse(raw);
  } catch {
    return fail('git_failed', 'GitHub CLI returned an unreadable response.');
  }
}

function pullUrl(github: string, number: number) {
  return `https://github.com/${github}/pull/${number}`;
}

export async function pullRequest(
  repo: RepoRef,
  p: Lookup,
  signal: AbortSignal,
): Promise<GitPullRequest | null> {
  if ((await githubOrigin(repo.path)) !== p.github) fail('conflict', 'The GitHub destination changed.');
  const raw = await gh(
    repo,
    [
      'pr',
      'list',
      '--repo',
      `github.com/${p.github}`,
      '--state',
      'open',
      '--head',
      p.branch,
      '--json',
      'number,headRefName,headRefOid,baseRefName,isCrossRepository,statusCheckRollup',
    ],
    signal,
  );
  const items = json(raw);
  if (!Array.isArray(items)) return fail('git_failed', 'Could not read the open pull requests.');
  const pr = items.find((item) => item?.headRefName === p.branch && !item.isCrossRepository);
  if (!pr) return null;
  if (
    !Number.isSafeInteger(pr.number) ||
    typeof pr.headRefOid !== 'string' ||
    typeof pr.baseRefName !== 'string'
  )
    return fail('git_failed', 'Could not read the pull request.');
  return {
    number: pr.number,
    url: pullUrl(p.github, pr.number),
    head: pr.headRefOid,
    base: pr.baseRefName,
    ci: ciStatus(pr.statusCheckRollup),
  };
}

/** Both the destination and exact commit are shown before confirmation. No staging, committing or force push. */
export async function createPullRequest(
  repo: RepoRef,
  p: Create,
  signal: AbortSignal,
): Promise<GitPullRequest> {
  if (p.branch === p.base || ['main', 'master'].includes(p.branch))
    return fail('bad_request', 'Create a feature branch in Code review first.');
  if (await pullRequest(repo, p, signal))
    return fail('conflict', 'This branch already has an open pull request.');
  const remote = `github.com/${p.github}`;
  const defaultBranch = json(await gh(repo, ['repo', 'view', remote, '--json', 'defaultBranchRef'], signal))
    ?.defaultBranchRef?.name;
  if (!defaultBranch || defaultBranch === p.branch)
    return fail('conflict', 'Choose a feature branch other than the default branch.');
  const snapshot = await checkoutSnapshot(repo);
  if (
    snapshot.github !== p.github ||
    snapshot.revision !== p.revision ||
    p.branch !== snapshot.branch ||
    !snapshot.head
  )
    return fail('conflict', 'The checkout or destination changed. Review the pull request again.');
  if (snapshot.blocked || !snapshot.status.clean)
    return fail('conflict', 'Commit or stash your changes in Code review first.');
  if (signal.aborted) return fail('conflict', 'Cancelled');
  const push = await runGit(
    repo.path,
    [
      '-c',
      'push.followTags=false',
      'push',
      '--no-force',
      'origin',
      `${snapshot.head}:refs/heads/${p.branch}`,
    ],
    { signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]) },
  ).catch(() => fail('git_failed', 'Push interrupted. Check the branch on GitHub.'));
  if (push.exitCode !== 0) return fail('git_failed', push.stderr.trim() || 'Could not push to origin.');
  let url: string;
  try {
    url = await gh(
      repo,
      [
        'pr',
        'create',
        '--repo',
        remote,
        '--head',
        p.branch,
        '--base',
        p.base,
        '--title',
        p.title,
        '--body',
        p.body,
      ],
      signal,
    );
  } catch (e) {
    return fail(
      'git_failed',
      `Pushed ${p.branch}, but could not confirm PR creation. ${e instanceof Error ? e.message : e}`,
    );
  }
  const number = Number(/\/pull\/(\d+)\/?$/.exec(url)?.[1]);
  if (!Number.isSafeInteger(number))
    return fail('git_failed', 'Branch pushed. Refresh to check the pull request on GitHub.');
  return { number, url: pullUrl(p.github, number), head: snapshot.head, base: p.base, ci: 'unknown' };
}

export function issuePage(raw: string, { github, limit }: ParsedParams<'git.listIssues'>) {
  const rows = json(raw);
  if (!Array.isArray(rows)) return fail('git_failed', 'Could not read GitHub issues.');
  const issues = rows.slice(0, limit).map((row) => {
    if (
      typeof row?.id !== 'string' ||
      !row.id ||
      typeof row.url !== 'string' ||
      row.url.toLowerCase() !== `https://github.com/${github}/issues/${row.number}`.toLowerCase()
    )
      return fail('git_failed', 'Invalid GitHub issue source.');
    const result = planIssue.safeParse({
      title: row.title,
      key: `github.com:${row.id}`,
      repo: github,
      number: row.number,
      url: row.url,
    });
    if (!result.success) return fail('git_failed', 'Could not read GitHub issue metadata.');
    return result.data;
  });
  return { issues, more: rows.length > limit };
}
export async function listIssues(path: string, p: ParsedParams<'git.listIssues'>, signal: AbortSignal) {
  const args = [
    'issue',
    'list',
    '--repo',
    `github.com/${p.github}`,
    '--state',
    'open',
    '--limit',
    String(p.limit + 1),
    '--json',
    'id,title,url,number',
  ];
  if (p.query) args.push('--search', p.query);
  return issuePage(await gh({ id: 'issues', path }, args, signal), p);
}
