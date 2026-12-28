import type { DiffLine, GitCommit, GitDiffFile } from '@aieditor/shared';
import type { CommitPair } from '../../domains/git/reviewDiffs.ts';

export type Range = { query: CommitPair; reversed: boolean };
export type FileEntry = Pick<GitDiffFile, 'path' | 'oldPath' | 'status'>;

export function singleCommit(c: GitCommit): Range {
  return { query: { from: c.parents[0] ?? null, to: c.oid }, reversed: false };
}

export function ends(range: Range): CommitPair {
  const { query, reversed } = range;
  return reversed && query.from ? { from: query.to, to: query.from } : query;
}

export function pickEnd(range: Range, side: 'from' | 'to', c: GitCommit): Range {
  const pair = ends(range);
  // Empty tree belongs only to a root commit.
  if (!pair.from && side === 'to') return singleCommit(c);
  return { query: { ...pair, [side]: c.oid }, reversed: false };
}

export function matchCommit(c: GitCommit, search: string) {
  return [c.subject, c.author, c.oid, ...c.refs]
    .join(' ')
    .toLowerCase()
    .includes(search.trim().toLowerCase());
}

export function reverseEntry(file: FileEntry): FileEntry {
  return {
    path: file.oldPath ?? file.path,
    ...(file.oldPath ? { oldPath: file.path } : {}),
    status: file.status === 'added' ? 'deleted' : file.status === 'deleted' ? 'added' : file.status,
  };
}

// Reverse each replacement block separately. Keep the missing-newline annotation
// next to the line it describes, even when it moves to the other side.
function reverseLines(lines: DiffLine[]) {
  const result: DiffLine[] = [];
  const added: DiffLine[] = [];
  let meta = result;
  for (const l of lines) {
    if (l.kind === 'meta') {
      meta.push(l);
      continue;
    }
    if (l.kind === 'context') {
      for (const line of added) result.push(line);
      added.length = 0;
    }
    meta = l.kind === 'del' ? added : result;
    meta.push({
      text: l.text,
      kind: l.kind === 'del' ? 'add' : l.kind === 'add' ? 'del' : 'context',
      ...(l.oldNo !== undefined ? { newNo: l.oldNo } : {}),
      ...(l.newNo !== undefined ? { oldNo: l.newNo } : {}),
    });
  }
  return result.concat(added);
}

/** Only for the read-only commit viewer. Hunk actions always use the original Git patch. */
export function reversePatch(f: GitDiffFile): GitDiffFile {
  return {
    ...f,
    ...reverseEntry(f),
    additions: f.deletions,
    deletions: f.additions,
    hunks: f.hunks.map((h) => ({
      ...h,
      header: h.header.replace(/^@@ -([\d,]+) \+([\d,]+) @@/, '@@ -$2 +$1 @@'),
      oldStart: h.newStart,
      oldLines: h.newLines,
      newStart: h.oldStart,
      newLines: h.oldLines,
      lines: reverseLines(h.lines),
    })),
  };
}

export function patchProgress(total: number, settled: number, read: number) {
  const failed = settled - read;
  return {
    incomplete: read < total,
    failed,
    label: `${read} of ${total} patches read${failed ? ` · ${failed} unavailable` : ''}`,
  };
}
