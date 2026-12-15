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

/** Select a session by id (detail = session id); AgentTab listens. */
export const SELECT_SESSION = `${APP_NAME}:select-session`;
let pendingSession: string | null = null;
/**
 * Ask the Agent tab to open a session. The tab may be hidden (its listener is off then) or not mounted yet,
 * so the id is also kept until the tab takes it. The caller switches tab.
 */
export const selectSession = (id: string): void => {
  pendingSession = id;
  window.dispatchEvent(new CustomEvent(SELECT_SESSION, { detail: id }));
};
export const takeSessionSelect = (): string | null => {
  const id = pendingSession;
  pendingSession = null;
  return id;
};
