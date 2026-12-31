import type { SessionSummary } from '@aieditor/shared';
import { useMemo } from 'react';
import { useSessions } from '../../domains/sessions/data.ts';
import { sessionsInScope } from './logic.ts';

/**
 * Phone-shaped views over the domain stores (domains/<domain>/data.ts). Everything else the phone reads
 * comes from the domain hooks directly.
 */

/** The chats of one project, or of every project while none is picked (`undefined`). */
export function useRepoSessions(repoId?: string): SessionSummary[] {
  const { list } = useSessions();
  return useMemo(() => sessionsInScope(list, repoId), [list, repoId]);
}
