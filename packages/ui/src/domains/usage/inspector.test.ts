import type { ProviderUsage } from '@aieditor/shared';
import { createElement, createRef } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { atPlanLimit, contextReading, inspectorRows, sessionReading, usageWarning } from './inspector.ts';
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
      cache: 'cold' as const,
      bySession: {
        other: {
          context: { usedTokens: 243_000, limitTokens: 258_000 },
          cache: 'cold' as const,
          updatedAt: date,
        },
        current: { context: { usedTokens: 178_000, limitTokens: 258_000 }, updatedAt: date },
      },
    };
    expect(sessionReading(usage, 'new')).toBeUndefined();
    expect(sessionReading(usage, 'current')).toEqual(usage.bySession.current);
    expect(sessionReading(usage, 'other')).toEqual(usage.bySession.other);
    expect(contextReading(sessionReading(usage, 'current')?.context)).toEqual({
      pct: expect.closeTo(69, 0),
      remaining: 80_000,
    });
    expect(contextReading({ usedTokens: 12_000 })).toEqual({ pct: null, remaining: null });
    expect(contextReading({ usedTokens: 260_000, limitTokens: 258_000 })).toEqual({ pct: 100, remaining: 0 });
  });

  it('orders the current agent first and highlights only fresh or explicit limit hits', () => {
    const previousLimit = snapshot([quota(100, true)]);
    const hit = { ...snapshot([quota(12, true)]), limitHit: { windowId: 'weekly' } };
    expect(atPlanLimit(previousLimit)).toBe(false);
    expect(atPlanLimit(hit)).toBe(true);
    expect(atPlanLimit(snapshot([quota(100)]))).toBe(true);
    const rows = [row('minimax', previousLimit), row('kimi', hit), row('codex', snapshot())];
    expect(inspectorRows(rows, 'codex').map((r) => r.provider)).toEqual(['codex', 'kimi', 'minimax']);
    expect(rows[0]?.provider).toBe('minimax');
  });

  it('gives real limits priority and exposes stale, context and cache warnings without mixing them', () => {
    const near = contextReading({ usedTokens: 243_000, limitTokens: 258_000 });
    const roomy = contextReading({ usedTokens: 178_000, limitTokens: 258_000 });
    const reread = { tokens: 178_000 };
    const stale = snapshot([quota(100, true)]);
    expect(usageWarning(snapshot([quota(100)]), near, reread, true)).toBe('limit');
    expect(usageWarning(stale, near, reread, false)).toBe('context');
    expect(usageWarning(stale, roomy, reread, false)).toBe('cache');
    expect(usageWarning(stale, roomy, null, false)).toBe('stale');
    expect(usageWarning(stale, near, reread, true)).toBeUndefined();
    expect(usageWarning(snapshot([quota(15)]), roomy, null, false)).toBeUndefined();
  });

  it('renders context, period details and provider disclosure controls in the docked panel', () => {
    const html = renderToStaticMarkup(
      createElement(UsageInspector, {
        id: 'usage',
        open: true,
        wide: true,
        overlayHost: createRef<HTMLDivElement>(),
        onClose: () => {},
        provider: 'codex',
        rows: [
          row('kimi', { ...snapshot([quota(100)]), limitHit: { windowId: 'weekly' } }),
          row('codex', snapshot([quota(null)])),
        ],
        session: { updatedAt: date, context: { usedTokens: 178_000, limitTokens: 258_000 } },
        plan: undefined,
        cache: null,
        warnPct: 90,
        refreshing: false,
        onRefresh: () => {},
        onHandoff: () => {},
        onCompact: undefined,
      }),
    );
    expect(html).toContain('<aside');
    expect(html).toContain('178k of 258k tokens used');
    expect(html).toContain('80k tokens remaining');
    expect(html.indexOf('usage-card-codex')).toBeLessThan(html.indexOf('usage-card-kimi'));
    expect(html).toContain('Current');
    expect(html).toContain('Limit hit');
    expect(html).toContain('Limit details');
    expect(html).toContain('Not reported');
    expect(html).toContain('Collapse all');
    expect(html).toContain('Warn at 90% used');
    expect(html).toContain('Plan a handoff');
  });
});
