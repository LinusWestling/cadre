import { lstat } from 'node:fs/promises';
import path from 'node:path';
import {
  type GitDiffFile,
  type GitOpResult,
  type MethodParams,
  REPO_CONFIG_DIR,
  REVIEW_SOURCE_LIMIT,
  reviewTypeExtensions,
} from '@aieditor/shared';
import { fail } from '../../core/errors.ts';
import { resolveInside, resolveRelative } from '../../core/paths.ts';
import { act, opResult, type RepoRef } from './action.ts';
import { buildPatch, type ParsedDiffFile, parseDiff, stripRaw } from './diff.ts';
import { hasHead } from './refs.ts';
import { GitOutputLimitError, type GitRunResult, git, runGit } from './runner.ts';
import { STATE } from './status.ts';
import { prepareUndo, type UndoCheck } from './undo.ts';

const MAX_UNTRACKED_DIFF = 1_000_000;

/** For Git writes, which act on a link itself and never on what it points at. */
async function confineAll(root: string, paths: string[]): Promise<void> {
  for (const p of paths) await resolveInside(root, p, 'entry');
}

async function untrackedDiff(cwd: string, rel: string): Promise<ParsedDiffFile | undefined> {
  const abs = path.join(cwd, rel);
  let size = 0;
  try {
    const st = await lstat(abs);
    if (!st.isFile()) return undefined;
    size = st.size;
  } catch {
    return undefined;
  }
  // The untracked fallback can open worktree contents. Confine the whole path.
  await resolveInside(cwd, rel);
  if (size > MAX_UNTRACKED_DIFF) {
    return {
      path: rel,
      status: 'untracked',
      binary: true,
      additions: 0,
      deletions: 0,
      hunks: [],
      header: [],
      rawHunks: [],
    };
  }
  const r = await runGit(cwd, ['diff', '--no-index', '--no-color', '--', '/dev/null', rel]);
  const f = parseDiff(r.stdout)[0];
  if (!f) return undefined;
  f.path = rel;
  f.status = 'untracked';
  return f;
}

async function listUntracked(cwd: string, only?: string[]): Promise<string[]> {
  const args = ['ls-files', '--others', '--exclude-standard', '-z'];
  if (only?.length) args.push('--', ...only);
  const out = await git(cwd, args);
  return out.split('\0').filter(Boolean);
}

export interface DiffQuery {
  compare?: { from: string | null; to: string } | undefined;
  path?: string | undefined;
  paths?: string[] | undefined;
  staged?: boolean | undefined;
  base?: string | undefined;
  contextLines?: number | undefined;
  commit?: string | undefined;
}

const DIFF_FLAGS = ['--no-color', '--no-ext-diff', '-M', '--src-prefix=a/', '--dst-prefix=b/'];

async function baseStart(cwd: string, base: string) {
  const mb = await runGit(cwd, ['merge-base', base, 'HEAD']);
  return mb.exitCode === 0 ? mb.stdout.trim() : base;
}

async function reviewRef(cwd: string, revision: MethodParams<'git.reviewSource'>['revision']) {
  return revision === 'index'
    ? ':0'
    : revision === 'conflict-base'
      ? ':1'
      : 'commit' in revision
        ? revision.commit
        : 'base' in revision
          ? await baseStart(cwd, revision.base)
          : `stash@{${revision.stash}}${revision.parent ? '^1' : ''}`;
}

