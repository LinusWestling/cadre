import type { DevServerState } from '@aieditor/shared';
import { useEffect, useRef } from 'react';
import { type RpcState, useEvent, useRpc } from '../../api/hooks.ts';

/** Nothing announces a server started outside the app: look again this often while shown. */
const LOOK_MS = 4_000;

/** The workspace's dev servers, configured and detected, kept current while the caller is on screen. */
export function useDevServers(repoId: string | undefined): RpcState<DevServerState[]> {
  const states = useRpc('devserver.state', repoId ? { repoId } : null);
  const { reload } = states;
  // A reload drops the answer still on its way: a slow look must finish before the next one starts.
  const loading = useRef(states.loading);
  loading.current = states.loading;
  // Events carry status only (no URLs/tickets); a transition reloads the state for fresh URLs.
  useEvent('devserver.state', (s) => {
    if (s.repoId === repoId) reload();
  });
  useEffect(() => {
    if (!repoId) return;
    const t = setInterval(() => {
      if (document.visibilityState === 'visible' && !loading.current) reload();
    }, LOOK_MS);
    return () => clearInterval(t);
  }, [repoId, reload]);
  return states;
}
