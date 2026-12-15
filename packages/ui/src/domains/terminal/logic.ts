/** A terminal's size in character cells. */
export interface Grid {
  cols: number;
  rows: number;
}

/** Opened at this size only when the view could not be measured (not laid out yet). The view resizes it after. */
export const FALLBACK_GRID: Grid = { cols: 120, rows: 12 };

/** The limits of `terminal.open` / `terminal.resize` (packages/shared/src/methods/terminal.ts). */
const COLS = [10, 1000] as const;
const ROWS = [2, 500] as const;

/**
 * The size to open a PTY at, from a measured view. A shell draws its first prompt for the size it starts
 * with, so that must be the size it will be shown at: started at a guess and resized after, the first
 * line comes out blank or wrapped. Anything the daemon would refuse (a view too small to measure, NaN
 * from a hidden one) gives the fallback instead.
 */
export function ptyGrid(measured: Partial<Grid> | null | undefined): Grid {
  const cols = measured?.cols;
  const rows = measured?.rows;
  if (!Number.isInteger(cols) || !Number.isInteger(rows)) return FALLBACK_GRID;
  const c = cols as number;
  const r = rows as number;
  if (c < COLS[0] || c > COLS[1] || r < ROWS[0] || r > ROWS[1]) return FALLBACK_GRID;
  return { cols: c, rows: r };
}

/** `terminal.open` and nothing else: the one call a shell is started with. */
export type OpenTerminal<T> = (
  method: 'terminal.open',
  params: { repoId: string; cwd: string | undefined; cols: number; rows: number },
) => Promise<T>;

/**
 * Start a shell at the size its view was measured at (`ptyGrid`), so its first prompt is drawn once and right.
 * That is the whole sequence: nothing is typed into the new shell to tidy up (a shell that is still starting
 * echoes that back, "^L"), which is why `call` can only open.
 */
export function openShell<T>(
  call: OpenTerminal<T>,
  repoId: string,
  cwd: string | undefined,
  measured: Partial<Grid> | null | undefined,
): Promise<T> {
  return call('terminal.open', { repoId, cwd, ...ptyGrid(measured) });
}
