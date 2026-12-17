import type { RecentRepo, RepoInfo } from '@aieditor/shared';

/* "Ask AI" about marked text (Code review, Preview): the pure parts. The UI is components/AskAi.tsx. */

/** Lines of the file the marked text covers, 1-based and inclusive. */
export interface LineRange {
  from: number;
  to: number;
  /** The numbers belong to the version before the change (removed lines, or the old column of a split diff). */
  old?: boolean;
}

/** What the user marked in a view. */
export interface AskSelection {
  /** The marked text as shown: what Copy copies and the popup quotes. */
  text: string;
  lines?: LineRange | undefined;
  /** The same lines as a unified diff (`+`, `-`, space), when removed and kept lines were marked together. */
  diff?: string | undefined;
}

/** The file the marked text is from. */
export interface AskSource {
  /** Relative to the repository the view shows. */
  path: string;
  /** Which version the view shows when it is not the files on disk: "commit 1a2b3c4". */
  version?: string | undefined;
}

const QUOTE_MAX = 160;
const TITLE_MAX = 60;
/** Longest marked text sent along; the agent can read the rest from the file. */
export const SELECTION_MAX = 100_000;

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();
const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

/** The marked text on one short line, for the popup. */
export const quotePreview = (text: string, max = QUOTE_MAX): string => cut(oneLine(text), max);

/** The session title: the question's first line, kept short. */
export function askTitle(question: string): string {
  const first = question.split('\n').map(oneLine).find(Boolean) ?? '';
  return cut(first, TITLE_MAX);
}

/** "line 12" or "lines 12–18". */
export const lineLabel = (l: LineRange): string =>
  l.from === l.to ? `line ${l.from}` : `lines ${l.from}–${l.to}`;

/** The lines a character range of `source` touches. A range that ends right after a line break stops on the line before. */
export function linesOfRange(source: string, start: number, end: number): LineRange {
  const lineAt = (offset: number) => {
    let n = 1;
    for (let i = source.indexOf('\n'); i !== -1 && i < offset; i = source.indexOf('\n', i + 1)) n++;
    return n;
  };
  const from = lineAt(start);
  const last = end > start && source[end - 1] === '\n' ? end - 1 : end;
  return { from, to: Math.max(from, lineAt(last)) };
}

/** A code fence no run of backticks in `text` can close. */
function fenceFor(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  return '`'.repeat(Math.max(3, longest + 1));
}

/**
 * The first message of the new session: the file, the lines when the view knows them, the marked text in a
 * code fence, then the question.
 */
export function buildAskPrompt(source: AskSource, sel: AskSelection, question: string): string {
  const where = [
    sel.lines && (sel.lines.old ? `${lineLabel(sel.lines)} before the change` : lineLabel(sel.lines)),
    source.version,
  ].filter(Boolean);
  const head = `File: ${source.path}${where.length ? ` (${where.join(', ')})` : ''}`;
  const full = (sel.diff ?? sel.text).replace(/\s+$/, '');
  const body = full.length > SELECTION_MAX ? full.slice(0, SELECTION_MAX) : full;
  const fence = fenceFor(body);
  const what = sel.diff
    ? 'Selected lines of the diff:'
    : sel.lines?.old
      ? 'Selected text (from the version before the change):'
      : 'Selected text:';
  return [
    head,
    '',
    what,
    `${fence}${sel.diff ? 'diff' : ''}`,
    body,
    fence,
    ...(body.length < full.length ? ['(The selection is longer; this is its beginning.)'] : []),
    '',
    question.trim(),
  ].join('\n');
}

/** Where the new session starts and how the view's paths read from there. */
export interface AskTarget {
  repoId: string;
  worktree: 'main' | { path: string };
  /** Put before the view's path so it is relative to the session's folder ("" or "apps/web/"). */
  prefix: string;
}

/** Where the checkout is, for a session that works in the folder above it (`prefix`). */
const inCheckout = (prefix: string) => (prefix ? ` The repository is in \`${prefix}\`.` : '');

/** First message: resolve the conflicts of a merge (or pull) that stopped. Paths as the review shows them. */
export function conflictPrompt(
  merge: { theirs: string; into: string; files: readonly string[] },
  prefix = '',
): string {
  const n = merge.files.length;
  return [
    `I'm merging ${merge.theirs} into ${merge.into} and ${n} ${n === 1 ? 'file has' : 'files have'} conflicts:`,
    ...merge.files.map((f) => `- ${prefix}${f}`),
    '',
    `Please resolve them carefully and explain each choice. Leave the merge commit to me.${inCheckout(prefix)}`,
  ].join('\n');
}

/** First message: a git command that failed, with everything it printed. */
export function gitFailurePrompt(command: string, output: string, prefix = ''): string {
  const text = `$ ${command}\n${output}`.trim();
  const fence = fenceFor(text);
  return `A git command failed in this repository. Please find out why and propose a fix. Do not force-push.${inCheckout(prefix)}\n\n${fence}\n${text}\n${fence}`;
}

/** Either separator (Windows, D19), no trailing slash. */
const slashes = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '');
const inside = (dir: string, p: string) => slashes(p).startsWith(`${slashes(dir)}/`);

/**
 * The session belongs to a workspace the Agent screen lists, and works in the checkout the view shows:
 * - the view's repository is an open workspace: there, in its folder;
 * - a linked worktree of an open repository: under that repository, in the worktree;
 * - a repository inside an open folder workspace: in the folder, paths prefixed with the way down to it.
 */
export function askTarget(
  repo: Pick<RepoInfo, 'id' | 'path' | 'isWorktree' | 'mainPath'>,
  repos: readonly Pick<RecentRepo, 'id' | 'path' | 'kind'>[],
): AskTarget {
  if (repos.some((r) => r.id === repo.id)) return { repoId: repo.id, worktree: 'main', prefix: '' };
  const main = repo.isWorktree ? repos.find((r) => slashes(r.path) === slashes(repo.mainPath)) : undefined;
  if (main) return { repoId: main.id, worktree: { path: repo.path }, prefix: '' };
  const folder = repos
    .filter((r) => r.kind === 'folder' && inside(r.path, repo.path))
    .sort((a, b) => b.path.length - a.path.length)[0];
  if (folder) {
    const down = slashes(repo.path).slice(slashes(folder.path).length + 1);
    return { repoId: folder.id, worktree: 'main', prefix: `${down}/` };
  }
  return { repoId: repo.id, worktree: 'main', prefix: '' };
}
