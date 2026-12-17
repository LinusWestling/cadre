import { analyzeScreen, type ScreenRow } from './gate.ts';

/**
 * Claude's `/btw` side panel, read off the screen (2.1.351; older builds wrote `Esc to close`):
 *
 *     /btw an earlier question
 *     /btw the question, cut with … when it is wider than the terminal
 *
 *       the answer (scrolls when it does not fit)
 *
 *     ↑/↓ to scroll · tab to browse · c to copy · f to fork · x to clear history · esc to close
 *
 * It takes the place of the input box: while it is open nothing else can be sent.
 */
export interface SidePanel {
  /** The visible rows of the answer; null while Claude is still answering. */
  answer: string[] | null;
  scrolls: boolean;
}

const CLOSE_HINT = /(^|· )esc to close$/i;
const QUESTION = /^ {1,3}\/btw[ \t]/;
const squash = (value: string) => value.replace(/\s+/g, ' ').trim();

/** The panel's key hints: the lowest block of text that ends in `esc to close` (wrapped when narrow). */
function findHints(rows: ScreenRow[]): { start: number; text: string } | null {
  let end = rows.length - 1;
  while (end >= 0 && !rows[end]?.text.trim()) end -= 1;
  let start = end;
  while (start > 0 && rows[start - 1]?.text.trim()) start -= 1;
  const text = squash(
    rows
      .slice(Math.max(start, 0), end + 1)
      .map((r) => r.text)
      .join(' '),
  );
  return end >= 0 && CLOSE_HINT.test(text) ? { start, text } : null;
}

/** Is a side panel open, whatever it asks? */
export const sidePanelOpen = (rows: ScreenRow[]): boolean =>
  findHints(rows) !== null && !analyzeScreen(rows).input.found;

/** The side panel showing `command`, or null. */
export function readSideQuestion(rows: ScreenRow[], command: string): SidePanel | null {
  const hints = findHints(rows);
  if (!hints) return null;
  const start = rows.findLastIndex((row, i) => i < hints.start && QUESTION.test(row.text));
  if (start < 0) return null;
  const text = rows.slice(start, hints.start).map((row) => row.text);
  const blank = text.findIndex((line) => !line.trim());
  if (blank < 0) return null;
  const shown = squash(text.slice(0, blank).join(' '));
  const asked = squash(command);
  if (shown !== asked && !(shown.endsWith('…') && asked.startsWith(shown.slice(0, -1).trimEnd())))
    return null;
  if (!/(^|· )c to copy/i.test(hints.text)) return { answer: null, scrolls: false };
  const answer = text.slice(blank + 1).map((line) => line.replace(/^ {1,4}/, ''));
  // The blank row above the hints is the panel's own.
  if (answer.at(-1) === '') answer.pop();
  return { answer, scrolls: /to scroll/i.test(hints.text) };
}

/** Add the page now on screen to what was read before it: `page` is the last page moved up some rows. */
export function joinPages(read: string[], page: string[]): string[] {
  for (let moved = 0; moved < page.length; moved += 1) {
    const overlap = page.length - moved;
    const tail = read.slice(-overlap);
    if (tail.length === overlap && tail.every((line, i) => line === page[i]))
      return [...read, ...page.slice(overlap)];
  }
  return [...read, ...page];
}
