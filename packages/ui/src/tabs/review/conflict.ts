/** One `<<<<<<<` … `>>>>>>>` block in a file with conflict markers (plain or diff3 style). */
export interface ConflictBlock {
  /** Line index (0-based) of the `<<<<<<<` line and of the `>>>>>>>` line, inclusive. */
  start: number;
  end: number;
  ours: string[];
  base: string[] | null;
  theirs: string[];
  oursLabel: string;
  theirsLabel: string;
}

const OPEN = /^<{7}(?: (.*))?$/;
const BASE = /^\|{7}(?: .*)?$/;
const MID = /^={7}$/;
const CLOSE = /^>{7}(?: (.*))?$/;

export function parseConflicts(text: string): ConflictBlock[] {
  const lines = text.split('\n');
  const blocks: ConflictBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const open = OPEN.exec(lines[i] ?? '');
    if (!open) {
      i++;
      continue;
    }
    const ours: string[] = [];
    const base: string[] = [];
    let theirs: string[] = [];
    let hasBase = false;
    let part: 'ours' | 'base' | 'theirs' = 'ours';
    let j = i + 1;
    let closed: RegExpExecArray | null = null;
    for (; j < lines.length; j++) {
      const l = lines[j] as string;
      if (part !== 'theirs' && BASE.test(l)) {
        part = 'base';
        hasBase = true;
      } else if (part !== 'theirs' && MID.test(l)) {
        part = 'theirs';
      } else if (part === 'theirs' && CLOSE.test(l)) {
        closed = CLOSE.exec(l);
        break;
      } else if (part === 'ours') ours.push(l);
      else if (part === 'base') base.push(l);
      else theirs.push(l);
    }
    if (!closed) break; // unterminated: leave the rest alone
    blocks.push({
      start: i,
      end: j,
      ours,
      base: hasBase ? base : null,
      theirs,
      oursLabel: open[1] ?? '',
      theirsLabel: closed[1] ?? '',
    });
    theirs = [];
    i = j + 1;
  }
  return blocks;
}

export type Take = 'ours' | 'theirs' | 'both';

/** Replace conflict block `index` by one side (or both, ours first). Other blocks are untouched. */
export function takeBlock(text: string, index: number, take: Take): string {
  const blocks = parseConflicts(text);
  const b = blocks[index];
  if (!b) return text;
  const lines = text.split('\n');
  const repl = take === 'ours' ? b.ours : take === 'theirs' ? b.theirs : [...b.ours, ...b.theirs];
  lines.splice(b.start, b.end - b.start + 1, ...repl);
  return lines.join('\n');
}

/**
 * Resolve block `index` and say where the resolver goes next: the block now at that position (the next one),
 * or the last one left. `line` is the 1-based line to scroll to; null when no conflict is left.
 */
export function resolveBlock(
  text: string,
  index: number,
  take: Take,
): { text: string; index: number; line: number | null } {
  const next = takeBlock(text, index, take);
  const rest = parseConflicts(next);
  const at = Math.min(index, Math.max(0, rest.length - 1));
  const block = rest[at];
  return { text: next, index: at, line: block ? block.start + 1 : null };
}

/** Resolve every remaining block the same way. */
export function takeAll(text: string, take: Take): string {
  let out = text;
  while (parseConflicts(out).length > 0) out = takeBlock(out, 0, take);
  return out;
}

export type LineRole = 'open' | 'ours' | 'base-mark' | 'base' | 'mid' | 'theirs' | 'close';

/**
 * What each line of a conflict block is, by 0-based line index, with the index of its block: the resolver
 * colours the two sides and puts the Keep buttons above each block. Lines outside a block are absent.
 */
export function lineRoles(text: string): Map<number, { role: LineRole; block: number }> {
  const lines = text.split('\n');
  const roles = new Map<number, { role: LineRole; block: number }>();
  parseConflicts(text).forEach((b, block) => {
    let role: LineRole = 'ours';
    for (let k = b.start; k <= b.end; k++) {
      const l = lines[k] ?? '';
      if (k === b.start) roles.set(k, { role: 'open', block });
      else if (k === b.end) roles.set(k, { role: 'close', block });
      else if (role !== 'theirs' && BASE.test(l)) {
        role = 'base';
        roles.set(k, { role: 'base-mark', block });
      } else if (role !== 'theirs' && MID.test(l)) {
        role = 'theirs';
        roles.set(k, { role: 'mid', block });
      } else roles.set(k, { role, block });
    }
  });
  return roles;
}
