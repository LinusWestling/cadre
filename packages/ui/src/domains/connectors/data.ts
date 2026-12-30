import {
  automationConnectorNames,
  type Connector,
  type ConnectorCheck,
  type ParsedParams,
} from '@aieditor/shared';
import { useCallback, useSyncExternalStore } from 'react';
import { useAction } from '../../api/action.ts';
import { useRpc } from '../../api/hooks.ts';
import type { LiveApi } from '../../api/live.ts';
import { createLiveValue, useLiveValue } from '../../api/live.ts';
import { useApp } from '../../state/app.tsx';
import { integrationDraftRequests } from '../../state/integrationDraft.ts';
import { overlays } from '../../state/overlays.ts';
import { automationStore } from '../automations/data.ts';
import { connectorSetupPrompt } from './catalog.ts';
import { type ConnectorDraft, toSaveParams } from './logic.ts';

/** The MCP servers connected in the app, kept current by `connectors.changed`. */
export const connectorsStore = createLiveValue({
  method: 'connectors.list',
  params: {},
  on: { 'connectors.changed': (list) => list },
});

export function useConnectorList() {
  const { value, error, reload, loading } = useLiveValue(connectorsStore);
  return { connectors: value, error, reload, loading };
}

export function useMcpImports(repoId: string | undefined) {
  return useRpc('agents.mcpImport', repoId ? { repoId } : {});
}

type ReviewedConnector = Pick<Connector, 'name' | 'revision'>;

/** The reply identifies the committed configuration. Only events or a fresh read update the live list. */
export async function connectorWrite(api: LiveApi, write: Promise<Connector[]>) {
  const result = await write;
  const names = automationConnectorNames(result);
  await Promise.all([
    automationStore(api).refreshAfterWrite(
      ({ access }) => access.mcp.length === names.length && names.every((name) => access.mcp.includes(name)),
    ),
    connectorsStore(api).refreshAfterWrite(
      (current) =>
        current.length === result.length &&
        result.every(
          (item, i) =>
            item.name === current[i]?.name && !!item.revision && item.revision === current[i]?.revision,
        ),
    ),
  ]);
  return result;
}

/** Changes are confirmed by connectors.changed. A late reply must not replace a newer snapshot. */
export function useConnectors() {
  const { api } = useApp();
  const list = useConnectorList();
  const [save, saving] = useAction(
    async (d: ConnectorDraft, reviewed?: ReviewedConnector, reviewedEndpoints?: string[]) =>
      connectorWrite(
        api,
        api.call('connectors.save', {
          ...toSaveParams(d, reviewed),
          ...(reviewedEndpoints ? { reviewedEndpoints } : {}),
        }),
      ),
  );
  const [setEnabled, changing] = useAction(
    async ({ name, revision }: ReviewedConnector, enabled: boolean, automation: boolean) => {
      if (!revision) throw new Error('Reopen the connector to review its current setup.');
      return connectorWrite(api, api.call('connectors.setEnabled', { name, revision, enabled, automation }));
    },
  );
  const [remove, removing] = useAction(async ({ name, revision }: ReviewedConnector) => {
    if (!revision) throw new Error('Reopen the connector to review its current setup.');
    return connectorWrite(api, api.call('connectors.remove', { name, revision }));
  });
  return { ...list, save, saving, setEnabled, changing, remove, removing };
}

/** A test's state: running, or what it found. Kept for the app's lifetime, per connector name. */
export type CheckState = 'testing' | ConnectorCheck;
const failed = (e: unknown): ConnectorCheck => ({
  ok: false,
  kind: 'unreachable',
  message: 'The test could not run.',
  hint: e instanceof Error ? e.message : String(e),
  tools: null,
});

