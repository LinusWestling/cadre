import type { GitOpResult, GitStatus, GitStatusEntry } from '@aieditor/shared';
import type { CommitProgress } from './CommitBar.tsx';

type Result = GitOpResult | undefined;
type Stage = { action: 'stage' | 'unstage'; paths?: string[] | undefined; hunk?: boolean };
type Pending = Stage & { done: Promise<Result> };
type State = {
  message: string;
  edits: number;
  stages: Pending[];
  progress?: CommitProgress | undefined;
  confirmed?: GitStatus | undefined;
};
const empty: State = { message: '', edits: 0, stages: [] };

// RPC results and watcher events both carry a daemon timestamp. Don't flash
// the old list again between a write reply and its corresponding git.changed.
export function latestStatus(status: GitStatus, confirmed: GitStatus | undefined) {
  return confirmed?.repoId === status.repoId && confirmed.at > status.at ? confirmed : status;
}

function apply(entry: GitStatusEntry, action: Stage['action']): GitStatusEntry | undefined {
  const { index, worktree } = entry;
  if (action === 'stage') {
    if (worktree === 'unmodified') return entry;
    if (index === 'added' && worktree === 'deleted') return;
    const next =
      index === 'untracked' ? 'added' : worktree === 'deleted' || index === 'unmodified' ? worktree : index;
    return { ...entry, index: next, worktree: 'unmodified' };
  }
  if (index === 'unmodified' || index === 'untracked') return entry;
  if (index === 'added' || index === 'copied') {
    if (worktree === 'deleted') return;
    return { ...entry, index: 'untracked', worktree: 'untracked' };
  }
  return { ...entry, index: 'unmodified', worktree: worktree === 'unmodified' ? index : worktree };
}

export function projectedStatus(status: GitStatus, state: Pick<State, 'stages' | 'progress'>): GitStatus {
  const committing = state.progress?.phase === 'commit';
  if (status.operation || status.counts.conflicted || (!state.stages.length && !committing)) return status;
  const byPath = new Map<string, Stage['action']>();
  let all: Stage['action'] | undefined;
  for (const { action, paths, hunk } of state.stages) {
    if (hunk) continue;
    if (paths) for (const path of paths) byPath.set(path, action);
    else {
      all = action;
      byPath.clear();
    }
  }
  const entries: GitStatusEntry[] = [];
  const counts = { staged: 0, unstaged: 0, untracked: 0, conflicted: 0 };
  const append = (original: GitStatusEntry) => {
    const action = byPath.get(original.path) ?? all;
    let e = action ? apply(original, action) : original;
    if (!e) return;
    if (committing && e.index !== 'unmodified' && e.index !== 'untracked') {
      if (e.worktree === 'unmodified') return;
      e = { path: e.path, index: 'unmodified', worktree: e.worktree };
    }
    entries.push(e);
    if (e.index === 'untracked') counts.untracked++;
    else {
      if (e.index !== 'unmodified') counts.staged++;
      if (e.worktree !== 'unmodified') counts.unstaged++;
    }
  };
  for (const original of status.entries) {
    // Resetting a rename touches both paths. A quick second click on either
    // path must only affect that path, just as a subsequent git add would.
    const { index, worktree, path, origPath } = original;
    if (
      index === 'renamed' &&
      origPath &&
      ((byPath.get(origPath) ?? all) === 'unstage' || (byPath.get(path) ?? all) === 'unstage')
    ) {
      append({ path: origPath, index: 'unmodified', worktree: 'deleted' });
      if (worktree !== 'deleted') append({ path, index: 'untracked', worktree: 'untracked' });
    } else append(original);
  }
  return { ...status, entries, counts, clean: !entries.length };
}

// Git may combine an added file and a deletion into a single rename.
function stagedSet(status: GitStatus) {
  const paths = new Set<string>();
  for (const e of status.entries) {
    if (e.index === 'unmodified' || e.index === 'untracked') continue;
    // Untracked repositories have a trailing slash until git add records a gitlink.
    paths.add(e.nestedRepo ? e.path.replace(/\/$/, '') : e.path);
    if (e.index === 'renamed' && e.origPath) paths.add(e.origPath);
  }
  return paths;
}
function matchesIndex(expected: GitStatus, actual: GitStatus) {
  const paths = stagedSet(expected);
  const staged = stagedSet(actual);
  if (paths.size !== staged.size) return false;
  for (const path of paths) if (!staged.has(path)) return false;
  return true;
}

