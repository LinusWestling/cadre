import type { PermissionAction } from './logic.ts';

/** How long the request that takes an answered one's place ignores clicks and keys. */
export const ANSWER_GUARD_MS = 400;

/**
 * Keeps a double click or a held key from also answering the request that slides into the answered one's place.
 * The first request is never delayed, and neither is another try at the same one. Every other request waits, also
 * one that was already in view: in a list it moves up under the pointer when the answered one leaves.
 */
export function createAnswerGuard(now: () => number = Date.now) {
  let last: { id: string; at: number } | null = null;
  return {
    answered(id: string) {
      last = { id, at: now() };
    },
    allows: (id: string) => !last || last.id === id || now() - last.at >= ANSWER_GUARD_MS,
  };
}

/** The answer on its way: which option, and whether it was "Deny with note". */
export interface SentAnswer {
  optionId: string;
  note: boolean;
}

/** What the chosen button says until the request leaves. A plan's own wording fits neither allow nor deny. */
export function answeringLabel(action: Pick<PermissionAction, 'side'>, plan: boolean): string {
  if (plan) return 'Sending…';
  return action.side === 'allow' ? 'Allowing…' : 'Denying…';
}

export const ANSWER_FAILED = 'Your answer did not get through. The request is still waiting.';
