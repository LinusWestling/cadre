import type { ProviderId, ProviderUsage, SessionSummary, UsageWindow } from '@aieditor/shared';
import { isRunningChild } from './policy.ts';
import { DONE_STATES } from './reports.ts';

const PLAN_WINDOWS = ['session', 'weekly', 'monthly'];

/** A null entry is armed by a below-threshold sample or an elapsed reset. */
export function usageCrossings(
  previous: ReadonlyMap<string, number | null>,
  windows: ProviderUsage['windows'],
  now: number,
  warnPct: number,
): { state: Map<string, number | null>; crossed: Array<UsageWindow & { usedPct: number }> } {
  const state = new Map(previous);
  const crossed: Array<UsageWindow & { usedPct: number }> = [];
  for (const [id, reset] of state) {
    if (reset !== null && reset <= now) state.set(id, null);
  }
  for (const window of windows) {
    const { id, usedPct, resetsAt } = window;
    if (window.stale || !PLAN_WINDOWS.includes(id) || usedPct === null || !Number.isFinite(usedPct)) continue;
    const reset = resetsAt ? Date.parse(resetsAt) : Number.NaN;
    if (reset <= now) continue;
    if (usedPct < warnPct) {
      state.set(id, null);
      continue;
    }
    const lastReset = state.get(id);
    if (lastReset === null) crossed.push({ ...window, usedPct });
    state.set(id, Number.isFinite(reset) ? reset : (lastReset ?? Infinity));
  }
  return { state, crossed };
}

/** A parent qualifies through a live hub child or through its own provider while delegating. */
export function usageRecipients(
  provider: ProviderId,
  sessions: SessionSummary[],
  finished: ReadonlySet<string>,
): Map<string, SessionSummary[]> {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const childrenByParent = new Map<string, SessionSummary[]>();
  for (const child of sessions) {
    if (!child.parentId || !isRunningChild(child, finished)) continue;
    const parent = byId.get(child.parentId);
    if (!parent || parent.archived || DONE_STATES.includes(parent.state) || finished.has(parent.id)) continue;
    const siblings = childrenByParent.get(parent.id) ?? [];
    siblings.push(child);
    childrenByParent.set(parent.id, siblings);
  }
  for (const [parentId, children] of childrenByParent) {
    if (byId.get(parentId)?.provider !== provider && !children.some((child) => child.provider === provider))
      childrenByParent.delete(parentId);
  }
  return childrenByParent;
}
