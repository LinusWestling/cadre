/** Repository + Git domain types (D5, D10). Every git op shows its result or error (spec). */

export type RepoId = string;

/** Maximum source length (UTF-16 code units) for the editor and diff symbol index. */
export const REVIEW_SOURCE_LIMIT = 180_000;

// Type-based lookup may cross source/header or script extensions within
// the same language. Only these fixed suffixes are used in Git pathspecs.
const typeFiles = [
  ['cs', 'csx'],
  ['java'],
  ['kt', 'kts'],
  ['scala', 'sc'],
  ['swift'],
  ['dart'],
  ['php', 'phtml'],
  ['rs'],
  ['go'],
  ['c', 'h'],
  ['cpp', 'cc', 'cxx', 'hpp', 'hh', 'hxx', 'h'],
  ['m', 'mm', 'h'],
];
export function reviewTypeExtensions(path: string) {
  const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
  return typeFiles.find((group) => group.includes(ext)) ?? [];
}

export interface BranchHead {
  /** Branch name, or null when HEAD is detached. */
  branch: string | null;
  oid: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
}

/** A workspace is a git repository or a plain folder (which may hold several repositories). */
export type RepoKind = 'repo' | 'folder';

export interface RepoInfo {
  id: RepoId;
  /** 'folder': not a git repository; git methods answer `not_a_repo`, `head` is empty. */
  kind: RepoKind;
  /** Absolute, real path of this checkout's top level. */
  path: string;
  name: string;
  /** True when `path` is a linked worktree; `mainPath` is then the main checkout. */
  isWorktree: boolean;
  mainPath: string;
  head: BranchHead;
}

export interface RecentRepo {
  /** Canonical Board owner for a linked checkout. */
  mainRepoId?: string;
  id: RepoId;
  path: string;
  name: string;
  lastOpenedAt: string;
  /** Absent in older stored lists: a repository. */
  kind?: RepoKind;
  /** Removed from the project lists (repo.forget). Still known, so its chats keep their name and keep working. */
  hidden?: boolean;
}

/** A git repository found inside a folder workspace (repo.children). `id` works with every repo method. */
export interface RepoChild {
  id: RepoId;
  /** Absolute, real path. */
  path: string;
  /** Path relative to the folder, e.g. "aieditor/app". */
  rel: string;
  name: string;
  branch: string | null;
  /** Changed files (git status entries). */
  changed: number;
}

export type GitFileState =
  | 'unmodified'
  | 'modified'
  | 'added'
  | 'deleted'
  | 'renamed'
  | 'copied'
  | 'typechange'
  | 'untracked'
  | 'ignored'
  | 'conflicted';

export type ConflictKind =
  | 'both-modified'
  | 'both-added'
  | 'both-deleted'
  | 'added-by-us'
  | 'added-by-them'
  | 'deleted-by-us'
  | 'deleted-by-them';

export interface GitStatusEntry {
  path: string;
  /** Set for renames/copies. */
  origPath?: string;
  /** State in the index (staged side). */
  index: GitFileState;
  /** State in the working tree (unstaged side). */
  worktree: GitFileState;
  conflict?: ConflictKind;
  submodule?: boolean;
  /** Untracked directory (`app/`) that holds its own `.git`: a separate repository, not a folder of files. */
  nestedRepo?: boolean;
}

export interface GitStatus {
  repoId: RepoId;
  branch: BranchHead;
  entries: GitStatusEntry[];
  counts: { staged: number; unstaged: number; untracked: number; conflicted: number };
  clean: boolean;
  /** Set while a merge (or similar) is in progress: drives the conflict resolver (cr-conflict). */
  operation?: { kind: 'merge' | 'rebase' | 'cherry-pick' | 'revert'; message?: string };
  /** ISO time of the last fetch in this repo (FETCH_HEAD), for "fetched 3 min ago" (cr-empty). */
  lastFetchAt?: string;
  /** ISO time the status was read. */
  at: string;
}

export interface DiffLine {
  kind: 'context' | 'add' | 'del' | 'meta';
  text: string;
  oldNo?: number;
  newNo?: number;
}

export interface DiffHunk {
  /** Stable id within one diff result: used to stage/unstage/discard a single hunk. */
  id: string;
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLine[];
}

