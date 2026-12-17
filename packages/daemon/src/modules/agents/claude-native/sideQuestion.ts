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

/** Is a side panel open, whatever it asks? An answer can draw rules and a `❯` too: its rows are no input box. */
export function sidePanelOpen(rows: ScreenRow[]): boolean {
  const hints = findHints(rows);
  if (!hints) return false;
  const question = rows.findLastIndex((row, i) => i < hints.start && QUESTION.test(row.text));
  // The panel indents its answer; the real input box starts at the edge.
  const outside = question < 0 ? rows : rows.filter((row, i) => i <= question || !/^ {4}/.test(row.text));
  return !analyzeScreen(outside).input.found;
}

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

/** Rows one arrow key scrolls the panel (2.1.351); the last press may move fewer. */
const ROWS_PER_PRESS = 3;

/**
 * Puts a scrolled answer together from its pages. The panel shows no position, so how far it moved is read off
 * the overlap. Repeated rows can fit several distances: then a full press is assumed, which the next movement
 * proves (only the last press can be shorter). What stays unproven at the end makes the answer `complete: false`.
 */
export class PagedAnswer {
  readonly lines: string[];
  complete = false;
  #page: string[];
  /** Presses since the page last changed. */
  #presses = 0;
  /** The last move could have been shorter. */
  #doubt = false;
  /** A move could not be told at all. */
  #lost = false;

  constructor(first: string[]) {
    this.lines = [...first];
    this.#page = first;
  }

  /** The page after one more key press. False when the end was reached. */
  add(page: string[]): boolean {
    this.#presses += 1;
    const size = this.#page.length;
    const fits = (moved: number) => this.#page.slice(moved).every((line, i) => line === page[i]);
    const most = ROWS_PER_PRESS * this.#presses;
    if (page.length === size && fits(0)) {
      // Repeated rows look the same after a move: go on until a move must have shown something else.
      const couldHaveMoved = [1, 2, 3].some((moved) => moved < size && fits(moved));
      if (couldHaveMoved && most < size + ROWS_PER_PRESS) return true;
      this.complete = !couldHaveMoved && !this.#doubt && !this.#lost;
      return false;
    }
    // Every press before this one was a full one.
    const least = most - ROWS_PER_PRESS + 1;
    const possible: number[] = [];
    for (let moved = least; moved <= most && moved < size; moved += 1) if (fits(moved)) possible.push(moved);
    let moved = possible.includes(most) ? most : possible[0];
    this.#doubt = possible.length > 1;
    if (moved === undefined) {
      // Not the distance we know: take the shortest that fits, and say so at the end.
      moved = 1;
      while (moved < size && !fits(moved)) moved += 1;
      this.#lost = true;
    }
    this.lines.push(...page.slice(size - moved));
    this.#page = page;
    this.#presses = 0;
    return true;
  }
}
