import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { GitTaskChecks, GitTaskResult } from '@aieditor/shared';
import type { RepoRef } from './action.ts';
import { fullStatus } from './checkoutStatus.ts';
import { git, runGit } from './runner.ts';

const CHECK_NAMES = ['typecheck', 'lint', 'test', 'check:boundaries'];

/** Only discover scripts. Project files can never grant trust or supply command-line arguments. */
export async function checkPlan(cwd: string) {
  const scripts: GitTaskChecks['scripts'] = [];
  const hash = createHash('sha256');
  for (const name of ['package.json', '.npmrc']) {
    const file = path.join(cwd, name);
    try {
      const st = await lstat(file);
      if (!st.isFile() || st.size > 1_000_000) return { scripts: [], key: '' };
      const raw = await readFile(file, 'utf8');
      hash.update(name).update(raw);
      if (name === 'package.json') {
        const pkg = JSON.parse(raw);
        for (const name of CHECK_NAMES) {
          const script = pkg?.scripts?.[name];
          if (typeof script === 'string' && script.trim()) scripts.push({ name, script });
        }
      }
    } catch (e) {
      if (name !== '.npmrc' || (e as NodeJS.ErrnoException).code !== 'ENOENT')
        return { scripts: [], key: '' };
    }
  }
  return { scripts, key: hash.digest('hex') };
}

/** A push must have one unambiguous destination. Never return credentials to the client. */
export async function githubOrigin(cwd: string): Promise<string | undefined> {
  const r = await runGit(cwd, ['remote', 'get-url', '--push', '--all', 'origin']);
  const match =
    /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(
      r.stdout.trim(),
    );
  return match?.[1];
}

/** Bound work even if a writer appends during the read. Large untracked files still count as files. */
async function newLines(cwd: string, untracked: Map<string, number>) {
  let remaining = 8_000_000;
  let files = 500;
  let partial = false;
  let additions = 0;
  for (const [name, size] of untracked) {
    if (!size) continue;
    if (size === -1) {
      additions++;
      continue;
    }
    if (size > Math.min(1_000_000, remaining) || files <= 0) {
      partial = true;
      continue;
    }
    remaining -= size;
    files--;
    const file = await open(path.join(cwd, name), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch(
      () => undefined,
    );
    if (!file) {
      partial = true;
      continue;
    }
    try {
      const buf = Buffer.allocUnsafe(size);
      const { bytesRead } = await file.read(buf, 0, size, 0);
      if (bytesRead !== size) {
        partial = true;
        continue;
      }
      if (buf.subarray(0, 8000).includes(0)) continue;
      for (const byte of buf) if (byte === 10) additions++;
      if (buf.at(-1) !== 10) additions++;
    } finally {
      await file.close();
    }
  }
  return { partial, additions };
}

/** Content identity for checks and confirmations. File counts and even Git status can stay identical across edits. */
export async function checkoutSnapshot(repo: RepoRef) {
  const cwd = repo.path;
  const [status, plan, github] = await Promise.all([fullStatus(repo), checkPlan(cwd), githubOrigin(cwd)]);
  const { branch, oid: head } = status.branch;
  const hash = createHash('sha256').update(
    JSON.stringify([repo.id, branch, head, status.operation, plan.key, github]),
  );
  if (status.counts.staged || status.counts.conflicted) {
    hash.update(await git(cwd, ['diff', '--cached', '--raw', '--no-abbrev', '-z']));
  }
  const untracked = new Map<string, number>();
  for (const entry of status.entries) {
    const file = path.join(cwd, entry.path);
    const st = await lstat(file, { bigint: true }).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') throw e;
      return undefined;
    });
    hash.update(JSON.stringify(entry));
    if (st) hash.update(`${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}:${st.mode}`);
    if (entry.worktree === 'untracked' && st) {
      untracked.set(entry.path, st.isFile() ? Number(st.size) : st.isSymbolicLink() ? -1 : 0);
    }
  }
  const blocked =
    status.operation || status.counts.conflicted
      ? 'Finish the current Git operation in Code review.'
      : status.entries.some((e) => e.submodule || e.nestedRepo)
        ? 'Review nested repository changes separately.'
        : undefined;
  return { status, head, branch, github, blocked, untracked, plan, revision: hash.digest('hex') };
}

