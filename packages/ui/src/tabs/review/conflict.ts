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

// A marker line of a CRLF file ends with `\r` when the text is split on `\n`: it is still a marker.
const OPEN = /^<{7}(?: (.*?))?\r?$/;
const BASE = /^\|{7}(?: .*)?\r?$/;
const MID = /^={7}\r?$/;
const CLOSE = /^>{7}(?: (.*?))?\r?$/;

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

/* ------------------------------------------------------------- the result */

export type Eol = '\n' | '\r\n';

/** The line ending of a file: CRLF when its first line break is one. */
export const eolOf = (text: string): Eol => (/\r?\n/.exec(text)?.[0] === '\r\n' ? '\r\n' : '\n');

/** The text as the editor holds it: every line ends with `\n` alone. */
export const toLf = (text: string): string => text.replace(/\r\n?/g, '\n');

/** The edited text (LF) with the line endings the file had on disk, ready to be written back. */
export const withEol = (text: string, eol: Eol): string =>
  eol === '\n' ? toLf(text) : toLf(text).replace(/\n/g, '\r\n');

/** What the result was loaded from: a file and its text on disk at that moment. */
export interface Loaded {
  path: string;
  merged: string;
}

/**
 * Should the result be replaced by the file's text on disk? Yes for another file. For the same file only when
 * the text on disk changed (an agent or a terminal resolved it) and the result holds no choices of its own.
 * Showing the same file again (a list reload, or a return to the tab) never throws the choices away.
 */
export function shouldLoad(loaded: Loaded | null, file: Loaded, result: string): boolean {
  if (!loaded || loaded.path !== file.path) return true;
  return file.merged !== loaded.merged && result === toLf(loaded.merged);
}

/** Text conflicts are edited; every other kind, and any binary file, is settled by picking a file whole. */
export const isTextConflict = (f: { kind: string; binary?: boolean | undefined }): boolean =>
  !f.binary && (f.kind === 'both-modified' || f.kind === 'both-added');
