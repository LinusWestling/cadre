import type { MethodResult } from '@aieditor/shared';
import { useCallback, useEffect, useState } from 'react';
import { useApp } from '../../state/app.tsx';

type Signed = MethodResult<'preview.url'>;

/** Signed file URL for a repo path (30 min). `refresh` mints a new one, e.g. after a 403 on a long-open viewer. */
export function useSignedUrl(repoId: string, path: string, chatUrl?: string) {
  const { api, conn } = useApp();
  const [state, setState] = useState<{ url?: string; error?: string }>({});
  const [tick, setTick] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: tick forces a new URL.
  useEffect(() => {
    if (chatUrl || conn !== 'open') return;
    let live = true;
    api.call('preview.url', { repoId, path }).then(
      (r: Signed) => live && setState({ url: r.url }),
      (e: Error) => live && setState({ error: e.message }),
    );
    return () => {
      live = false;
    };
  }, [api, conn, repoId, path, tick, chatUrl]);
  const refresh = useCallback(() => setTick((t) => t + 1), []);
  return { ...state, url: chatUrl ?? state.url, refresh };
}

/** Fetch a signed URL as text / bytes with an error string instead of a throw. */
export function useFetched<T>(url: string | undefined, as: 'text' | 'buffer'): { data?: T; error?: string } {
  const [state, setState] = useState<{ data?: T; error?: string }>({});
  useEffect(() => {
    if (!url) return;
    let live = true;
    setState({});
    fetch(url)
      .then(
        (r): Promise<string | ArrayBuffer> =>
          r.ok ? (as === 'text' ? r.text() : r.arrayBuffer()) : Promise.reject(new Error(`HTTP ${r.status}`)),
      )
      .then(
        (data) => live && setState({ data: data as T }),
        (e: Error) => live && setState({ error: e.message }),
      );
    return () => {
      live = false;
    };
  }, [url, as]);
  return state;
}

export const formatBytes = (n: number): string =>
  n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`;
