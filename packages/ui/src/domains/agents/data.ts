import type { AgentBackendInfo, BackendId, ModelOption } from '@aieditor/shared';
import { useCallback, useEffect, useMemo } from 'react';
import { useAction } from '../../api/action.ts';
import {
  createLiveValue,
  type LiveSnapshot,
  liveFamily,
  useLiveStore,
  useLiveValue,
} from '../../api/live.ts';
import { useApp } from '../../state/app.tsx';
import { useSettings } from '../settings/data.ts';
import { recheckOnFocus } from './agentsSync.ts';

/**
 * `agents.list`, one shared store: a re-check anywhere (Settings, profile menu, sign-in polling, window
 * focus) updates every list at once.
 */
export const agentStore = createLiveValue({ method: 'agents.list', params: {} });

export interface Agents {
  /** undefined until the first answer (and after a failed first load: see `error`). */
  agents: AgentBackendInfo[] | undefined;
  byBackend: Map<BackendId, AgentBackendInfo>;
  loaded: boolean;
  loading: boolean;
  error: Error | undefined;
  /** Ask again (cached probe results). */
  reload: () => Promise<AgentBackendInfo[]>;
  /** Re-probe the CLIs (`refresh: true`) and return what they now report. */
  recheck: (refreshModels?: boolean) => Promise<AgentBackendInfo[]>;
}

export function useAgents(): Agents {
  const { api } = useApp();
  const { value, loaded, loading, error, reload, set } = useLiveValue(agentStore);
  const recheck = useCallback(
    async (refreshModels = false) => {
      let list = await api.call('agents.list', { refresh: true });
      set(list);
      if (refreshModels) {
        await Promise.allSettled(
          list
            .filter((a) => a.installed && a.login.status !== 'signed-out')
            .map((a) => refreshModelStore(api, a.backend)),
        );
        list = await api.call('agents.list', {});
        set(list);
      }
      return list;
    },
    [api, set],
  );
  const byBackend = useMemo(() => {
    const m = new Map<BackendId, AgentBackendInfo>();
    for (const a of value ?? []) m.set(a.backend, a);
    return m;
  }, [value]);
  return { agents: value, byBackend, loaded, loading, error, reload, recheck };
}

/** Save or remove (`null`) the API key a CLI runs on, then look at the CLI again. False when it was not kept. */
export function useSetApiKey(): [
  set: (backend: BackendId, key: string | null) => Promise<boolean>,
  busy: boolean,
] {
  const { api, toast } = useApp();
  const { recheck } = useAgents();
  const [run, busy] = useAction(async (backend: BackendId, key: string | null) => {
    await api.call('agents.setApiKey', { backend, key });
    // The change is made by now, only what the list shows is old.
    await recheck(true).catch(() =>
      toast(`The key was ${key ? 'saved' : 'removed'}, but the check failed. Choose Check again.`, 'error'),
    );
    return true;
  });
  const set = useCallback(
    async (backend: BackendId, key: string | null) => !!(await run(backend, key)),
    [run],
  );
  return [set, busy];
}

/**
 * agents.list in the shape the agent tab and spawn cards use: `agents` is null while loading and [] when the
 * first load failed; `reload(true)` re-probes the CLIs. Re-checks when the window regains focus.
 */
export function useAgentList(): {
  agents: AgentBackendInfo[] | null;
  byBackend: Map<BackendId, AgentBackendInfo>;
  reload: (refresh?: boolean) => Promise<AgentBackendInfo[]>;
} {
  const { conn } = useApp();
  const { agents, byBackend, error, reload, recheck } = useAgents();
  const { settings } = useSettings();
  const available = useMemo(
    () => agents?.filter((a) => settings?.backends[a.backend]?.enabled !== false),
    [agents, settings?.backends],
  );
  const load = useCallback((refresh = false) => (refresh ? recheck() : reload()), [recheck, reload]);
  // Signed in from a browser or another terminal: show it when the window comes back.
  useEffect(() => (conn === 'open' ? recheckOnFocus(recheck) : undefined), [conn, recheck]);
  return { agents: available ?? (error ? [] : null), byBackend, reload: load };
}

/**
 * `agents.list` (W2) in the shape Settings and onboarding use. Before it lands the daemon answers
 * not_implemented: `agents` stays undefined and callers fall back to static facts.
 * `recheck()` re-probes the CLIs (`refresh: true`) and returns what they now report.
 */
export function useAgentStatus(): {
  agents: AgentBackendInfo[] | undefined;
  pending: boolean;
  reload: () => void;
  recheck: (refreshModels?: boolean) => Promise<AgentBackendInfo[]>;
} {
  const { agents, loading, loaded, reload, recheck } = useAgents();
  return {
    agents,
    pending: loading || !loaded,
    reload: () => void reload().catch(() => {}),
    recheck,
  };
}

/* One discovery result per API connection and harness. The daemon owns the persistent model cache. */
const modelsFamily = liveFamily<ModelOption[] | null>(
  (api, backend) => ({
    initial: null,
    load: async () => {
      const models = await api.call('agents.models', { backend: backend as BackendId });
      const list = agentStore(api).getSnapshot().data;
      const info = list?.find((a) => a.backend === backend);
      if (info && !info.models)
        void agentStore(api)
          .reload()
          .catch(() => {});
      return models;
    },
    on: {},
  }),
  false,
);
const idleModels: LiveSnapshot<ModelOption[] | null> = {
  data: null,
  loaded: false,
  loading: false,
  error: undefined,
};

function refreshModelStore(api: Parameters<typeof modelsFamily>[0], backend: BackendId) {
  return modelsFamily(api, backend).refresh(() => api.call('agents.models', { backend, refresh: true }));
}

export function useModelDiscovery(info: AgentBackendInfo | undefined, enabled = true) {
  const { api } = useApp();
  const backend = info?.backend;
  const store = backend && enabled && info?.installed ? modelsFamily(api, backend) : null;
  const snap = useLiveStore(store, idleModels);
  const retry = async () => {
    if (!backend) return;
    try {
      await refreshModelStore(api, backend);
      await agentStore(api).reload();
    } catch {
      // The shared snapshot exposes the discovery error with a retry control.
    }
  };
  return {
    models: snap.data ?? (!snap.loaded ? (info?.models ?? null) : null),
    loading: snap.loading,
    error: snap.error,
    retry,
  };
}

/** The models a backend offers; null while unknown. Pass enabled=false to defer discovery. */
export function useModels(info: AgentBackendInfo | undefined, enabled = true): ModelOption[] | null {
  const { models, error } = useModelDiscovery(info, enabled);
  return models ?? (error ? [] : null);
}
