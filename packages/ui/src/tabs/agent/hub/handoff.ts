import type { SessionState } from '@aieditor/shared';

/** What a second agent in the same place (checkout, or plain folder) means for the session handed over. */
export function handoffClash(state: SessionState, label: string, folder: boolean): string {
  const apart = folder ? 'stop it first' : 'stop it or untick for a worktree';
  if (state === 'running' || state === 'starting') return `${label} is still working here: ${apart}`;
  // It is resumed by itself after the login, also while the new agent works here.
  if (state === 'login-needed') return `${label} goes on here after you log in: ${apart}`;
  return `${label} is ${state === 'waiting' ? 'paused' : 'idle'}, so no clash`;
}