export interface GitDiffFile {
  path: string;
  oldPath?: string;
  status: GitFileState;
  binary: boolean;
  additions: number;
  deletions: number;
  hunks: DiffHunk[];
}

export interface GitBranch {
  name: string;
  remote: boolean;
  current: boolean;
  upstream?: string;
  ahead?: number;
  behind?: number;
  /** Checked out in another linked worktree at this path (cannot be switched to here). */
  worktreePath?: string;
  lastCommit?: { oid: string; subject: string; date: string };
}

export interface GitCommit {
  oid: string;
  short: string;
  subject: string;
  body?: string;
  author: string;
  email: string;
  date: string;
  parents: string[];
  refs: string[];
}

export interface GitActivity {
  /** Days with commits, oldest first. Dates are the author's local YYYY-MM-DD. */
  days: { date: string; commits: number }[];
}

export interface GitStash {
  index: number;
  ref: string;
  message: string;
  date: string;
}

/** The visible result of a git action (cr-fetched, cr-push-ok, cr-push-err). */
export interface GitOpResult {
  ok: boolean;
  /** The command as shown to the user, e.g. `git push origin feat/x`. */
  command: string;
  stdout: string;
  stderr: string;
  exitCode: number;
  /** Single discard only. A null value means Undo must create a new file exclusively. */
  undoVersion?: string | null;
  /** Fresh status after the op, when cheap to include. */
  status?: GitStatus;
}

/** What `git.merge` would do, computed without touching the work tree (cr-merge). */
export interface GitMergePreview {
  ref: string;
  commits: number;
  filesChanged: number;
  /** Files that would conflict. Empty when the merge is clean or already up to date. */
  conflicts: string[];
  upToDate: boolean;
  fastForward: boolean;
  /** False when this git is too old to predict (needs `merge-tree --write-tree`). */
  predicted: boolean;
}

export interface ConflictFile {
  path: string;
  kind: ConflictKind;
  base: string | null;
  ours: string | null;
  theirs: string | null;
  /** Working-tree content with conflict markers. */
  merged: string;
  /** Not text: the sides and `merged` are empty strings (null still means "absent"); resolve it by side. */
  binary?: boolean;
}

export interface WorktreeInfo {
  path: string;
  branch: string | null;
  head: string | null;
  isMain: boolean;
  locked: boolean;
  /** Session that created it (D5), if any. */
  sessionId?: string;
  /* ---- W4 additions ---- */
  /** Repo id of this checkout, for `repo.get` (review a worktree: cr-worktree). */
  repoId?: string;
  /** Title of the session that created it. */
  sessionTitle?: string;
  /** Branch it was created from (merge-back target). */
  baseBranch?: string | null;
  /** Uncommitted changes in this checkout (`1 changed`). */
  changed?: number;
  /** Commits ahead of `baseBranch`. */
  ahead?: number;
}

export interface FileEntry {
  name: string;
  path: string;
  type: 'file' | 'dir' | 'symlink';
  size?: number;
}

export interface FileContent {
  path: string;
  content: string;
  encoding: 'utf8' | 'base64';
  binary: boolean;
  size: number;
  /** Modification time in ms; pass back to fs.write to detect concurrent edits. */
  mtimeMs: number;
}

/** What the whole checkout would contribute, including commits since the comparison base. */
export interface GitTaskResult {
  revision: string;
  branch: string | null;
  head: string | null;
  /** Null compares with HEAD (or the empty tree before the first commit). */
  base: string | null;
  files: number;
  additions: number;
  deletions: number;
  /** Large untracked files count as files but their lines were skipped. */
  partial: boolean;
  dirty: boolean;
  firstPath?: string;
  blocked?: string;
  checks: GitTaskChecks;
  /** GitHub owner/repository, never the remote URL or credentials. */
  github?: string;
  /** Proposed pull request destination. Absent for the default branch and detached HEAD. */
  prBase?: string;
  published: boolean;
}

export interface GitTaskChecks {
  scripts: { name: string; script: string }[];
  automatic: boolean;
  state: 'unrun' | 'running' | 'passed' | 'failed' | 'cancelled' | 'stale';
  output?: string;
}

export interface GitPullRequest {
  url: string;
  number: number;
  head: string;
  base: string;
  ci: 'pending' | 'failed' | 'passed' | 'none' | 'unknown';
}
