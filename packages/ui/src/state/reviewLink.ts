import { APP_NAME } from '@aieditor/shared';

/**
 * Open files in Code review on a given side (the Agent tab's files chip and "Open in review": the agent's
 * own working-tree change, not a staged change of the same file), or compare a worktree's branch with
 * the branch it came from ("Review its diff"). Code review may not be mounted yet, so the request is kept
 * until it reads it on mount; a mounted tab gets the event.
 */
export type ReviewOpen = ReviewOpenFiles | ReviewOpenBase;
export interface ReviewOpenFiles {
  paths: string[];
  side: 'unstaged' | 'staged';
}
/** Show everything `branch` (checked out in `repoId`) changed since `base`, first file open. */
export interface ReviewOpenBase {
  repoId: string;
  branch: string;
  base: string;
}
export const REVIEW_OPEN = `${APP_NAME}:review-open`;
let pendingOpen: ReviewOpen | null = null;
export const openInReview = (req: ReviewOpen): void => {
  pendingOpen = req;
  window.dispatchEvent(new CustomEvent(REVIEW_OPEN, { detail: req }));
};
export const takeReviewOpen = (): ReviewOpen | null => {
  const req = pendingOpen;
  pendingOpen = null;
  return req;
};

/**
 * Requests to the Agent tab. It may be hidden (its effects are off then) or not mounted yet, so the latest
 * request is kept until the tab listens. The caller switches tab. The event stays private to this file: sent
 * by hand it would be lost while the tab is hidden.
 */
function agentRequest<T>(name: string) {
  const type = `${APP_NAME}:${name}`;
  let waiting: { value: T } | null = null;
  return {
    send(value: T): void {
      waiting = { value };
      window.dispatchEvent(new Event(type));
    },
    /** Also hands over a request made before this. Returns the unsubscribe function. */
    listen(take: (value: T) => void): () => void {
      const on = () => {
        const request = waiting;
        waiting = null;
        if (request) take(request.value);
      };
      window.addEventListener(type, on);
      on();
      return () => window.removeEventListener(type, on);
    },
  };
}
const session = agentRequest<string>('select-session');
/** Ask the Agent tab to open a session by its id. */
export const selectSession = session.send;
export const onSessionSelect = session.listen;
const draft = agentRequest<void>('new-session');
/** Ask the Agent tab for a new session draft (⌘N). */
export const requestNewSession = draft.send;
export const onNewSession = draft.listen;
const task = agentRequest<{ repoId: string; taskId: string }>('show-task');
/** Ask the sidebar to open a task of the user's list. */
export const showTask = task.send;
export const onTaskShow = task.listen;
