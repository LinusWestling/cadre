import type { ProviderId, ProviderUsage, SessionUsage } from '@aieditor/shared';
import type { InstalledUsageRow } from './logic.ts';
import type { rereadWarning } from './statusbar.ts';

export const CONTEXT_WARN_PCT = 90;

/** The provider summary may carry the context and cache of a different chat. */
export function sessionReading(usage: ProviderUsage | undefined, sessionId: string | undefined) {
  return sessionId ? usage?.bySession?.[sessionId] : undefined;
}

export function contextReading(context: SessionUsage['context']) {
  if (!context?.limitTokens) return { pct: null, remaining: null };
  return {
    pct: Math.min(100, (100 * context.usedTokens) / context.limitTokens),
    remaining: Math.max(0, context.limitTokens - context.usedTokens),
  };
}

export function atPlanLimit(usage: ProviderUsage | undefined) {
  return (
    !!usage?.limitHit || !!usage?.windows.some((w) => !w.stale && w.usedPct !== null && w.usedPct >= 100)
  );
}

export function inspectorRows(rows: readonly InstalledUsageRow[], provider: ProviderId) {
  const rank = (row: InstalledUsageRow) => (row.provider === provider ? 0 : atPlanLimit(row.usage) ? 1 : 2);
  return [...rows].sort((a, b) => rank(a) - rank(b));
}

export function usageWarning(
  usage: ProviderUsage | undefined,
  context: ReturnType<typeof contextReading>,
  reread: ReturnType<typeof rereadWarning>,
  working: boolean,
) {
  if (atPlanLimit(usage)) return 'limit';
  if (working) return undefined;
  if (context.pct !== null && context.pct >= CONTEXT_WARN_PCT) return 'context';
  if (reread) return 'cache';
  if (usage?.windows.some((w) => w.stale)) return 'stale';
  return undefined;
}
