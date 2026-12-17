import { readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import type { RepoChild } from '@aieditor/shared';
import { isSkippedDir } from '../../core/paths.ts';
import { runGit } from '../git/runner.ts';
import type { RepoRegistry } from './registry.ts';

export const MAX_DEPTH = 3;
export const MAX_CHILDREN = 60;
const MAX_DIRS = 4000;
const SCAN_TTL_MS = 60_000;

/**
 * Directories below `root` (depth <= `depth`) that hold a `.git` entry, as paths relative to `root`.
 * Hidden folders and node_modules are skipped; a repository is not searched further (nested ones belong to it).
 */
export async function findRepoDirs(root: string, depth = MAX_DEPTH, max = MAX_CHILDREN): Promise<string[]> {
  const found: string[] = [];
  let visited = 0;
  const walk = async (dir: string, level: number): Promise<void> => {
    if (found.length >= max || visited++ > MAX_DIRS) return;
    const names = await readdir(dir, { withFileTypes: true }).catch(() => []);
    const subs: string[] = [];
    for (const d of names) {
      if (d.name === '.git' && level > 0) {
        found.push(path.relative(root, dir));
        return;
      }
      if (d.isDirectory() && !isSkippedDir(d.name)) subs.push(d.name);
    }
    if (level >= depth) return;
    subs.sort((a, b) => a.localeCompare(b));
    for (const n of subs) await walk(path.join(dir, n), level + 1);
  };
  await walk(root, 0);
  return found;
}

/** Number of changed files (tracked + untracked) in a repository; 0 when git cannot tell. */
async function changedCount(dir: string): Promise<{ branch: string | null; changed: number }> {
  const r = await runGit(dir, ['status', '--porcelain=v1', '--branch', '-uall', '--no-renames']);
  if (r.exitCode !== 0) return { branch: null, changed: 0 };
  const lines = r.stdout.split('\n').filter(Boolean);
  const head = lines[0]?.startsWith('## ') ? lines.shift() : undefined;
  let branch: string | null = null;
  if (head) {
    const name = head.slice(3).split('...')[0] ?? '';
    branch = name.startsWith('No commits yet on ') ? name.slice(18) : name.startsWith('HEAD ') ? null : name;
  }
  return { branch, changed: lines.length };
}

/**
 * The repositories inside folder workspaces. The folder scan is cached (a minute, or until `refresh`);
 * change counts are always fresh. Every child is tracked so its id works with the repo, git and fs methods.
 */
export class RepoChildren {
  #repos: RepoRegistry;
  #scans = new Map<string, { at: number; dirs: string[] }>();

  constructor(repos: RepoRegistry) {
    this.#repos = repos;
  }

  async list(folderId: string, refresh = false): Promise<RepoChild[]> {
    const folder = await this.#repos.require(folderId);
    if (folder.kind !== 'folder') return [];
    const cached = this.#scans.get(folderId);
    let dirs = cached && !refresh && Date.now() - cached.at < SCAN_TTL_MS ? cached.dirs : undefined;
    if (!dirs) {
      dirs = await findRepoDirs(folder.path);
      this.#scans.set(folderId, { at: Date.now(), dirs });
    }
    const out: RepoChild[] = [];
    const todo = [...dirs];
    const worker = async () => {
      for (let rel = todo.shift(); rel !== undefined; rel = todo.shift()) {
        const abs = path.join(folder.path, rel);
        if (!(await stat(abs).catch(() => null))?.isDirectory()) continue;
        const info = await this.#repos.track(abs).catch(() => null);
        if (info?.kind !== 'repo') continue;
        const real = await realpath(abs).catch(() => abs);
        const { branch, changed } = await changedCount(real);
        out.push({
          id: info.id,
          path: info.path,
          rel,
          name: path.basename(info.path),
          branch: branch ?? info.head.branch,
          changed,
        });
      }
    };
    await Promise.all(Array.from({ length: Math.min(6, todo.length) }, worker));
    return out.sort((a, b) => Number(b.changed > 0) - Number(a.changed > 0) || a.rel.localeCompare(b.rel));
  }
}
