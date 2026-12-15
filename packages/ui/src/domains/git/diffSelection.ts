import type { AskSelection, LineRange } from '../sessions/askAi.ts';

/* Text marked in a DiffView, as the lines it covers (for "Ask AI"): the pure part and the DOM reader. */

/** One diff row a selection touches. */
export interface DiffRow {
  /** The number shown in the gutter: the old file's for a removed line or the left column, else the new file's. */
  no: number | null;
  kind: 'add' | 'del' | 'context';
  /** Split view only: the column the row sits in. */
  side?: 'old' | 'new';
  /** The marked part of the line's code. */
  text: string;
  /** The whole line, when only part of it was marked. */
  line?: string;
}

const span = (rows: DiffRow[], old: boolean): LineRange | undefined => {
  const nos = rows.map((r) => r.no).filter((n): n is number => n !== null);
  if (!nos.length) return undefined;
  return { from: Math.min(...nos), to: Math.max(...nos), ...(old ? { old: true } : {}) };
};

const MARK = { add: '+', del: '-', context: ' ' } as const;

type Side = NonNullable<DiffRow['side']>;

/**
 * Split view: the columns the selection itself starts and ends in. A row whose marked part is empty (the
 * selection ends at the very start of it) is not among the rows, so the rows alone can name the wrong column.
 */
export interface SelectionEnds {
  start?: Side | undefined;
  end?: Side | undefined;
}

/**
 * What a selection over diff rows means. Split view: one column, the one the selection starts and ends in
 * (the new file's when it crosses over). Unified view: the lines as shown, numbered in the new file unless
 * only removed lines were marked; removed lines marked together with others are also given as a diff.
 */
export function diffSelection(rows: DiffRow[], ends: SelectionEnds = {}): AskSelection | null {
  if (!rows.length) return null;
  const split = rows.some((r) => r.side);
  if (split) {
    const first = ends.start ?? rows[0]?.side;
    const last = ends.end ?? rows.at(-1)?.side;
    const side = first === last && first ? first : 'new';
    const mine = rows.filter((r) => r.side === side);
    if (!mine.length) return null;
    return { text: mine.map((r) => r.text).join('\n'), lines: span(mine, side === 'old') };
  }
  const kept = rows.filter((r) => r.kind !== 'del');
  const text = rows.map((r) => r.text).join('\n');
  if (!kept.length) return { text, lines: span(rows, true) };
  if (kept.length === rows.length) return { text, lines: span(rows, false) };
  // A diff reads in whole lines, also where the selection starts or ends inside one.
  const diff = rows.map((r) => `${MARK[r.kind]}${r.line ?? r.text}`).join('\n');
  return { text, lines: span(kept, false), diff };
}

/** The marked part of one row's code: all of it when the selection covers the row. */
function markedText(range: Range, code: HTMLElement): string | null {
  const part = document.createRange();
  part.selectNodeContents(code);
  const fromBefore = range.compareBoundaryPoints(Range.START_TO_START, part) <= 0;
  const toAfter = range.compareBoundaryPoints(Range.END_TO_END, part) >= 0;
  if (fromBefore && toAfter) return code.textContent ?? '';
  if (!fromBefore) part.setStart(range.startContainer, range.startOffset);
  if (!toAfter) part.setEnd(range.endContainer, range.endOffset);
  return part.toString() || null;
}

/** The split-view column of a row (`.ln` cells alternate old, new inside `.rows`). */
function sideOf(ln: Element | null | undefined): Side | undefined {
  const cells = ln?.parentElement?.classList.contains('rows') ? ln.parentElement.children : null;
  return ln && cells ? (Array.prototype.indexOf.call(cells, ln) % 2 === 0 ? 'old' : 'new') : undefined;
}

/** The split-view column one end of a selection is in; undefined outside a row (and in the unified view). */
function sideAt(node: Node, offset: number): Side | undefined {
  // An end between two rows (the container is `.rows` itself) belongs to the row that follows it.
  if (node instanceof Element && node.classList.contains('rows'))
    return sideOf(node.children[Math.min(offset, node.children.length - 1)]);
  return sideOf((node instanceof Element ? node : node.parentElement)?.closest('.ln'));
}

/**
 * Read a selection inside a DiffView (`.ln` rows: gutter number in `<i>`, code in `<span>`). Null when it
 * touches no code line (a hunk title), so the caller can fall back to the plain text.
 */
export function readDiffSelection(range: Range, root: HTMLElement): AskSelection | null {
  const rows: DiffRow[] = [];
  for (const ln of root.querySelectorAll<HTMLElement>('.ln')) {
    if (ln.classList.contains('nil') || !range.intersectsNode(ln)) continue;
    const code = ln.querySelector<HTMLElement>(':scope > span');
    if (!code || code.querySelector('.diff-meta')) continue;
    const marked = markedText(range, code);
    if (marked === null) continue;
    const line = code.textContent ?? '';
    // DiffView draws an empty line as one space, so the row has a height.
    const text = line === ' ' ? '' : marked;
    const no = Number(ln.querySelector(':scope > i')?.textContent) || null;
    const kind = ln.classList.contains('add') ? 'add' : ln.classList.contains('del') ? 'del' : 'context';
    const side = sideOf(ln);
    rows.push({ no, kind, text, ...(line !== marked ? { line } : {}), ...(side ? { side } : {}) });
  }
  return diffSelection(rows, {
    start: sideAt(range.startContainer, range.startOffset),
    end: sideAt(range.endContainer, range.endOffset),
  });
}