// One filename listing per active source side, never a repository-wide content scan.
// An incomplete list cannot establish uniqueness, so fall back to sibling lookup.
export async function reviewTypePaths(
  cwd: string,
  { revision, path }: MethodParams<'git.reviewTypePaths'>,
  signal: AbortSignal,
) {
  const extensions = reviewTypeExtensions(path);
  if (!extensions.length) return [];
  const patterns = extensions.map((ext) => `:(icase)*.${ext}`);
  const args =
    revision === 'worktree'
      ? ['ls-files', '-codt', '--exclude-standard', '-z', '--', ...patterns]
      : revision === 'index' || revision === 'conflict-base'
        ? ['ls-files', '--stage', '-z', '--', ...patterns]
        : ['ls-tree', '-rz', '--name-only', await reviewRef(cwd, revision), '--'];
  let entries = (await git(cwd, args, { signal })).split('\0');
  if (revision === 'worktree') {
    // -t tags deleted files R alongside their cached H entries.
    const deleted = new Set(entries.filter((s) => s.startsWith('R ')).map((s) => s.slice(2)));
    entries = entries.map((s) => s.slice(2)).filter((p) => !deleted.has(p));
  } else if (revision === 'index' || revision === 'conflict-base') {
    const stage = revision === 'index' ? '0' : '1';
    entries = entries.flatMap((entry) => {
      const tab = entry.indexOf('\t');
      return tab > 0 && entry[tab - 1] === stage ? [entry.slice(tab + 1)] : [];
    });
  }
  const paths = entries.filter(
    (p) =>
      extensions.includes(p.slice(p.lastIndexOf('.') + 1).toLowerCase()) &&
      !/[\r\n\\]/.test(p) &&
      !p.split('/').some((part) => ['bin', 'obj', 'node_modules', '.git', REPO_CONFIG_DIR].includes(part)),
  );
  return paths.length > 25000 || paths.join('').length > 2000000 ? [] : [...new Set(paths)];
}

// Resolve the same side as readDiff. Check the blob size first and pin that object for the
// second read, even if the user stages something or pops the stash in the meantime.
export async function reviewSource(cwd: string, { path: rel, revision }: MethodParams<'git.reviewSource'>) {
  resolveRelative(cwd, rel);
  if (/[\r\n]/.test(rel) || rel.split('/').includes('..')) fail('bad_request', 'Invalid source path');
  const ref = await reviewRef(cwd, revision);
  const header = await git(cwd, ['cat-file', '--batch-check'], { input: `${ref}:${rel}\n` });
  const match = /^([a-f0-9]+) blob (\d+)\n$/.exec(header);
  if (!match?.[1] || Number(match[2]) > REVIEW_SOURCE_LIMIT * 4) return null;
  const text = await git(cwd, ['cat-file', 'blob', match[1]]);
  return text.includes('\0') || text.length > REVIEW_SOURCE_LIMIT ? null : text;
}

async function comparisonArgs(cwd: string, compare: { from: string | null; to: string }) {
  const format = (await git(cwd, ['rev-parse', '--show-object-format'])).trim();
  const length = format === 'sha256' ? 64 : 40;
  for (const oid of [compare.from, compare.to]) {
    if (!oid) continue;
    if (oid.length !== length) fail('bad_request', 'Comparison endpoints must be full object IDs');
    const type = (await git(cwd, ['cat-file', '-t', oid])).trim();
    if (type !== 'commit') fail('bad_request', 'Comparison endpoints must be commits');
  }
  if (compare.from) return ['diff', compare.from, compare.to];
  const parents = (await git(cwd, ['rev-list', '--parents', '-n', '1', compare.to])).trim().split(' ');
  if (parents.length !== 1) fail('bad_request', 'An empty-tree comparison requires a root commit');
  return ['diff-tree', '--root', '--no-commit-id', '-r', compare.to];
}

/** Preserve both sides of renames so a later targeted patch still detects the move. */
export async function diffList(
  repo: RepoRef,
  q: { base: string } | { compare: { from: string | null; to: string } },
) {
  const args =
    'compare' in q
      ? await comparisonArgs(repo.path, q.compare)
      : ['diff', await baseStart(repo.path, q.base)];
  const [raw, untracked] = await Promise.all([
    git(repo.path, [...args, ...DIFF_FLAGS, '--name-status', '-z', '--']),
    'compare' in q ? Promise.resolve([]) : listUntracked(repo.path),
  ]);
  const parts = raw.split('\0');
  const files: Pick<GitDiffFile, 'path' | 'oldPath' | 'status'>[] = [];
  for (let i = 0; i < parts.length; ) {
    const code = parts[i++]?.[0];
    if (!code) break;
    const oldPath = code === 'R' || code === 'C' ? parts[i++] : undefined;
    const path = parts[i++];
    if (path) files.push({ path, status: STATE[code] ?? 'modified', ...(oldPath ? { oldPath } : {}) });
  }
  for (const path of untracked) if (!path.endsWith('/')) files.push({ path, status: 'untracked' });
  return files;
}

