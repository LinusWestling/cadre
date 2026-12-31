import type { ProviderId, ProviderUsage, SessionUsage, UsageWindow } from '@aieditor/shared';
import { fmtMoney, fmtReset } from './format.ts';
import { highestWindow, type InstalledUsageRow } from './logic.ts';
import { fmtResetLong } from './statusbar.ts';

/** The provider summary may carry the context and cache of a different chat. */
export function sessionReading(usage: ProviderUsage | undefined, sessionId: string | undefined) {
  return sessionId ? usage?.bySession?.[sessionId] : undefined;
}

export function contextPct(context: SessionUsage['context']): number | null {
  return context?.limitTokens ? Math.min(100, (100 * context.usedTokens) / context.limitTokens) : null;
}

export function atPlanLimit(usage: ProviderUsage | undefined) {
  return (
    !!usage?.limitHit || !!usage?.windows.some((w) => !w.stale && w.usedPct !== null && w.usedPct >= 100)
  );
}

/** The current agent first, then those at their limit. An agent nobody is signed in to has nothing to show. */
export function inspectorRows(rows: readonly InstalledUsageRow[], provider: ProviderId) {
  const rank = (row: InstalledUsageRow) => (row.provider === provider ? 0 : atPlanLimit(row.usage) ? 1 : 2);
  return rows
    .filter((row) => row.provider === provider || row.urgency !== 'sign-in')
    .sort((a, b) => rank(a) - rank(b));
}

/**
 * The plan windows with a reported limit put into them: that window is used up until the time the CLI named,
 * whatever its last reading was. A limit without a window of its own becomes one.
 */
export function planWindows(usage: ProviderUsage | undefined): UsageWindow[] {
  const windows = usage?.windows ?? [];
  const hit = usage?.limitHit;
  if (!hit) return windows;
  const reset = hit.resetsAt ? { resetsAt: hit.resetsAt } : {};
  if (!windows.some((w) => w.id === hit.windowId))
    return [...windows, { id: 'limit', label: 'Limit', usedPct: 100, ...reset }];
  return windows.map((w) => {
    if (w.id !== hit.windowId) return w;
    const { stale: _, ...rest } = w;
    return { ...rest, usedPct: 100, ...reset };
  });
}

/** The one plan window worth a glance: the one the CLI said is used up, else the fullest. */
export function tightestWindow(usage: ProviderUsage | undefined): UsageWindow | undefined {
  const windows = planWindows(usage);
  const hit = usage?.limitHit && windows.find((w) => w.id === usage.limitHit?.windowId || w.id === 'limit');
  return hit ?? highestWindow({ windows });
}

/** "18:10", "Mon 08:00", and only the date once it is further off. */
export function resetText(iso: string | undefined, now: Date): string {
  const far = iso && Date.parse(iso) - now.getTime() >= 6 * 86_400_000;
  return far ? fmtReset(iso, now) : fmtResetLong(iso, now);
}

export function windowName(label: string): string {
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** "$1.24 today · $18.40 of $50.00 this month" */
export function spendText(usage: ProviderUsage | undefined, session?: number): string {
  const spend = usage?.spend;
  if (!spend) return '';
  const money = (n: number) => fmtMoney(n, spend.currency);
  return [
    session !== undefined && `${money(session)} this session`,
    spend.today !== undefined && `${money(spend.today)} today`,
    spend.month !== undefined &&
      `${money(spend.month)}${spend.budget ? ` of ${money(spend.budget)}` : ''} this month`,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** What was typed for the warning level: a whole number from 50 to 100, or nothing when it is not a number. */
export function warnLevel(text: string): number | undefined {
  const n = Number.parseInt(text, 10);
  return Number.isNaN(n) ? undefined : Math.min(100, Math.max(50, n));
}
