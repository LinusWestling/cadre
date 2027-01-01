import { createHash } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import type { RecentRepo, RepoInfo } from '@aieditor/shared';
import { fail } from '../../core/errors.ts';
import { readJson, writeJson } from '../../core/jsonFile.ts';
import { readHead } from '../git/index.ts';
import { GitError, git } from '../git/runner.ts';

type RegisteredRepo = RecentRepo & { keptDuringSetup?: boolean };

type RepoLocation = Omit<RepoInfo, 'head'>;

async function withHead(location: RepoLocation): Promise<RepoInfo> {
  const head =
    location.kind === 'folder'
      ? { branch: null, oid: null, upstream: null, ahead: 0, behind: 0 }
      : await readHead(location.path);
  return { ...location, head };
}

const MAX_RECENT = 30;

/** Stable id for a checkout: hash of its real path, so it survives restarts. */
export const repoIdFor = (realPath: string): string =>
  createHash('sha256').update(realPath).digest('base64url').slice(0, 12);

/**
 * Known repositories. Clients refer to repos only by id; the path is looked up here,
 * so a paired device can never point the daemon at an arbitrary folder (repo.open is desktop-only).
 */
export class RepoRegistry {
  #file: string;
  #recent: RegisteredRepo[] = [];
  #pending = Promise.resolve();
  /** Checkouts known by id but not in the recent list: linked worktrees (W4, cr-worktree). In memory only. */
  #tracked = new Map<string, string>();

  constructor(dataDir: string) {
    this.#file = path.join(dataDir, 'repos.json');
  }

  async load(): Promise<void> {
    this.#recent = await readJson<RegisteredRepo[]>(this.#file, []);
    // Backfill older entries only for checkouts whose .git is a file.
    await Promise.all(
      this.#recent.map(async (entry) => {
        if (entry.mainRepoId || entry.kind === 'folder') return;
        const marker = await stat(path.join(entry.path, '.git')).catch(() => undefined);
        if (!marker?.isFile()) return;
        const info = await this.inspectLocation(entry.path).catch(() => undefined);
        if (info?.isWorktree) entry.mainRepoId = repoIdFor(info.mainPath);
      }),
    );
  }

  recent(): RecentRepo[] {
    return this.#recent
      .map(({ keptDuringSetup: _, ...repo }) => repo)
      .sort((a, b) => b.lastOpenedAt.localeCompare(a.lastOpenedAt));
  }

  /** Canonical paths of registered repositories, folders and linked worktrees. */
  paths(): string[] {
    return [...this.#recent.map((repo) => repo.path), ...this.#tracked.values()];
  }

  /**
   * Inspect a folder and remember it. Throws not_found if it is not inside a git work tree, unless
   * `allowFolder`: then a plain folder becomes a workspace of kind 'folder'.
   */
  async open(
    inputPath: string,
    allowFolder = false,
    { keepListed = false }: { keepListed?: boolean } = {},
  ): Promise<RepoInfo> {
    const info = await this.inspectFolder(inputPath, allowFolder);
    const entry: RecentRepo = {
      id: info.id,
      ...(info.isWorktree ? { mainRepoId: repoIdFor(info.mainPath) } : {}),
      path: info.path,
      name: info.name,
      lastOpenedAt: new Date().toISOString(),
      ...(info.kind === 'folder' ? { kind: 'folder' as const } : {}),
    };
    await this.#update((current) => {
      const previous = current.find((repo) => repo.id === info.id);
      const next: RegisteredRepo =
        keepListed || previous?.keptDuringSetup ? { ...entry, keptDuringSetup: true } : entry;
      const recent = [next, ...current.filter((repo) => repo.id !== info.id)];
      if (keepListed) return recent;
      // Setup projects and forgotten projects don't use slots in the ordinary recent list.
      let listed = 0;
      return recent.filter((repo) => repo.hidden || repo.keptDuringSetup || ++listed <= MAX_RECENT);
    });
    return info;
  }

  /** Take it off the project lists. The entry stays, so the id keeps working for the chats that use it. */
  async forget(repoId: string): Promise<void> {
    await this.#update((current) =>
      current.map((repo) => (repo.id === repoId ? { ...repo, hidden: true } : repo)),
    );
  }

  #update(change: (current: RegisteredRepo[]) => RegisteredRepo[]): Promise<void> {
    const update = this.#pending.then(async () => {
      const next = change(this.#recent);
      await writeJson(this.#file, next);
      this.#recent = next;
    });
    this.#pending = update.catch(() => {});
    return update;
  }

  /** Repo by id with fresh head info; not_found if unknown. */
  async require(repoId: string): Promise<RepoInfo> {
    return withHead(await this.requireLocation(repoId));
  }

  /** Resolve and revalidate a registered checkout without enumerating its changed files. */
  async requireLocation(repoId: string): Promise<RepoLocation> {
    const known = this.#recent.find((x) => x.id === repoId);
    const p = known?.path ?? this.#tracked.get(repoId);
    if (!p) return fail('not_found', 'unknown repository');
    return this.inspectLocation(p, known?.kind === 'folder');
  }

  /**
   * Make a linked worktree of a known repo addressable by id (so `repo.get` and the git methods work
   * on it) without adding it to the recent list. Callers pass paths from `git worktree list`, never
   * client input.
   */
  async track(checkoutPath: string): Promise<RepoInfo> {
    return withHead(await this.trackLocation(checkoutPath));
  }

  async trackLocation(checkoutPath: string): Promise<RepoLocation> {
    const info = await this.inspectLocation(checkoutPath);
    this.#tracked.set(info.id, info.path);
    return info;
  }

  /** Validate and describe a user-selected folder without registering it. */
  async inspectFolder(inputPath: string, allowFolder = true): Promise<RepoInfo> {
    const abs = path.resolve(inputPath);
    try {
      if (!(await stat(abs)).isDirectory()) fail('bad_request', 'not a folder');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') fail('not_found', 'folder does not exist');
      throw e;
    }
    return this.inspect(abs, allowFolder);
  }

  async inspect(dir: string, allowFolder = false): Promise<RepoInfo> {
    return withHead(await this.inspectLocation(dir, allowFolder));
  }

  async inspectLocation(dir: string, allowFolder = false): Promise<RepoLocation> {
    let out: string;
    try {
      out = await git(dir, [
        'rev-parse',
        '--path-format=absolute',
        '--show-toplevel',
        '--git-dir',
        '--git-common-dir',
      ]);
    } catch (e) {
      if (!(e instanceof GitError)) throw e;
      if (!allowFolder) return fail('not_found', 'not a git repository');
      const real = await realpath(dir).catch(() => fail('not_found', 'folder does not exist'));
      return {
        id: repoIdFor(real),
        kind: 'folder',
        path: real,
        name: path.basename(real) || real,
        isWorktree: false,
        mainPath: real,
      };
    }
    const [top = dir, gitDir = '', commonDir = ''] = out.trim().split('\n');
    const real = await realpath(top);
    const isWorktree = path.resolve(gitDir) !== path.resolve(commonDir);
    const mainPath = isWorktree ? path.dirname(commonDir) : real;
    return {
      id: repoIdFor(real),
      kind: 'repo',
      path: real,
      name: path.basename(real),
      isWorktree,
      mainPath,
    };
  }
}
