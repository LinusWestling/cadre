import type { DevServerState } from '@aieditor/shared';
import { useCallback, useEffect, useMemo, useRef } from 'react';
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
export function useDevServers(repoId: string | undefined, scanExternal = true): RpcState<DevServerState[]> {
  const managed = useRpc('devserver.state', repoId ? { repoId, scope: 'managed' } : null);
  const external = useRpc('devserver.state', repoId && scanExternal ? { repoId, scope: 'external' } : null);
  const { reload: configured } = managed;
  const { reload: discover } = external;
  const reload = useCallback(() => {
    configured();
    discover();
  }, [configured, discover]);
  const loading = useRef(false);
  loading.current = managed.loading || (scanExternal && external.loading);
  useEvent('devserver.state', (s) => {
    if (s.repoId === repoId) reload();
  });
  useEvent('devserver.activity', (s) => {
    if (s.repoId === repoId && s.phase === 'acting') reload();
  });
  useEffect(
    () => (repoId && scanExternal ? keepLooking(reload, () => loading.current) : undefined),
    [repoId, reload, scanExternal],
  );
  const data = useMemo(
    () => (managed.data || external.data ? [...(managed.data ?? []), ...(external.data ?? [])] : undefined),
    [managed.data, external.data],
  );
  return {
    data,
    reload,
    error: managed.error ?? external.error,
    // A routine refresh must not replace the empty state with a discovery animation.
    loading: (managed.loading && !managed.data) || (scanExternal && external.loading && !external.data),
  };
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
