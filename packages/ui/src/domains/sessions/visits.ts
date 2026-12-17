import { APP_NAME, type SessionSummary } from '@aieditor/shared';
import { useEffect, useMemo } from 'react';
import { readPref, usePref, writePref } from '../../design/hooks/usePref.ts';
import { pruneVisits, type SessionVisits } from './attention.ts';

const KEY = `${APP_NAME}.sessions.visits`;
const initial: SessionVisits = { baseline: Date.now(), opened: {} };

function parseVisits(raw: string): SessionVisits {
  try {
    const v = JSON.parse(raw);
    if (!v || typeof v.baseline !== 'number' || !v.opened || typeof v.opened !== 'object') return initial;
    return v;
  } catch {
    return initial;
  }
}

export function useSessionVisits(sessions: SessionSummary[], loaded: boolean): SessionVisits {
  const [raw] = usePref(KEY, '');
  const visits = useMemo(() => parseVisits(raw), [raw]);
  useEffect(() => {
    const currentRaw = readPref(KEY, '');
    const current = parseVisits(currentRaw);
    const next = loaded ? pruneVisits(current, new Set(sessions.map((s) => s.id))) : current;
    if (!currentRaw || next !== current) writePref(KEY, JSON.stringify(next));
  }, [sessions, loaded]);
  return visits;
}

/** For the view that shows a session, chat or terminal. Its effects only run while Activity shows the Agent tab. */
export function useMarkSessionOpened(id: string, inactiveAt: string | undefined) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: a turn ending while the chat is visible counts as seen.
  useEffect(() => {
    let visible = false;
    const mark = () => {
      const shown = document.visibilityState === 'visible';
      if (shown || visible) {
        const visits = parseVisits(readPref(KEY, ''));
        const at = Date.now();
        if (visits.opened[id] !== at) {
          writePref(KEY, JSON.stringify({ ...visits, opened: { ...visits.opened, [id]: at } }));
        }
      }
      visible = shown;
    };
    mark();
    document.addEventListener('visibilitychange', mark);
    return () => {
      if (visible) mark();
      document.removeEventListener('visibilitychange', mark);
    };
  }, [id, inactiveAt]);
}