export async function readDiff(repo: RepoRef, q: DiffQuery): Promise<ParsedDiffFile[]> {
  const cwd = repo.path;
  const ctx = [`-U${q.contextLines ?? 3}`];
  const paths = q.paths ?? (q.path ? [q.path] : []);
  for (const rel of paths) {
    // Exact comparisons use literal names in two trees. Their ancestors can differ on disk today.
    if (q.compare) resolveRelative(cwd, rel);
    else await resolveInside(cwd, rel, 'entry');
  }
  const literals = paths.map((p) => `:(literal)${p}`);
  const pathspec = literals.length ? ['--', ...literals] : [];
  if (q.compare) {
    const args = await comparisonArgs(cwd, q.compare);
    return parseDiff(await git(cwd, [...args, '-p', ...DIFF_FLAGS, ...ctx, ...pathspec]));
  }
  if (q.commit) {
    const parents = (await git(cwd, ['rev-list', '--parents', '-n', '1', q.commit])).trim().split(' ');
    const parent = parents[1];
    // A root commit has no parent: diff-tree --root compares it with the empty tree.
    const out = parent
      ? await git(cwd, ['diff', ...DIFF_FLAGS, ...ctx, parent, q.commit, ...pathspec])
      : await git(cwd, [
          'diff-tree',
          '-p',
          '--root',
          '--no-commit-id',
          ...DIFF_FLAGS,
          ...ctx,
          q.commit,
          ...pathspec,
        ]);
    return parseDiff(out);
  }
  if (q.base) {
    const from = await baseStart(cwd, q.base);
    // Everything since the base, so new files nobody has added yet count too (an agent's fresh work).
    return withUntracked(
      cwd,
      literals,
      parseDiff(await git(cwd, ['diff', ...DIFF_FLAGS, ...ctx, from, ...pathspec])),
    );
  }
  if (q.staged) {
    return parseDiff(await git(cwd, ['diff', '--cached', ...DIFF_FLAGS, ...ctx, ...pathspec]));
  }
  return withUntracked(
    cwd,
    literals,
    parseDiff(await git(cwd, ['diff', ...DIFF_FLAGS, ...ctx, ...pathspec])),
  );
}

async function withUntracked(cwd: string, paths: string[], files: ParsedDiffFile[]) {
  for (const rel of await listUntracked(cwd, paths)) {
    const f = await untrackedDiff(cwd, rel);
    if (f) files.push(f);
  }
  return files;
}

/** One file's changes for a phone. It fits one encrypted message even when every character is escaped once. */
const MAX_DIFF_BYTES = 4 * 1024 * 1024;
export async function trackedDiff(repo: RepoRef, rel: string, staged: boolean): Promise<GitDiffFile[]> {
  await resolveInside(repo.path, rel, 'entry');
  const args = [
    'diff',
    ...(staged ? ['--cached'] : []),
    ...DIFF_FLAGS,
    '--no-textconv',
    '--ignore-submodules=all',
    '--',
    `:(literal)${rel}`,
  ];
  try {
    const raw = await git(repo.path, args, { maxStdoutBytes: MAX_DIFF_BYTES });
    return parseDiff(raw).map(stripRaw);
  } catch (error) {
    if (error instanceof GitOutputLimitError)
      return fail('unsupported', 'Open this large change on the desktop.');
    throw error;
  }
}

export async function diffFiles(repo: RepoRef, q: DiffQuery): Promise<GitDiffFile[]> {
  return (await readDiff(repo, q)).map(stripRaw);
}

/* ---------------------------------------------- stage / unstage / discard */

interface HunkSel {
  path: string;
  hunkIds: string[];
}

