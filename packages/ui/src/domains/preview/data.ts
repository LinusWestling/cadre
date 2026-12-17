import type { DevServerState } from '@aieditor/shared';
import { useEffect, useRef } from 'react';
import { type RpcState, useEvent, useRpc } from '../../api/hooks.ts';

/** Nothing announces a server started outside the app: look again this often while shown. */
const LOOK_MS = 4_000;

/**
 * Look again every few seconds while the page is on screen. Not while an answer is on its way: a reload would
 * drop it, so looks slower than the interval would never arrive.
 */
export function keepLooking(reload: () => void, loading: () => boolean): () => void {
  const t = setInterval(() => {
    if (document.visibilityState === 'visible' && !loading()) reload();
  }, LOOK_MS);
  return () => clearInterval(t);
}

/** The workspace's dev servers, configured and detected, kept current while the caller is on screen. */
export function useDevServers(repoId: string | undefined): RpcState<DevServerState[]> {
  const states = useRpc('devserver.state', repoId ? { repoId } : null);
  const { reload } = states;
  const loading = useRef(states.loading);
  loading.current = states.loading;
  // Events carry status only (no URLs/tickets); a transition reloads the state for fresh URLs.
  useEvent('devserver.state', (s) => {
    if (s.repoId === repoId) reload();
  });
  useEffect(() => (repoId ? keepLooking(reload, () => loading.current) : undefined), [repoId, reload]);
  return states;
}

/** Previewable files in one checkout, refreshed when the daemon records a new output. */
export function usePreviewFiles(repoId: string | undefined) {
  const list = useRpc('preview.list', repoId ? { repoId } : null);
  const { reload } = list;
  useEvent('preview.changed', ({ repoIds }) => {
    if (repoId && repoIds.includes(repoId)) reload();
  });
  return list;
}
