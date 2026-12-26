import type { EventMap, EventTopic, MethodName, MethodParams, MethodResult } from '@aieditor/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, PausedError } from './client.ts';
import { useApiContext } from './context.ts';

export interface RpcState<T> {
  data: T | undefined;
  error: ApiError | Error | undefined;
  loading: boolean;
  reload: () => void;
}

/** Call a method when connected and whenever `params` change (compared by JSON). Pass null to skip. */
export function useRpc<M extends MethodName>(
  method: M,
  params: MethodParams<M> | null,
): RpcState<MethodResult<M>> {
  const { api, conn } = useApiContext();
  const [state, setState] = useState<{
    data?: MethodResult<M>;
    error?: Error;
    loading: boolean;
    key?: string | null;
  }>({
    loading: true,
  });
  const [tick, setTick] = useState(0);
  const key = params === null ? null : JSON.stringify(params);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands in for params; tick forces reload.
  useEffect(() => {
    if (key === null) {
      // A caller can disable a query during a turn. On re-enable it must fetch a fresh answer.
      setState((s) => (s.key === undefined ? s : { loading: true }));
      return;
    }
    if (conn !== 'open') return;
    let live = true;
    setState((s) => ({ ...s, loading: true }));
    api.call(method, JSON.parse(key)).then(
      (data) => live && setState({ data, loading: false, key }),
      // Asked again when the connection is back.
      (error: Error) => live && !(error instanceof PausedError) && setState({ error, loading: false, key }),
    );
    return () => {
      live = false;
    };
  }, [api, conn, method, key, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  // Results of the previous params are never shown for the new ones (a repo switch must not see the old repo's list).
  const current = state.key === key;
  return {
    data: current ? state.data : undefined,
    error: current ? state.error : undefined,
    loading: state.loading || !current,
    reload,
  };
}

/** Subscribe to a daemon event topic for the component's lifetime. */
export function useEvent<T extends EventTopic>(topic: T, cb: (data: EventMap[T]) => void): void {
  const { api } = useApiContext();
  const ref = useRef(cb);
  ref.current = cb;
  useEffect(() => api.on(topic, (d) => ref.current(d)), [api, topic]);
}

export const isNotImplemented = (e: unknown): boolean =>
  e instanceof ApiError && e.code === 'not_implemented';
