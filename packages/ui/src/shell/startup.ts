import { useEffect, useState } from 'react';
import type { ConnState } from '../api/client.ts';

export const CONNECTION_NOTICE_MS = 2000;

export function connectionNotice(
  conn: ConnState,
  initialized: boolean,
  delayed: boolean,
  settingsFailed = false,
) {
  return (
    conn === 'unauthorized' ||
    (!initialized && conn === 'offline') ||
    (delayed && (conn !== 'open' || settingsFailed))
  );
}

export function useConnectionNotice(conn: ConnState, initialized: boolean, settingsFailed = false) {
  const [delayed, setDelayed] = useState(false);
  const waiting = conn !== 'open' || settingsFailed;
  const offlineStart = !initialized && conn === 'offline';
  useEffect(() => {
    if (!waiting) {
      setDelayed(false);
      return;
    }
    if (offlineStart) {
      setDelayed(true);
      return;
    }
    const timer = setTimeout(() => setDelayed(true), CONNECTION_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [waiting, offlineStart]);
  return connectionNotice(conn, initialized, delayed, settingsFailed);
}

export function startupView(
  setup: boolean | undefined,
  conn: ConnState,
  onboarded: boolean | undefined,
  device: boolean,
  restoring: boolean,
  showConnection: boolean,
) {
  if (setup !== undefined) return 'started';
  if (showConnection) return 'connection';
  if (conn !== 'open') return 'background';
  if (onboarded === undefined) return 'background';
  if (restoring) return 'background';
  return !device && !onboarded ? 'first-run' : 'workspace';
}