/** The daemon serializes index writes. Send them immediately in click order,
 * but don't send a dependent commit until every earlier stage has succeeded.
 * Work and drafts belong to the checkout even when the tab is hidden. */
export function createReviewWrites() {
  const states = new Map<string, State>();
  const subs = new Set<() => void>();
  const get = (id: string) => states.get(id) ?? empty;
  const update = (id: string, patch: Partial<State>) => {
    const next = { ...get(id), ...patch };
    if (!next.message && !next.stages.length && !next.progress && !next.confirmed) states.delete(id);
    else states.set(id, next);
    for (const fn of subs) fn();
  };
  function confirmed(id: string, result: Result) {
    const prior = get(id).confirmed;
    const status = result?.status;
    return status?.repoId === id && (!prior || status.at >= prior.at) ? status : prior;
  }
  return {
    get,
    blocks(id: string, method: string) {
      const { stages, progress } = get(id);
      if (!stages.length && !progress) return false;
      switch (method) {
        case 'git.checkout':
        case 'git.branch.create':
        case 'git.discard':
        case 'git.pull':
        case 'git.stash.push':
        case 'git.stash.pop':
        case 'git.stash.apply':
        case 'git.merge':
          return true;
        case 'git.push':
          return progress?.phase === 'commit';
        default:
          return false;
      }
    },
    subscribe(fn: () => void) {
      subs.add(fn);
      return () => {
        subs.delete(fn);
      };
    },
    edit(id: string, message: string) {
      update(id, { message, edits: get(id).edits + 1 });
    },
    observed(status: GitStatus) {
      const last = get(status.repoId).confirmed;
      if (last && status.at >= last.at) update(status.repoId, { confirmed: undefined });
    },
    async stage(id: string, change: Stage, run: () => Promise<Result>) {
      const state = get(id);
      if (state.progress?.phase === 'commit') return;
      const pending = { ...change, done: run() };
      update(id, { stages: [...state.stages, pending] });
      let result: Result;
      try {
        result = await pending.done;
        return result;
      } finally {
        update(id, { stages: get(id).stages.filter((s) => s !== pending), confirmed: confirmed(id, result) });
      }
    },
    async commit(
      status: GitStatus,
      run: () => Promise<Result>,
      push?: (commit: GitOpResult) => Promise<Result>,
      blocked?: () => void,
    ) {
      const id = status.repoId;
      const state = get(id);
      if (state.progress || !state.message.trim() || state.stages.some((s) => s.hunk)) return false;
      const expected = projectedStatus(status, state);
      if (!expected.counts.staged) return false;
      update(id, { message: '', progress: { phase: 'commit', push: !!push } });
      let committed = false;
      let result: Result;
      try {
        if (state.stages.length) {
          const results = await Promise.all(state.stages.map((s) => s.done));
          const last = results.at(-1)?.status;
          if (
            !last ||
            !matchesIndex(expected, last) ||
            results.some(
              (r) =>
                !r?.ok ||
                !r.status ||
                r.status.repoId !== id ||
                r.status.branch.oid !== status.branch.oid ||
                r.status.branch.branch !== status.branch.branch ||
                r.status.operation ||
                r.status.counts.conflicted,
            )
          ) {
            blocked?.();
            return false;
          }
        }
        result = await run();
        if (!result?.ok) return false;
        committed = true;
        if (push) {
          update(id, { confirmed: confirmed(id, result), progress: { phase: 'push', push: true } });
          result = await push(result);
        }
        return true;
      } finally {
        const current = get(id);
        update(id, {
          confirmed: confirmed(id, result),
          progress: undefined,
          message: committed || current.edits !== state.edits ? current.message : state.message,
        });
      }
    },
  };
}
export const reviewWrites = createReviewWrites();