async function applyHunks(
  repo: RepoRef,
  sels: HunkSel[],
  mode: 'stage' | 'unstage' | 'discard',
): Promise<GitOpResult> {
  const query: DiffQuery = mode === 'unstage' ? { staged: true } : {};
  const flags =
    mode === 'stage' ? ['--cached'] : mode === 'unstage' ? ['--cached', '--reverse'] : ['--reverse'];
  const display = `git apply ${flags.join(' ')} (${sels.reduce((n, s) => n + s.hunkIds.length, 0)} hunk${
    sels.reduce((n, s) => n + s.hunkIds.length, 0) === 1 ? '' : 's'
  })`;
  let last: GitRunResult | undefined;
  let checkUndo: UndoCheck | undefined;
  for (const sel of sels) {
    const [file] = await readDiff(repo, { ...query, path: sel.path });
    if (!file || file.status === 'untracked') {
      return fail(
        'conflict',
        `${sel.path}: no ${mode === 'unstage' ? 'staged' : 'unstaged'} changes to select from`,
      );
    }
    const known = new Set(file.hunks.map((h) => h.id));
    const missing = sel.hunkIds.filter((id) => !known.has(id));
    if (missing.length) fail('conflict', `${sel.path}: the file changed since the diff was loaded, refresh`);
    const patch = buildPatch(file, sel.hunkIds);
    if (mode === 'discard' && sels.length === 1)
      checkUndo = await prepareUndo(
        repo.path,
        sel.path,
        file.hunks.filter((h) => !sel.hunkIds.includes(h.id)),
      );
    last = await runGit(repo.path, ['apply', ...flags, '--whitespace=nowarn', '-'], { input: patch });
    if (last.exitCode !== 0) return opResult(repo, last, display);
  }
  return opResult(
    repo,
    last ?? { stdout: '', stderr: '', exitCode: 0, command: 'git apply' },
    display,
    checkUndo,
  );
}

/**
 * A write on files the user picked. The names are names, never patterns: without this `pages/[id].tsx` also
 * matches `pages/i.tsx`, and discarding the first would throw away the work in the second.
 */
const onFiles = (repo: RepoRef, args: string[], paths: string[], checkUndo?: UndoCheck) =>
  act(repo, ['--literal-pathspecs', ...args, '--', ...paths], {
    checkUndo,
    display: `git ${[...args, '--', ...paths].join(' ')}`,
  });

export async function stage(repo: RepoRef, paths?: string[], hunks?: HunkSel[]): Promise<GitOpResult> {
  if (hunks?.length) return applyHunks(repo, hunks, 'stage');
  if (paths?.length) {
    await confineAll(repo.path, paths);
    return onFiles(repo, ['add'], paths);
  }
  return act(repo, ['add', '-A']);
}

export async function unstage(repo: RepoRef, paths?: string[], hunks?: HunkSel[]): Promise<GitOpResult> {
  if (hunks?.length) return applyHunks(repo, hunks, 'unstage');
  if (paths?.length) {
    await confineAll(repo.path, paths);
    return onFiles(repo, ['reset', '-q'], paths);
  }
  return act(repo, ['reset', '-q']);
}

export async function discard(repo: RepoRef, paths?: string[], hunks?: HunkSel[]): Promise<GitOpResult> {
  if (hunks?.length) return applyHunks(repo, hunks, 'discard');
  if (paths?.length) {
    await confineAll(repo.path, paths);
    const untracked = new Set(await listUntracked(repo.path));
    const isUntracked = (p: string) => untracked.has(p) || [...untracked].some((u) => u.startsWith(`${p}/`));
    const clean = paths.filter(isUntracked);
    const restore = paths.filter((p) => !isUntracked(p));
    let res: GitOpResult | undefined;
    if (restore.length) {
      const checkUndo = paths.length === 1 && paths[0] ? await prepareUndo(repo.path, paths[0]) : undefined;
      res = await onFiles(repo, ['restore'], restore, checkUndo);
      if (!res.ok) return res;
    }
    if (clean.length) {
      res = await onFiles(repo, ['clean', '-fd'], clean);
      if (res.ok && paths.length === 1) res.undoVersion = null;
    }
    return res ?? act(repo, ['status', '--short']);
  }
  // Discard everything: staged and unstaged changes and untracked files (not ignored files).
  const reset = (await hasHead(repo.path)) ? await act(repo, ['reset', '--hard', 'HEAD']) : undefined;
  if (reset && !reset.ok) return reset;
  return act(repo, ['clean', '-fd']);
}
