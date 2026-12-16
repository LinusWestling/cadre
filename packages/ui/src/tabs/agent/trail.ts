import type { SessionSummary } from '@aieditor/shared';
import { isSubagent } from '../../domains/sessions/lanes.ts';

/**
 * Where the user came from, while sub-agents' transcripts are open: the sessions opened on the way, oldest
 * first. A sub-agent has no row in the sidebar, so this is what its Back button follows.
 */
export type Trail = readonly string[];

/** After selecting `target` while `at` was shown: a sub-agent adds a step, anything else starts afresh. */
export function follow(trail: Trail, target: SessionSummary | undefined, at: string | null): Trail {
  if (!target || !isSubagent(target)) return [];
  return at && at !== target.id ? [...trail, at] : trail;
}

/** The session Back leads to: for a sub-agent the last step that still exists, else whoever started `cur`. */
export function backTarget(
  trail: Trail,
  cur: SessionSummary | undefined,
  all: readonly SessionSummary[],
): SessionSummary | undefined {
  if (!cur?.parentId) return undefined;
  const find = (id: string | undefined) => all.find((s) => s.id === id);
  return (isSubagent(cur) ? find(trail.findLast((id) => find(id))) : undefined) ?? find(cur.parentId);
}

/** After going back to `id`: its step and everything after it are used up. */
export const stepBack = (trail: Trail, id: string): Trail =>
  trail.slice(0, Math.max(0, trail.lastIndexOf(id)));
