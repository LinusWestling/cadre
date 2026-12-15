import { METHODS } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { FALLBACK_GRID, ptyGrid } from './logic.ts';

describe('ptyGrid (the size a shell is opened at)', () => {
  it('uses the measured view, so the shell draws its first prompt at the size it is shown at', () => {
    expect(ptyGrid({ cols: 187, rows: 14 })).toEqual({ cols: 187, rows: 14 });
    expect(ptyGrid({ cols: 10, rows: 2 })).toEqual({ cols: 10, rows: 2 });
  });

  it('falls back when the view could not be measured', () => {
    for (const bad of [
      undefined,
      null,
      {},
      { cols: Number.NaN, rows: 12 },
      { cols: 80.5, rows: 12 },
      { cols: 2, rows: 1 }, // a view with no room yet
      { cols: 5000, rows: 12 },
      { cols: 80, rows: 501 },
    ]) {
      expect(ptyGrid(bad)).toEqual(FALLBACK_GRID);
    }
  });

  it('never asks the daemon for a size terminal.open refuses', () => {
    const params = METHODS['terminal.open'].params;
    const ok = (g: { cols: number; rows: number }) => params.safeParse({ repoId: 'r1', ...g }).success;
    expect(ok(FALLBACK_GRID)).toBe(true);
    for (const g of [
      { cols: 9, rows: 12 },
      { cols: 1001, rows: 12 },
      { cols: 80, rows: 1 },
      { cols: 80, rows: 501 },
    ]) {
      expect(ok(g)).toBe(false);
      expect(ptyGrid(g)).toEqual(FALLBACK_GRID);
    }
  });
});
