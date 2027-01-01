import { useEffect, useState } from 'react';
import type { ConnState } from '../api/client.ts';

export const CONNECTION_NOTICE_MS = 2000;

export function connectionNotice(conn: ConnState, initialized: boolean, delayed: boolean) {
  return conn === 'unauthorized' || (conn !== 'open' && (delayed || (!initialized && conn === 'offline')));
}

export function useConnectionNotice(conn: ConnState, initialized: boolean) {
  const [delayed, setDelayed] = useState(false);
  const disconnected = conn !== 'open';
  const offlineStart = !initialized && conn === 'offline';
  useEffect(() => {
    if (!disconnected) {
      setDelayed(false);
      return;
    }
    if (offlineStart) {
      setDelayed(true);
      return;
    }
    const timer = setTimeout(() => setDelayed(true), CONNECTION_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [disconnected, offlineStart]);
  return connectionNotice(conn, initialized, delayed);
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