export type CheckoutSnapshot = Awaited<ReturnType<typeof checkoutSnapshot>>;

/** --numstat -z names a rename with an empty field followed by the two paths. */
function totals(raw: string, untracked: Map<string, number>) {
  const records = raw.split('\0');
  const files = new Set<string>();
  let additions = 0;
  let deletions = 0;
  for (let i = 0; i < records.length; i++) {
    const m = /^(\d+|-)\t(\d+|-)\t(.*)$/s.exec(records[i] ?? '');
    if (!m) continue;
    if (!m[3]) i += 2;
    const name = m[3] || records[i];
    if (name) files.add(name);
    additions += Number(m[1]) || 0;
    deletions += Number(m[2]) || 0;
  }
  for (const file of untracked.keys()) files.add(file);
  return { files: files.size, additions, deletions, firstPath: files.values().next().value };
}

/** A tagged worktree uses its actual parent. Otherwise use the default branch for a feature,
 * the upstream for unpushed commits on the default branch, or HEAD for working changes alone. */
export async function taskResult(
  repo: RepoRef,
  snapshot: CheckoutSnapshot,
  checks: GitTaskChecks,
  taggedBase?: string,
): Promise<GitTaskResult> {
  const { status, revision, head, branch, github, blocked, untracked } = snapshot;
  const cwd = repo.path;
  const refs = await git(cwd, [
    'for-each-ref',
    '--format=%(refname) %(symref)',
    'refs/remotes/origin/HEAD',
    'refs/heads/main',
    'refs/heads/master',
    'refs/remotes/origin/main',
    'refs/remotes/origin/master',
    ...(branch ? [`refs/remotes/origin/${branch}`] : []),
  ]);
  const names = refs.split('\n').map((line) => line.replace(/^refs\/(?:heads|remotes)\//, '').split(' ')[0]);
  const remote = /^refs\/remotes\/origin\/HEAD refs\/remotes\/origin\/(.+)$/m.exec(refs)?.[1];
  const primary =
    remote ?? ['main', 'master'].find((name) => names.includes(name) || names.includes(`origin/${name}`));
  const feature = branch && branch !== primary && branch !== 'main' && branch !== 'master';
  const prBase = feature ? (taggedBase ?? primary) : undefined;
  const candidate =
    taggedBase ??
    (feature && primary
      ? names.includes(`origin/${primary}`) || remote
        ? `origin/${primary}`
        : primary
      : status.branch.ahead
        ? status.branch.upstream
        : undefined);
  let base: string | null = null;
  let from = head ?? (await git(cwd, ['hash-object', '-t', 'tree', '--stdin'], { input: '' })).trim();
  if (head && candidate && candidate !== branch && !candidate.startsWith('-')) {
    const mb = await runGit(cwd, ['merge-base', candidate, head]);
    if (mb.exitCode === 0) {
      from = mb.stdout.trim();
      base = candidate;
    }
  }
  const raw = await git(cwd, ['diff', '--numstat', '-z', '-M', '--no-ext-diff', '--no-textconv', from, '--']);
  const changes = totals(raw, untracked);
  const extra = await newLines(cwd, untracked);
  return {
    revision,
    head,
    branch,
    github,
    base,
    dirty: !status.clean,
    blocked,
    checks,
    prBase: prBase !== branch ? prBase : undefined,
    ...changes,
    published: !!branch && names.includes(`origin/${branch}`),
    partial: extra.partial,
    additions: changes.additions + extra.additions,
    firstPath: status.entries[0]?.path ?? changes.firstPath,
  };
}
