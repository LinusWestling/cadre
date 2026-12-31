import type { ProviderUsage } from '@aieditor/shared';
import { createElement, createRef } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  atPlanLimit,
  contextPct,
  inspectorRows,
  planWindows,
  resetText,
  sessionReading,
  spendText,
  tightestWindow,
  warnLevel,
} from './inspector.ts';
import type { InstalledUsageRow } from './logic.ts';
import { UsageInspector } from './UsageInspector.tsx';

const date = '2026-12-26T08:30:00Z';
const quota = (usedPct: number | null, stale = false) => ({
  id: 'weekly',
  label: '7-day',
  usedPct,
  resetsAt: date,
  stale,
});
function snapshot(windows: ProviderUsage['windows'] = []): ProviderUsage {
  return {
    provider: 'codex',
    backend: 'codex-acp',
    source: 'cli-command',
    login: { status: 'signed-in', method: 'subscription' },
    available: true,
    updatedAt: date,
    windows,
  };
}

function row(provider: InstalledUsageRow['provider'], usage: ProviderUsage): InstalledUsageRow {
  return { provider, usage, backends: [], urgency: 'normal', highestPct: -1, resetsAt: undefined };
}

describe('desktop usage inspector', () => {
  it('uses only the selected chat’s context and cache', () => {
    const usage = {
      ...snapshot(),
      context: { usedTokens: 243_000, limitTokens: 258_000 },
      bySession: {
        other: { context: { usedTokens: 243_000, limitTokens: 258_000 }, updatedAt: date },
        current: { context: { usedTokens: 178_000, limitTokens: 258_000 }, updatedAt: date },
      },
    };
    expect(sessionReading(usage, 'new')).toBeUndefined();
    expect(sessionReading(usage, 'current')).toEqual(usage.bySession.current);
    expect(contextPct(sessionReading(usage, 'current')?.context)).toBeCloseTo(69, 0);
    expect(contextPct({ usedTokens: 12_000 })).toBeNull();
    expect(contextPct({ usedTokens: 260_000, limitTokens: 258_000 })).toBe(100);
  });

  it('lists the current agent first, then those at a limit, and leaves out agents without a sign-in', () => {
    const previousLimit = snapshot([quota(100, true)]);
    const hit = { ...snapshot([quota(12, true)]), limitHit: { windowId: 'weekly' } };
    expect([previousLimit, hit, snapshot([quota(100)])].map(atPlanLimit)).toEqual([false, true, true]);
    const signedOut = { ...row('grok', snapshot()), urgency: 'sign-in' as const };
    const rows = [row('minimax', previousLimit), row('kimi', hit), signedOut, row('codex', snapshot())];
    expect(inspectorRows(rows, 'codex').map((r) => r.provider)).toEqual(['codex', 'kimi', 'minimax']);
    expect(inspectorRows(rows, 'grok')[0]).toBe(signedOut);
  });

  it('picks the window that is used up, else the fullest, for the strip', () => {
    const session = { id: 'session', label: '5-hour', usedPct: 74 };
    expect(tightestWindow(snapshot([session, quota(15)]))?.id).toBe('session');
    expect(tightestWindow(snapshot([session, quota(95)]))?.id).toBe('weekly');
    const hit = { ...snapshot([session, quota(null)]), limitHit: { windowId: 'weekly' } };
    expect(tightestWindow(hit)).toMatchObject({ id: 'weekly', usedPct: 100 });
    expect(tightestWindow(snapshot([quota(null)]))).toBeUndefined();
    expect(tightestWindow(undefined)).toBeUndefined();
  });

  it('puts a reported limit into its window, or beside the others when it has none', () => {
    const resetsAt = '2026-12-30T10:00:00.000Z';
    const hit = { ...snapshot([quota(null, true)]), limitHit: { windowId: 'weekly', resetsAt } };
    expect(planWindows(hit)).toEqual([{ id: 'weekly', label: quota(0).label, usedPct: 100, resetsAt }]);
    const other = { ...snapshot([quota(15)]), limitHit: { windowId: 'session', resetsAt } };
    expect(planWindows(other)).toHaveLength(2);
    expect(tightestWindow(other)).toEqual({ id: 'limit', label: 'Limit', usedPct: 100, resetsAt });
    expect(planWindows(undefined)).toEqual([]);
  });

  it('keeps reset times short: the clock while it is near, the date after that', () => {
    const now = new Date(2026, 11, 28, 12);
    const at = (day: number, hour: number) => new Date(2026, 11, day, hour).toISOString();
    expect(resetText(at(28, 18), now)).toBe('18:00');
    expect(resetText(at(30, 8), now)).toBe('Wed 08:00');
    expect(resetText(at(44, 7), now)).toBe('Jan 13');
    expect(resetText(undefined, now)).toBe('');
  });

  it('says what was spent where there is no plan', () => {
    const usage = { ...snapshot(), spend: { currency: 'USD', today: 1.24, month: 18.4, budget: 50 } };
    expect(spendText(usage, 0.5)).toBe('$0.50 this session · $1.24 today · $18.40 of $50.00 this month');
    expect(spendText(snapshot())).toBe('');
  });

  it('takes a whole number from 50 to 100 as the warning level', () => {
    expect(['80', '7', '400', ''].map(warnLevel)).toEqual([80, 50, 100, undefined]);
  });

  const render = (enabled: boolean) =>
    renderToStaticMarkup(
      createElement(UsageInspector, {
        id: 'usage',
        open: true,
        wide: true,
        overlayHost: createRef<HTMLDivElement>(),
        onClose: () => {},
        provider: 'codex',
        rows: [
          row('kimi', { ...snapshot([quota(100)]), limitHit: { windowId: 'weekly' } }),
          row('codex', snapshot([quota(92)])),
        ],
        session: { updatedAt: date, context: { usedTokens: 178_000, limitTokens: 258_000 } },
        plan: undefined,
        cache: { state: 'cold', remainingMs: 0, ttlSec: 300, estimated: false },
        warn: { enabled, pct: 90, level: enabled ? 90 : null, ready: true, set: vi.fn(), retry: undefined },
        refreshing: false,
        onRefresh: () => {},
      }),
    );

  it('shows context and every agent as lines, with the warning control below', () => {
    const html = render(true);
    expect(html).toContain('178k of 258k');
    expect(html).toContain('Cache cold');
    expect(html.indexOf('usage-agent-codex')).toBeLessThan(html.indexOf('usage-agent-kimi'));
    expect(html.match(/data-tone="(warn|bad)"/g)).toEqual(['data-tone="warn"', 'data-tone="bad"']);
    expect(html).toContain('aria-label="Warn at percent used"');
    for (const gone of ['Signed in', 'Limit details', 'Collapse', 'handoff', 'Compact'])
      expect(html).not.toContain(gone);
  });

  it('keeps only the red of a used-up plan when the warning is off', () => {
    const html = render(false);
    expect(html).not.toContain('data-tone="warn"');
    expect(html).toContain('data-tone="bad"');
    expect(html).not.toContain('usage-level');
  });
});
