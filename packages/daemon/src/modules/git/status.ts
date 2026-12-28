import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { BranchHead, ConflictKind, GitFileState, GitStatus, GitStatusEntry } from '@aieditor/shared';
import { git } from './runner.ts';

export const STATE: Record<string, GitFileState> = {
  '.': 'unmodified',
  M: 'modified',
  T: 'typechange',
  A: 'added',
  D: 'deleted',
  R: 'renamed',
  C: 'copied',
  U: 'conflicted',
};

const CONFLICT: Record<string, ConflictKind> = {
  DD: 'both-deleted',
  AU: 'added-by-us',
  UD: 'deleted-by-them',
  UA: 'added-by-them',
  DU: 'deleted-by-us',
  AA: 'both-added',
  UU: 'both-modified',
};

/** Parse `git status --porcelain=v2 --branch -z`. Pure: unit-tested without git. */
export function parsePorcelainV2(raw: string, repoId: string, at = new Date().toISOString()): GitStatus {
  const branch: BranchHead = { branch: null, oid: null, upstream: null, ahead: 0, behind: 0 };
  const entries: GitStatusEntry[] = [];
  const parts = raw.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const rec = parts[i];
    if (!rec) continue;
    if (rec.startsWith('# ')) {
      const [key, ...rest] = rec.slice(2).split(' ');
      const val = rest.join(' ');
      if (key === 'branch.oid') branch.oid = val === '(initial)' ? null : val;
      else if (key === 'branch.head') branch.branch = val === '(detached)' ? null : val;
      else if (key === 'branch.upstream') branch.upstream = val;
      else if (key === 'branch.ab') {
        const m = /^\+(\d+) -(\d+)$/.exec(val);
        if (m) {
          branch.ahead = Number(m[1]);
          branch.behind = Number(m[2]);
        }
      }
      continue;
    }
    const type = rec[0];
    if (type === '?' || type === '!') {
      const st: GitFileState = type === '?' ? 'untracked' : 'ignored';
      entries.push({ path: rec.slice(2), index: st, worktree: st });
      continue;
    }
    if (type === '1' || type === '2' || type === 'u') {
      // Field counts before the path: 1 → 8, 2 → 9, u → 10.
      const nFields = type === '1' ? 8 : type === '2' ? 9 : 10;
      const fields = rec.split(' ');
      const xy = fields[1] ?? '..';
      const sub = fields[2] ?? 'N...';
      const path = fields.slice(nFields).join(' ');
      const entry: GitStatusEntry = {
        path,
        index: STATE[xy[0] ?? '.'] ?? 'modified',
        worktree: STATE[xy[1] ?? '.'] ?? 'modified',
      };
      if (sub[0] === 'S') entry.submodule = true;
      if (type === '2') {
        entry.origPath = parts[i + 1] ?? '';
        i += 1;
      }
      if (type === 'u') {
        entry.index = 'conflicted';
        entry.worktree = 'conflicted';
        entry.conflict = CONFLICT[xy] ?? 'both-modified';
      }
      entries.push(entry);
    }
  }
  const counts = { staged: 0, unstaged: 0, untracked: 0, conflicted: 0 };
  for (const e of entries) {
    if (e.index === 'conflicted') counts.conflicted++;
    else if (e.index === 'untracked') counts.untracked++;
    else if (e.index === 'ignored') continue;
    else {
      if (e.index !== 'unmodified') counts.staged++;
      if (e.worktree !== 'unmodified') counts.unstaged++;
    }
  }
  const visible = entries.filter((e) => e.index !== 'ignored');
  return { repoId, branch, entries: visible, counts, clean: visible.length === 0, at };
}

export async function readStatus(cwd: string, repoId: string): Promise<GitStatus> {
  const raw = await git(cwd, [
    '--no-optional-locks',
    'status',
    '--porcelain=v2',
    '--branch',
    '-z',
    '--untracked-files=all',
  ]);
  const status = parsePorcelainV2(raw, repoId);
  await markNestedRepos(cwd, status.entries);
  return status;
}

/** Flag untracked directory entries (`app/`) that contain a `.git` dir or file: git lists a nested repo as one entry. */
export async function markNestedRepos(cwd: string, entries: GitStatusEntry[]): Promise<void> {
  await Promise.all(
    entries.map(async (e) => {
      if (e.index !== 'untracked' || !e.path.endsWith('/')) return;
      if (
        await stat(join(cwd, e.path, '.git')).then(
          () => true,
          () => false,
        )
      )
        e.nestedRepo = true;
    }),
  );
}

export async function readHead(cwd: string): Promise<BranchHead> {
  // The branch headers are independent of untracked files and dirty submodules.
  const raw = await git(cwd, [
    '--no-optional-locks',
    'status',
    '--porcelain=v2',
    '--branch',
    '-z',
    '--untracked-files=no',
    '--ignore-submodules=all',
  ]);
  return parsePorcelainV2(raw, '').branch;
}