/** A test can finish after a configuration change or reconnect. Only current results belong on the list. */
export function createConnectorActivity(api: LiveApi) {
  interface Receipt {
    name: string;
    revision: string;
    connected: boolean;
  }
  let checks: ReadonlyMap<string, CheckState> = new Map();
  const receipts = new Map<string, Receipt>();
  const pending = new Map<string, Promise<ConnectorCheck>>();
  const responding = new Map<string, symbol>();
  let known: Map<string, string | undefined> | undefined;
  const configOf = (list: Connector[]) => new Map(list.map((c) => [c.name, c.revision]));
  const watchers = new Set<() => void>();
  const publish = () => {
    for (const watcher of watchers) watcher();
  };
  api.onState(() => {
    checks = new Map();
    pending.clear();
    responding.clear();
    receipts.clear();
    known = undefined;
    publish();
  });
  api.on('connectors.changed', (list) => {
    const next = configOf(list);
    if (!known) {
      checks = new Map();
      pending.clear();
    } else {
      const changed = new Set([...known.keys(), ...next.keys()]);
      for (const name of changed) {
        if (known.get(name) === next.get(name)) changed.delete(name);
      }
      checks = new Map([...checks].filter(([name]) => !changed.has(name)));
      for (const name of changed) pending.delete(name);
    }
    known = next;
    for (const [sessionId, receipt] of receipts) {
      if (next.get(receipt.name) !== receipt.revision) receipts.delete(sessionId);
    }
    publish();
  });
  api.on('session.removed', ({ sessionId }) => {
    responding.delete(sessionId);
    if (receipts.delete(sessionId)) publish();
  });
  const record = (name: string, result: ConnectorCheck) => {
    pending.delete(name);
    checks = new Map(checks).set(name, result);
    publish();
  };
  return {
    watch: (fn: () => void) => {
      watchers.add(fn);
      return () => watchers.delete(fn);
    },
    checks: () => checks,
    receipt: (sessionId: string) => receipts.get(sessionId),
    observe: (list: Connector[]) => {
      known ??= configOf(list);
    },
    async respond(sessionId: string, id: string, setup?: { draft: ConnectorDraft; check: ConnectorCheck }) {
      const request = Symbol();
      responding.set(sessionId, request);
      try {
        const saved = await api.call('connectors.respond', {
          id,
          ...(setup ? toSaveParams(setup.draft) : {}),
        });
        // The daemon emits the committed snapshot before the reply. A newer event can win while we wait.
        if (
          setup &&
          saved?.revision &&
          responding.get(sessionId) === request &&
          known?.get(saved.name) === saved.revision
        ) {
          receipts.set(sessionId, { name: saved.name, revision: saved.revision, connected: setup.check.ok });
          publish();
        }
        return true;
      } finally {
        if (responding.get(sessionId) === request) responding.delete(sessionId);
      }
    },
    test: (name: string): Promise<ConnectorCheck> => {
      const current = pending.get(name);
      if (current) return current;
      const task = api.call('connectors.test', { name }).catch(failed);
      pending.set(name, task);
      checks = new Map(checks).set(name, 'testing');
      publish();
      void task.then((result) => {
        if (pending.get(name) === task) record(name, result);
      });
      return task;
    },
  };
}

const activityByApi = new WeakMap<LiveApi, ReturnType<typeof createConnectorActivity>>();

function useConnectorActivity() {
  const { api } = useApp();
  let activity = activityByApi.get(api);
  if (!activity) {
    activity = createConnectorActivity(api);
    activityByApi.set(api, activity);
  }
  return activity;
}

export function useConnectorChecks() {
  const { api } = useApp();
  const activity = useConnectorActivity();
  const checks = useSyncExternalStore(activity.watch, activity.checks);
  const testDraft = useCallback(
    (d: ConnectorDraft, reviewed?: ReviewedConnector, reviewedEndpoints?: string[]) =>
      api
        .call('connectors.test', {
          ...toSaveParams(d, reviewed),
          ...(reviewedEndpoints ? { reviewedEndpoints } : {}),
        })
        .catch(failed),
    [api],
  );
  return { checks, test: activity.test, testDraft, observe: activity.observe };
}

export const connectorProposalsStore = createLiveValue({
  method: 'connectors.proposals',
  params: {},
  on: { 'connectors.proposals': (pending) => pending },
});

export function useConnectorProposal(sessionId: string) {
  const activity = useConnectorActivity();
  const { value } = useLiveValue(connectorProposalsStore);
  const receipt = useSyncExternalStore(activity.watch, () => activity.receipt(sessionId));
  const [respond, busy] = useAction((id: string, setup?: { draft: ConnectorDraft; check: ConnectorCheck }) =>
    activity.respond(sessionId, id, setup),
  );
  return { proposal: value?.find((p) => p.sessionId === sessionId), receipt, respond, busy };
}

export function useStartConnectorSetup() {
  const { setTab } = useApp();
  return (service?: string) => {
    integrationDraftRequests.request({ service, prompt: connectorSetupPrompt(service) });
    setTab('agent');
    overlays.closeSettings();
  };
}

/** One desktop snapshot shared by Integrations and Skills & guidance. No credentials in the cache. */
export const pluginsStore = createLiveValue({
  method: 'plugins.list',
  params: {},
  on: { 'plugins.changed': (plugins) => plugins },
});

export function usePlugins() {
  return useLiveValue(pluginsStore);
}

export function usePluginActions() {
  const { api } = useApp();
  const [save, saving] = useAction(async (setup: ParsedParams<'plugins.save'>) => {
    await api.call('plugins.save', setup);
    return true;
  });
  const [remove, removing] = useAction(async (params: ParsedParams<'plugins.remove'>) => {
    await api.call('plugins.remove', params);
    return true;
  });
  const test = (setup: ParsedParams<'plugins.test'>) => api.call('plugins.test', setup).catch(failed);
  return { save, remove, test, busy: saving || removing };
}
