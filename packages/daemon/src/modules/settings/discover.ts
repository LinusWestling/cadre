import type { Dirent } from 'node:fs';
import { readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { type DiscoveredRepo, envVar } from '@aieditor/shared';
import type { DaemonContext } from '../../core/context.ts';
import { homeDir } from '../../core/paths.ts';
import type { Router } from '../../core/router.ts';
import { runGit } from '../git/runner.ts';

const CODE_FOLDERS = [
  'code',
  'Code',
  'dev',
  'Developer',
  'projects',
  'Projects',
  'src',
  'repos',
  'git',
  'GitHub',
  path.join('Documents', 'GitHub'),
];
/** Home folders that never hold projects and are slow or noisy to list. */
const SKIP_IN_HOME = new Set(['Library', 'Applications', 'Movies', 'Music', 'Pictures', 'Public', 'AppData']);
const MAX_RESULTS = 30;
const MAX_CANDIDATES = 300;
const TOTAL_MS = 2000;
const GIT_MS = 1000;

export interface DiscoverOptions {
  home: string;
  /** Replace the default code folders (and the home scan) with these absolute roots. */
  roots?: string[];
  /** Real paths to leave out (the recent list). */
  exclude?: Set<string>;
  /** Whole-scan budget (default 2 s). */
  totalMs?: number;
  /** Budget for the branch/dirty git calls (default 1 s, never past `totalMs`). */
  gitMs?: number;
}

interface Candidate {
  real: string;
  mtimeMs: number;
}

async function readDirs(dir: string): Promise<Dirent[]> {
  try {
    return await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

const isSkippedName = (name: string): boolean => name.startsWith('.') || name === 'node_modules';

/** mtime of the repo's activity files (index, HEAD) when it has a `.git` entry, else null. */
async function repoMtime(dir: string): Promise<number | null> {
  const dotGit = path.join(dir, '.git');
  let st: Awaited<ReturnType<typeof stat>>;
  try {
    st = await stat(dotGit);
  } catch {
    return null;
  }
  if (!st.isDirectory()) return st.mtimeMs; // worktree/submodule: `.git` is a file
  let latest = st.mtimeMs;
  for (const f of ['index', 'HEAD']) {
    try {
      latest = Math.max(latest, (await stat(path.join(dotGit, f))).mtimeMs);
    } catch {
      /* fresh repos have no index yet */
    }
  }
  return latest;
}

/** Folders with a `.git` entry within two levels below each root; symlinks are never followed. */
export async function findRepos(opts: DiscoverOptions): Promise<Candidate[]> {
  const deadline = Date.now() + (opts.totalMs ?? TOTAL_MS);
  const roots: Array<{ dir: string; depth: number }> = opts.roots
    ? opts.roots.map((dir) => ({ dir, depth: 2 }))
    : [
        ...CODE_FOLDERS.map((f) => ({ dir: path.join(opts.home, f), depth: 2 })),
        { dir: opts.home, depth: 1 },
      ];
  const found = new Map<string, Candidate>();
  const seenDirs = new Set<string>();

  const walk = async (dir: string, left: number, isHome: boolean): Promise<void> => {
    if (left < 1 || Date.now() > deadline || found.size >= MAX_CANDIDATES) return;
    for (const entry of await readDirs(dir)) {
      if (Date.now() > deadline || found.size >= MAX_CANDIDATES) return;
      if (!entry.isDirectory() || isSkippedName(entry.name)) continue;
      if (isHome && SKIP_IN_HOME.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      const mtime = await repoMtime(full);
      if (mtime !== null) {
        const real = await realpath(full).catch(() => full);
        if (!found.has(real) && !opts.exclude?.has(real)) found.set(real, { real, mtimeMs: mtime });
      } else if (left > 1 && !seenDirs.has(full)) {
        seenDirs.add(full);
        await walk(full, left - 1, false);
      }
    }
  };

  for (const r of roots) {
    const real = await realpath(r.dir).catch(() => null);
    if (real === null || (await stat(real).catch(() => null))?.isDirectory() !== true) continue;
    // A root that is itself a repo counts too (explicit DISCOVER_ROOTS).
    if (opts.roots && (await repoMtime(real)) !== null && !found.has(real) && !opts.exclude?.has(real)) {
      found.set(real, { real, mtimeMs: (await repoMtime(real)) ?? 0 });
      continue;
    }
    await walk(real, r.depth, r.dir === opts.home);
  }
  return [...found.values()].sort((a, b) => b.mtimeMs - a.mtimeMs);
}

async function describeRepo(c: Candidate, signal: AbortSignal): Promise<DiscoveredRepo> {
  const out: DiscoveredRepo = { path: c.real, name: path.basename(c.real) };
  const [branch, status] = await Promise.all([
    runGit(c.real, ['rev-parse', '--abbrev-ref', 'HEAD'], { signal })
      .then(async (r) => {
        if (r.exitCode === 0) return r.stdout.trim();
        // No commit yet: HEAD does not resolve, but the branch name is still known.
        const s = await runGit(c.real, ['symbolic-ref', '--short', '-q', 'HEAD'], { signal });
        return s.exitCode === 0 ? s.stdout.trim() : '';
      })
      .catch(() => ''),
    runGit(c.real, ['status', '--porcelain'], { signal })
      .then((r) => (r.exitCode === 0 ? r.stdout.split('\n').filter(Boolean).length : undefined))
      .catch(() => undefined),
  ]);
  if (branch && branch !== 'HEAD') out.branch = branch;
  if (status !== undefined) out.dirty = status;
  return out;
}

/** The "found nearby" list for first run: at most 30 repos, newest activity first, each with branch and dirty count. */
export async function discoverRepos(opts: DiscoverOptions): Promise<DiscoveredRepo[]> {
  const started = Date.now();
  const total = opts.totalMs ?? TOTAL_MS;
  const top = (await findRepos(opts)).slice(0, MAX_RESULTS);
  const signal = AbortSignal.timeout(
    Math.max(100, Math.min(opts.gitMs ?? GIT_MS, total - (Date.now() - started))),
  );
  const result: DiscoveredRepo[] = new Array(top.length);
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < top.length; i = next++) {
      result[i] = await describeRepo(top[i] as Candidate, signal);
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, top.length) }, worker));
  return result;
}

/** Roots from `<APP>_DISCOVER_ROOTS` (colon-separated; for tests and QA), if set. */
export function rootsFromEnv(env: NodeJS.ProcessEnv = process.env): string[] | undefined {
  const v = env[envVar('DISCOVER_ROOTS')];
  if (v === undefined) return undefined;
  return v.split(':').filter((p) => path.isAbsolute(p));
}

/** `repo.discover` (ob-repo). Registered from the settings module because repos is scaffold-owned. */
export function registerFirstRun(router: Router, ctx: DaemonContext): void {
  router.register('repo.discover', async () => {
    const exclude = new Set<string>();
    for (const r of ctx.repos.recent()) {
      if (r.hidden) continue;
      exclude.add(r.path);
      const real = await realpath(r.path).catch(() => null);
      if (real) exclude.add(real);
    }
    return discoverRepos({ home: homeDir(), roots: rootsFromEnv(), exclude });
  });
}
