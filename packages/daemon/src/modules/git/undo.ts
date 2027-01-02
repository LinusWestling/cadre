import { isUtf8 } from 'node:buffer';
import { readFile, stat } from 'node:fs/promises';
import type { DiffHunk } from '@aieditor/shared';
import { fileVersion } from '../../core/fileVersion.ts';
import { resolveOutsideGit } from '../../core/paths.ts';
import { runGitBuffer } from './runner.ts';

const MAX_UNDO_BYTES = 10_000_000;
export type UndoCheck = () => Promise<string | undefined>;

/** Apply the hunks that will remain to the index text. Preserve line endings, including missing final LF. */
function withRemaining(index: Buffer, remaining: DiffHunk[]) {
  if (!remaining.length) return index;
  const lines = index.toString('utf8').match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const parts: string[] = [];
  let at = 0;
  for (const hunk of remaining) {
    const start = hunk.oldLines ? hunk.oldStart - 1 : hunk.oldStart;
    if (start < at || start + hunk.oldLines > lines.length) return undefined;
    parts.push(lines.slice(at, start).join(''));
    hunk.lines.forEach((line, i) => {
      if (line.kind === 'add' || line.kind === 'context')
        parts.push(line.text, hunk.lines[i + 1]?.kind === 'meta' ? '' : '\n');
    });
    at = start + hunk.oldLines;
  }
  parts.push(lines.slice(at).join(''));
  return Buffer.from(parts.join(''));
}

/** Set the expectation before Git writes. If filters or concurrent edits change the result, omit Undo. */
export async function prepareUndo(
  root: string,
  rel: string,
  remaining: DiffHunk[] = [],
): Promise<UndoCheck | undefined> {
  try {
    const blob = await runGitBuffer(root, ['cat-file', 'blob', `:0:${rel}`], {
      maxStdoutBytes: MAX_UNDO_BYTES,
    });
    if (blob.exitCode !== 0 || !isUtf8(blob.stdout) || blob.stdout.includes(0)) return;
    const expected = withRemaining(blob.stdout, remaining);
    if (!expected || expected.length > MAX_UNDO_BYTES) return;
    return async () => {
      const abs = await resolveOutsideGit(root, rel);
      const before = await fileVersion(abs);
      if (!before || (await stat(abs)).size !== expected.length) return;
      if (!(await readFile(abs)).equals(expected)) return;
      return (await fileVersion(abs)) === before ? before : undefined;
    };
  } catch {
    // Undo is optional for unreadable or oversized index entries.
    return undefined;
  }
}
