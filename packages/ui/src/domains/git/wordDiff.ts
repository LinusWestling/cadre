import type { DiffHunk, DiffLine } from '@aieditor/shared';

/** Changed parts of one line, as `[from, to)` offsets in its text. */
export type Ranges = Array<[number, number]>;

// The word table runs while rendering, so both one pair and one whole file are bounded.
const MAX_LINE = 2_000;
const MAX_PAIR = 40_000;
export const MAX_CELLS = 1_000_000;

const words = (s: string) => s.match(/[\p{L}\p{M}\p{N}_$]+|\s+|./gu) ?? [];

/** Join marked tokens into ranges, across spaces, without spaces at either end. */
function ranges(text: string, tokens: string[], kept: Uint8Array): Ranges {
  const out: Ranges = [];
  let at = 0;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i] as string;
    const from = at;
    at += token.length;
    if (kept[i] || !token.trim()) continue;
    const last = out.at(-1);
    if (last && !text.slice(last[1], from).trim()) last[1] = at;
    else out.push([from, at]);
  }
  return out;
}

/**
 * Word differences of a replaced line. Null when a line is too long, or the two share so little that
 * marking nearly everything would not help. `budget` is spent by the size of the comparison.
 */
export function wordDiff(a: string, b: string, budget = { cells: MAX_CELLS }): [Ranges, Ranges] | null {
  if (a === b || a.length > MAX_LINE || b.length > MAX_LINE) return null;
  const x = words(a);
  const y = words(b);
  const cells = x.length * y.length;
  if (cells > MAX_PAIR || cells > budget.cells) return null;
  budget.cells -= cells;
  // Longest common subsequence, filled from the end so it can be walked from the start.
  const width = y.length + 1;
  const table = new Uint16Array((x.length + 1) * width);
  for (let i = x.length - 1; i >= 0; i--)
    for (let j = y.length - 1; j >= 0; j--)
      table[i * width + j] =
        x[i] === y[j]
          ? (table[(i + 1) * width + j + 1] as number) + 1
          : Math.max(table[(i + 1) * width + j] as number, table[i * width + j + 1] as number);
  const keptX = new Uint8Array(x.length);
  const keptY = new Uint8Array(y.length);
  let common = 0;
  for (let i = 0, j = 0; i < x.length && j < y.length; ) {
    if (x[i] === y[j]) {
      common += (x[i] as string).trim().length;
      keptX[i++] = 1;
      keptY[j++] = 1;
    } else if ((table[(i + 1) * width + j] as number) >= (table[i * width + j + 1] as number)) i++;
    else j++;
  }
  if (common * 2 < Math.max(a.trim().length, b.trim().length) * 0.8) return null;
  return [ranges(a, x, keptX), ranges(b, y, keptY)];
}

/** Marks for every paired replacement; `pair` is the split view's own pairing, so both views agree. */
export function wordMarks(
  hunks: DiffHunk[],
  pair: (lines: DiffLine[]) => Array<[DiffLine | null, DiffLine | null]>,
): Map<DiffLine, Ranges> {
  const marks = new Map<DiffLine, Ranges>();
  const budget = { cells: MAX_CELLS };
  for (const h of hunks) {
    // "No newline at end of file" sits between the two halves of a replacement.
    for (const [a, b] of pair(h.lines.filter((l) => l.kind !== 'meta'))) {
      if (a?.kind !== 'del' || b?.kind !== 'add') continue;
      const found = wordDiff(a.text, b.text, budget);
      if (!found) continue;
      marks.set(a, found[0]);
      marks.set(b, found[1]);
    }
  }
  return marks;
}

/** A hunk's place in plain English, counted in the new file (in the old one when nothing is left). */
export function hunkRange(h: DiffHunk): { where: string; context: string } {
  const where = !h.newLines
    ? `Removed at line ${h.oldStart}`
    : h.newLines === 1
      ? `Line ${h.newStart}`
      : `Lines ${h.newStart}–${h.newStart + h.newLines - 1}`;
  const context = /^@@ [^@]+@@ ?(.*)$/.exec(h.header)?.[1] ?? '';
  return { where, context: context.replace(/\s*\{$/, '') };
}
