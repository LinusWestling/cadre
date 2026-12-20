import type { SessionSummary } from '@aieditor/shared';
import { useSessions } from '../../domains/sessions/data.ts';

/**
 * Every session of every repository, kept current by the session.* events. The sidebar groups it by repository,
 * so switching repository needs no new request.
 */
export function useSessionList(): { list: SessionSummary[]; loaded: boolean } {
  const { list, loaded } = useSessions();
  return { list, loaded };
}
