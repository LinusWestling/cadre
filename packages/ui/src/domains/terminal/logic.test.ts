import { METHODS } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { FALLBACK_GRID, openShell, ptyGrid } from './logic.ts';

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

describe('openShell (what the drawer does to start a shell)', () => {
  /** Stands in for the API client: records every call the open sequence makes. */
  const client = () => {
    const calls: Array<{ method: string; params: unknown }> = [];
    const call = async (method: string, params: unknown) => {
      calls.push({ method, params });
      return { id: 't1' };
    };
    return { calls, call };
  };

  it('opens the PTY at the measured size, in the given folder', async () => {
    const { calls, call } = client();
    const measured = { cols: 187, rows: 14 };
    expect(await openShell(call, 'r1', '/repo/wt', measured)).toEqual({ id: 't1' });
    expect(calls).toEqual([
      { method: 'terminal.open', params: { repoId: 'r1', cwd: '/repo/wt', ...ptyGrid(measured) } },
    ]);
    expect(METHODS['terminal.open'].params.safeParse(calls[0]?.params).success).toBe(true);
  });

  it('opens at the fallback size when the view could not be measured, never at a size the daemon refuses', async () => {
    for (const measured of [null, undefined, {}, { cols: 2, rows: 1 }, { cols: Number.NaN, rows: 12 }]) {
      const { calls, call } = client();
      await openShell(call, 'r1', undefined, measured);
      expect(calls).toEqual([
        { method: 'terminal.open', params: { repoId: 'r1', cwd: undefined, ...FALLBACK_GRID } },
      ]);
    }
  });

  it('types nothing into the new shell', async () => {
    // A Ctrl-L sent after opening to tidy the first prompt came back as "^L" from a shell still starting.
    const { calls, call } = client();
    await openShell(call, 'r1', undefined, { cols: 120, rows: 30 });
    expect(calls.map((c) => c.method)).toEqual(['terminal.open']);
  });
});
