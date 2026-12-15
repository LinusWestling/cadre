import { readFile, writeFile } from 'node:fs/promises';
import type { ConflictFile, ConflictKind, GitMergePreview, GitOpResult } from '@aieditor/shared';
import { fail } from '../../core/errors.ts';
import { resolveInside } from '../../core/paths.ts';
import { act, type RepoRef } from './action.ts';
import { git, runGit, runGitBuffer } from './runner.ts';

export const merge = (repo: RepoRef, ref: string) => act(repo, ['merge', '--no-edit', ref]);
export const mergeAbort = (repo: RepoRef) => act(repo, ['merge', '--abort']);

export async function mergePreview(repo: RepoRef, ref: string): Promise<GitMergePreview> {
  const cwd = repo.path;
  const verify = await runGit(cwd, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]);
  if (verify.exitCode !== 0) fail('not_found', `unknown ref ${ref}`);
  const isAnc = async (a: string, b: string) =>
    (await runGit(cwd, ['merge-base', '--is-ancestor', a, b])).exitCode === 0;
  const upToDate = await isAnc(ref, 'HEAD');
  const fastForward = !upToDate && (await isAnc('HEAD', ref));
  const commits = Number((await git(cwd, ['rev-list', '--count', `HEAD..${ref}`])).trim());
  const names = (await git(cwd, ['diff', '--name-only', `HEAD...${ref}`])).split('\n').filter(Boolean);
  let conflicts: string[] = [];
  let predicted = true;
  if (!upToDate && !fastForward) {
    const r = await runGit(cwd, ['merge-tree', '--write-tree', '--name-only', '--no-messages', 'HEAD', ref]);
    if (r.exitCode === 1) {
      conflicts = r.stdout.split('\n').slice(1).filter(Boolean);
    } else if (r.exitCode !== 0) {
      predicted = false;
    }
  }
  return { ref, commits, filesChanged: names.length, conflicts, upToDate, fastForward, predicted };
}

function conflictKind(st: Set<number>): ConflictKind {
  const sig = [1, 2, 3].map((n) => (st.has(n) ? n : '-')).join('');
  const map: Record<string, ConflictKind> = {
    '123': 'both-modified',
    '-23': 'both-added',
    '1-3': 'deleted-by-us',
    '12-': 'deleted-by-them',
    '-2-': 'added-by-us',
    '--3': 'added-by-them',
    '1--': 'both-deleted',
  };
  return map[sig] ?? 'both-modified';
}

/** Git's own test for "not text": a NUL byte near the start. */
const looksBinary = (b: Buffer | null): boolean => !!b && b.subarray(0, 8000).includes(0);

async function stageBlob(cwd: string, stage: 1 | 2 | 3, rel: string): Promise<Buffer | null> {
  const r = await runGitBuffer(cwd, ['show', `:${stage}:${rel}`]);
  return r.exitCode === 0 ? r.stdout : null;
}

export async function conflicts(repo: RepoRef): Promise<ConflictFile[]> {
  const out = await git(repo.path, ['ls-files', '-u', '-z']);
  const stages = new Map<string, Set<number>>();
  for (const rec of out.split('\0')) {
    if (!rec) continue;
    const m = /^\d+ [0-9a-f]+ (\d)\t(.*)$/s.exec(rec);
    if (!m) continue;
    const p = m[2] as string;
    if (!stages.has(p)) stages.set(p, new Set());
    stages.get(p)?.add(Number(m[1]));
  }
  const res: ConflictFile[] = [];
  for (const [p, st] of stages) {
    let work: Buffer | null = null;
    try {
      work = await readFile(await resolveInside(repo.path, p));
    } catch {}
    const base = await stageBlob(repo.path, 1, p);
    const ours = await stageBlob(repo.path, 2, p);
    const theirs = await stageBlob(repo.path, 3, p);
    // A binary file has no text to show or edit: its sides say only whether they exist, and it is resolved
    // by taking one of them whole (`resolve` with `side`).
    const binary = [work, base, ours, theirs].some(looksBinary);
    const text = (b: Buffer | null) => (b === null ? null : binary ? '' : b.toString('utf8'));
    res.push({
      path: p,
      kind: conflictKind(st),
      base: text(base),
      ours: text(ours),
      theirs: text(theirs),
      merged: text(work) ?? '',
      ...(binary ? { binary: true } : {}),
    });
  }
  return res;
}

/**
 * Mark one conflicted file resolved (`git add`): with the given text, with one side's version taken whole
 * (`side`: byte for byte, so it is safe for binary files), or by deleting it (`remove`).
 */
export async function resolve(
  repo: RepoRef,
  rel: string,
  content: string,
  remove?: boolean,
  side?: 'ours' | 'theirs',
): Promise<GitOpResult> {
  const abs = await resolveInside(repo.path, rel);
  // The path names this one file: without this, a file called `*.png` or `[ab].txt` is also a pattern, and
  // git would take a side for, stage or delete every other file it matches.
  const one = '--literal-pathspecs';
  if (remove) return act(repo, [one, 'rm', '-q', '--', rel], { display: `git rm ${rel}` });
  if (side) {
    const taken = await act(repo, [one, 'checkout', `--${side}`, '--', rel]);
    if (!taken.ok) return taken;
  } else {
    await writeFile(abs, content, 'utf8');
  }
  return act(repo, [one, 'add', '--', rel], { display: `git add ${rel}` });
}
