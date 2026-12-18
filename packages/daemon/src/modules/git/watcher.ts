import { type FSWatcher, watch } from 'node:fs';
import path from 'node:path';
import type { EventBus } from '../../core/events.ts';
import type { Logger } from '../../core/log.ts';
import type { RepoRef } from './action.ts';
import { fullStatus, gitDirs } from './checkoutStatus.ts';

const DEBOUNCE_MS = 200;
const MAX_WATCHED = 8;

/** `.git` entries whose change can alter what the UI shows. Everything else under `.git` is noise. */
const GIT_RELEVANT =
  /^(index|HEAD|MERGE_HEAD|MERGE_MSG|CHERRY_PICK_HEAD|REVERT_HEAD|FETCH_HEAD|packed-refs|refs(\/.*)?|rebase-(merge|apply)(\/.*)?)$/;

const IGNORED_DIRS = new Set(['node_modules', '.DS_Store']);

interface Entry {
  repo: RepoRef;
  watchers: FSWatcher[];
  timer?: NodeJS.Timeout;
  paths: Set<string>;
  gitTouched: boolean;
  last: string;
}

/**
 * Debounced watcher on the work tree and the git dir. Emits `fs.changed` (work tree paths) and
 * `git.changed` (fresh status). Watchers are not persistent, so they never keep the daemon alive.
 */
export class RepoWatchers {
  #entries = new Map<string, Entry>();
  #bus: EventBus;
  #log: Logger;

  constructor(bus: EventBus, log: Logger) {
    this.#bus = bus;
    this.#log = log;
  }

  /** Start watching a repo (idempotent). The least recently ensured repo is dropped past the cap. */
  async ensure(repo: RepoRef): Promise<void> {
    const existing = this.#entries.get(repo.id);
    if (existing) {
      this.#entries.delete(repo.id);
      this.#entries.set(repo.id, existing);
      return;
    }
    if (this.#entries.size >= MAX_WATCHED) {
      const oldest = this.#entries.keys().next().value;
      if (oldest) this.close(oldest);
    }
    const entry: Entry = { repo, watchers: [], paths: new Set(), gitTouched: false, last: '' };
    this.#entries.set(repo.id, entry);
    try {
      const { gitDir } = await gitDirs(repo.path);
      if (this.#entries.get(repo.id) !== entry) return;
      const roots: Array<{ dir: string; isGit: boolean }> = [{ dir: repo.path, isGit: false }];
      if (!gitDir.startsWith(`${repo.path}${path.sep}`)) roots.push({ dir: gitDir, isGit: true });
      for (const { dir, isGit } of roots) {
        const w = watch(dir, { recursive: true, persistent: false }, (_ev, name) => {
          if (name) this.#onEvent(entry, name.toString(), isGit);
        });
        w.on('error', (e) => this.#log.warn('watcher error', { repo: repo.id, error: String(e) }));
        entry.watchers.push(w);
      }
      entry.last = JSON.stringify({ ...(await fullStatus(repo)), at: '' });
    } catch (e) {
      this.#log.warn('could not watch repo', { repo: repo.id, error: String(e) });
    }
  }

  #onEvent(entry: Entry, rawName: string, inGitDir: boolean): void {
    const name = rawName.split(path.sep).join('/');
    const parts = name.split('/');
    if (inGitDir || parts[0] === '.git') {
      const rel = inGitDir ? name : parts.slice(1).join('/');
      if (!GIT_RELEVANT.test(rel) || rel.endsWith('.lock')) return;
      entry.gitTouched = true;
    } else {
      if (parts.some((p) => IGNORED_DIRS.has(p))) return;
      entry.paths.add(name);
    }
    this.#schedule(entry);
  }

  #schedule(entry: Entry): void {
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => void this.flush(entry), DEBOUNCE_MS);
    entry.timer.unref();
  }

  /** Emit now (used after our own write operations, so the UI does not wait for the file events). */
  async poke(repo: RepoRef): Promise<void> {
    const entry = this.#entries.get(repo.id);
    if (!entry) return;
    entry.gitTouched = true;
    if (entry.timer) clearTimeout(entry.timer);
    await this.flush(entry);
  }

  async flush(entry: Entry): Promise<void> {
    entry.timer = undefined;
    const paths = [...entry.paths].slice(0, 500);
    const gitTouched = entry.gitTouched;
    entry.paths.clear();
    entry.gitTouched = false;
    if (paths.length) this.#bus.emit('fs.changed', { repoId: entry.repo.id, paths });
    if (!paths.length && !gitTouched) return;
    try {
      const status = await fullStatus(entry.repo);
      const sig = JSON.stringify({ ...status, at: '' });
      if (sig !== entry.last || gitTouched) {
        entry.last = sig;
        this.#bus.emit('git.changed', status);
      }
    } catch (e) {
      this.#log.warn('status after change failed', { repo: entry.repo.id, error: String(e) });
    }
  }

  close(id: string): void {
    const e = this.#entries.get(id);
    if (!e) return;
    if (e.timer) clearTimeout(e.timer);
    for (const w of e.watchers) w.close();
    this.#entries.delete(id);
  }

  closeAll(): void {
    for (const id of [...this.#entries.keys()]) this.close(id);
  }
}
