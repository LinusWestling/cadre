import type { ProviderUsage } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import {
  fmtCountdown,
  fmtMinutes,
  fmtReset,
  fmtTokens,
  highestPct,
  minutesLeftAtPace,
  primaryWindow,
  SESSION_STATE_LABEL,
  stripTone,
  stripWindows,
} from './format.ts';

const usage = (over: Partial<ProviderUsage>): ProviderUsage => ({
  provider: 'codex',
  backend: 'codex-acp',
  source: 'acp-quota',
  available: true,
  login: { status: 'signed-in', method: 'subscription' },
  windows: [],
  updatedAt: '2026-12-09T10:00:00Z',
  ...over,
});

describe('usage format helpers', () => {
  it('labels login-needed as attention', () => {
    expect(SESSION_STATE_LABEL['login-needed']).toBe('Login needed');
  });

  it('formats tokens, countdown and minutes', () => {
    expect(fmtTokens(127_000)).toBe('127k');
    expect(fmtTokens(1_250_000)).toBe('1.3M');
    expect(fmtTokens(900)).toBe('900');
    expect(fmtCountdown(6_130_000)).toBe('1:42:10');
    expect(fmtCountdown(-5)).toBe('0:00');
    expect(fmtMinutes(18)).toBe('18 min');
    expect(fmtMinutes(180)).toBe('3 h');
  });

  it('formats a reset today as a clock time', () => {
    const now = new Date(2026, 11, 9, 10, 0);
    expect(fmtReset(new Date(2026, 11, 9, 21, 0).toISOString(), now)).toBe('21:00');
    expect(fmtReset(undefined, now)).toBe('');
  });

  it('never leads with a null window and picks session first', () => {
    const u = usage({
      windows: [
        { id: 'weekly', label: 'weekly', usedPct: 31 },
        { id: 'session', label: 'session', usedPct: null },
        { id: 'extra', label: 'x', usedPct: 5 },
      ],
    });
    expect(primaryWindow(u)?.id).toBe('weekly');
    expect(primaryWindow(usage({ windows: [] }))).toBeUndefined();
  });

  it('shows a weekly-only plan once and keeps two distinct windows in order', () => {
    const weekly = { id: 'weekly', label: '7-day', usedPct: 20 };
    const session = { id: 'session', label: '5-hour', usedPct: 50 };
    expect(stripWindows(usage({ windows: [weekly] }))).toEqual([weekly]);
    expect(stripWindows(usage({ windows: [weekly, session] }))).toEqual([session, weekly]);
  });

  it('picks the tone from the warn threshold and limit state', () => {
    const w = (p: number) => usage({ windows: [{ id: 'session', label: 's', usedPct: p }] });
    expect(stripTone(w(89), 90)).toBe('normal');
    expect(stripTone(w(90), 90)).toBe('warn');
    expect(stripTone(usage({ limitHit: { windowId: 'session' } }), 90)).toBe('limit');
    expect(stripTone(undefined, 90)).toBe('normal');
  });

  it('computes the highest percentage across providers', () => {
    expect(highestPct([usage({ windows: [{ id: 'a', label: 'a', usedPct: 41 }] }), usage({})])).toBe(41);
    expect(highestPct([])).toBe(0);
  });

  it('estimates time left only from real rising samples', () => {
    const t0 = Date.parse('2026-12-09T10:00:00Z');
    expect(minutesLeftAtPace([{ at: t0, pct: 80 }], undefined)).toBeUndefined();
    expect(
      minutesLeftAtPace(
        [
          { at: t0, pct: 80 },
          { at: t0 + 10 * 60_000, pct: 80 },
        ],
        undefined,
      ),
    ).toBeUndefined();
    // 10 points in 10 minutes from 80 → 92 min... here 80→90 in 10 min leaves 10 → 10 min
    const left = minutesLeftAtPace(
      [
        { at: t0, pct: 80 },
        { at: t0 + 10 * 60_000, pct: 90 },
      ],
      undefined,
    );
    expect(left).toBeCloseTo(10, 5);
    // The window resets in 5 min, before the pace would run out: nothing to warn about.
    expect(
      minutesLeftAtPace(
        [
          { at: t0, pct: 80 },
          { at: t0 + 10 * 60_000, pct: 90 },
        ],
        new Date(t0 + 15 * 60_000).toISOString(),
      ),
    ).toBeUndefined();
  });
});
