import { randomUUID } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import type { GitOpResult, WorktreeInfo } from '@aieditor/shared';
import { fail } from '../../core/errors.ts';
import { readJson, writeJson } from '../../core/jsonFile.ts';
import { GitError, git, runGit } from '../git/runner.ts';
import { type RepoRegistry, repoIdFor } from '../repos/index.ts';
import { listCheckouts } from './checkouts.ts';

/** What we remember about worktrees we created (`<dataDir>/worktrees.json`), keyed by real path. */
interface WorktreeTag {
  sessionId?: string;
  sessionTitle?: string;
  baseBranch?: string | null;
  createdAt: string;
}

const NO_COMMITS =
  'This repository has no commits yet, so it cannot have a worktree. Make a first commit, or work in the main checkout.';

/** `Chart accessibility!` → `chart-accessibility`. */
export function slugify(title: string): string {
  const s = title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
  return s || 'task';
}

/** Folder name for a branch: `wt/chart-a11y` → `chart-a11y`, `feat/x` → `feat-x`. */
export const dirForBranch = (branch: string) => branch.replace(/^wt\//, '').replace(/[/\\]+/g, '-');

/**
 * Git worktrees for parallel and hub-spawned sessions (D5). New worktrees go to the sibling folder
 * `../<repo>.wt/<branch>` (NOTES q12), or `<worktreeRoot>/<repo>/<branch>` when that setting is a path.
 * Every git call goes through the argv-only runner (no shell, no prompts).
 */
export class WorktreeService {
  #repos: RepoRegistry;
  #root: () => string;
  #file: string;
  #tags: Record<string, WorktreeTag> = {};
  #loaded: Promise<void> | null = null;
  #saved: (dir: string) => boolean;
  #inUse: (dir: string) => boolean;
  #sessionTitle: (sessionId: string) => string | undefined;

  constructor(opts: {
    repos: RepoRegistry;
    dataDir: string;
    /** `sibling` or an absolute folder (Settings.worktreeRoot). */
    worktreeRoot: () => string;
    saved?: (dir: string) => boolean;
    inUse?: (dir: string) => boolean;
    sessionTitle?: (sessionId: string) => string | undefined;
  }) {
    this.#repos = opts.repos;
    this.#root = opts.worktreeRoot;
    this.#file = path.join(opts.dataDir, 'worktrees.json');
    this.#saved = opts.saved ?? (() => false);
    this.#inUse = opts.inUse ?? (() => false);
    this.#sessionTitle = opts.sessionTitle ?? (() => undefined);
  }

  async #load() {
    this.#loaded ??= readJson<Record<string, WorktreeTag>>(this.#file, {}).then((t) => {
      this.#tags = t;
    });
    await this.#loaded;
  }

  /** Main checkout path of a repo id (the id may name the main checkout or one of its worktrees). */
  async mainPathOf(repoId: string): Promise<string> {
    const info = await this.#repos.requireLocation(repoId);
    return info.mainPath;
  }

  async list(repoId: string): Promise<WorktreeInfo[]> {
    await this.#load();
    const repo = await this.#repos.requireLocation(repoId);
    if (repo.kind === 'folder') return [];
    const main = repo.mainPath;
    const entries = await listCheckouts(main);
    const out: WorktreeInfo[] = [];
    for (const [i, e] of entries.entries()) {
      if (e.bare) continue;
      const real = await realpath(e.path).catch(() => e.path);
      const tag = this.#tags[real];
      const info: WorktreeInfo = {
        path: real,
        branch: e.branch,
        head: e.head,
        isMain: i === 0,
        locked: e.locked,
        repoId: repoIdFor(real),
      };
      if (tag?.sessionId) info.sessionId = tag.sessionId;
      const title = (tag?.sessionId && this.#sessionTitle(tag.sessionId)) || tag?.sessionTitle;
      if (title) info.sessionTitle = title;
      if (tag?.baseBranch !== undefined) info.baseBranch = tag.baseBranch;
      if (!e.prunable) {
        info.changed = await countChanges(real);
        if (!info.isMain && tag?.baseBranch && e.branch) info.ahead = await countAhead(real, tag.baseBranch);
        // Make the checkout addressable by repo id (review it in cr-worktree) without adding it to "recent".
        if (!info.isMain) await this.#repos.trackLocation(real).catch(() => undefined);
      }
      out.push(info);
    }
    return out;
  }

  /** `worktree.create`: a new branch in a new worktree, from `from` (default: the main checkout's HEAD). */
  async create(repoId: string, branch: string, from?: string): Promise<WorktreeInfo> {
    const repo = await this.#repos.requireLocation(repoId);
    if (repo.kind === 'folder') fail('not_a_repo', 'A folder has no worktrees');
    const main = repo.mainPath;
    const base = from ?? (await currentBranch(main));
    const created = await this.#add(main, branch, from ?? 'HEAD', main, { baseBranch: base });
    const list = await this.list(repoId);
    return list.find((w) => w.path === created.path) ?? fail('internal', 'worktree vanished after create');
  }

  /**
   * Worktree for a new session that starts from `fromCheckout`'s HEAD (a hub child branches from its
   * parent's checkout). Branch `wt/<slug of title>`, made unique.
   */
  async createForSession(
    fromCheckout: string,
    title: string,
    tag: { sessionId?: string; sessionTitle?: string } = {},
  ): Promise<{ path: string; branch: string; baseBranch: string | null }> {
    const main = await this.#mainOfCheckout(fromCheckout);
    const baseBranch = await currentBranch(fromCheckout);
    const branch = await this.uniqueBranch(main, `wt/${slugify(title)}`);
    const r = await this.#add(fromCheckout, branch, 'HEAD', main, { ...tag, baseBranch });
    return { path: r.path, branch, baseBranch };
  }

  /** The branch name `createForSession` would pick right now (shown on the spawn card). */
  async previewBranch(fromCheckout: string, title: string): Promise<string> {
    return this.uniqueBranch(await this.#mainOfCheckout(fromCheckout), `wt/${slugify(title)}`);
  }

  async uniqueBranch(main: string, want: string): Promise<string> {
    for (let n = 1; n < 100; n++) {
      const b = n === 1 ? want : `${want}-${n}`;
      const exists =
        (await runGit(main, ['show-ref', '--verify', '--quiet', `refs/heads/${b}`])).exitCode === 0;
      const dirTaken = await stat(this.#dirFor(main, b)).then(
        () => true,
        () => false,
      );
      if (!exists && !dirTaken) return b;
    }
    return fail('conflict', 'could not find a free branch name');
  }

  /** Can a session get a worktree of its own from `dir`? Not in a plain folder: it works in the folder itself. */
  async hasRepository(dir: string): Promise<boolean> {
    const r = await runGit(dir, ['rev-parse', '--is-inside-work-tree']).catch((e: NodeJS.ErrnoException) => {
      // No git on this computer: nothing to make a worktree with.
      if (e.code === 'ENOENT') return null;
      throw e;
    });
    if (!r || /not a git repository \(or any/.test(r.stderr)) return false;
    // A repository git cannot read is not a plain folder: say so instead of sharing the checkout.
    if (r.exitCode !== 0) throw new GitError(r);
    return r.stdout.trim() === 'true';
  }

  /** Branch checked out in a checkout, or null when detached. */
  branchOf(checkout: string): Promise<string | null> {
    return currentBranch(checkout);
  }

  /** Remember which session a worktree belongs to (shown in the switcher and the review banner). */
  async tag(worktreePath: string, tag: Partial<WorktreeTag>): Promise<void> {
    await this.#load();
    const real = await realpath(worktreePath).catch(() => worktreePath);
    this.#tags[real] = { createdAt: new Date().toISOString(), ...this.#tags[real], ...tag };
    await writeJson(this.#file, this.#tags);
  }

  /** A deleted session: its worktrees stay, without its id and title. */
  async untag(sessionId: string): Promise<void> {
    await this.#load();
    const mine = Object.entries(this.#tags).filter(([, t]) => t.sessionId === sessionId);
    if (!mine.length) return;
    for (const [dir, { sessionId: _id, sessionTitle: _title, ...rest }] of mine) this.#tags[dir] = rest;
    await writeJson(this.#file, this.#tags);
  }

  async remove(repoId: string, wtPath: string, force = false, deleteBranch = false): Promise<GitOpResult> {
    const main = await this.mainPathOf(repoId);
    const list = await this.list(repoId);
    const want = await realpath(wtPath).catch(() => path.resolve(wtPath));
    const entry = list.find((w) => w.path === want);
    // Only linked worktrees of this repo, never the main checkout or an arbitrary folder.
    if (!entry) return fail('not_found', 'not a worktree of this repository');
    if (entry.isMain) return fail('forbidden', 'the main checkout cannot be removed');
    if (this.#inUse(entry.path))
      return fail(
        'conflict',
        'An agent still has work in this checkout. Finish or stop that work before removing it.',
      );
    const args = ['worktree', 'remove', ...(force ? ['--force'] : []), entry.path];
    const r = await runGit(main, args);
    let result: GitOpResult = { ok: r.exitCode === 0, ...r };
    if (result.ok && deleteBranch && entry.branch) {
      const b = await runGit(main, ['branch', '-D', '--', entry.branch]);
      result = {
        ok: b.exitCode === 0,
        command: `${r.command} && ${b.command}`,
        stdout: r.stdout + b.stdout,
        stderr: r.stderr + b.stderr,
        exitCode: b.exitCode,
      };
    }
    if (r.exitCode === 0) {
      await this.#load();
      delete this.#tags[entry.path];
      await writeJson(this.#file, this.#tags);
    }
    return result;
  }

  #dirFor(main: string, branch: string): string {
    const root = this.#root();
    const name = path.basename(main);
    const base =
      !root || root === 'sibling' ? path.join(path.dirname(main), `${name}.wt`) : path.join(root, name);
    return path.join(base, dirForBranch(branch));
  }

  async #add(cwd: string, branch: string, startPoint: string, main: string, tag: Partial<WorktreeTag>) {
    // A worktree starts from a commit; git only says "invalid reference: HEAD".
    if (startPoint === 'HEAD' && (await runGit(cwd, ['rev-parse', '--verify', '-q', 'HEAD'])).exitCode !== 0)
      fail('conflict', NO_COMMITS);
    let dir = this.#dirFor(main, branch);
    // Reusing a branch name is fine. Reusing an old chat's path would route its next turn
    // into the new agent's checkout. Git still refuses an existing or dirty destination.
    const parent = await realpath(path.dirname(dir)).catch(() => path.dirname(dir));
    if (this.#saved(path.join(parent, path.basename(dir)))) dir += `-${randomUUID().slice(0, 8)}`;
    try {
      await git(cwd, ['worktree', 'add', '-b', branch, '--', dir, startPoint]);
    } catch (e) {
      if (e instanceof GitError) fail('git_failed', e.message, { command: e.result.command });
      throw e;
    }
    const real = await realpath(dir);
    await this.tag(real, tag);
    return { path: real };
  }

  async #mainOfCheckout(checkout: string): Promise<string> {
    const info = await this.#repos.inspectLocation(checkout);
    return info.mainPath;
  }
}

async function currentBranch(checkout: string): Promise<string | null> {
  const r = await runGit(checkout, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  return r.exitCode === 0 ? r.stdout.trim() : null;
}

async function countChanges(checkout: string): Promise<number> {
  const r = await runGit(checkout, ['status', '--porcelain=v1', '--untracked-files=all']);
  return r.exitCode === 0 ? r.stdout.split('\n').filter(Boolean).length : 0;
}

async function countAhead(checkout: string, base: string): Promise<number> {
  const r = await runGit(checkout, ['rev-list', '--count', `refs/heads/${base}..HEAD`]);
  return r.exitCode === 0 ? Number(r.stdout.trim()) || 0 : 0;
}
