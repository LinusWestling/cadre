import type { SessionSummary } from '@aieditor/shared';

/**
 * Why a session's message and permission controls cannot be changed. A failed session or one waiting for
 * login is not locked: the next message starts its CLI again, or waits for the login to finish.
 */
export function sessionControlLock(s: Pick<SessionSummary, 'origin'>): string | undefined {
  return s.origin === 'subagent' ? 'This sub-session is run by its parent' : undefined;
}

/** Stop occupies the send button only while working with an empty box. */
export function composerButton(working: boolean, text: string, canStop: boolean): 'stop' | 'send' {
  return working && canStop && !text.trim() ? 'stop' : 'send';
}
