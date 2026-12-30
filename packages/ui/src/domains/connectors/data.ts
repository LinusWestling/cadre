import type { Connector, ConnectorCheck } from '@aieditor/shared';
import { useCallback, useSyncExternalStore } from 'react';
import { useAction } from '../../api/action.ts';
import { createLiveValue, useLiveValue } from '../../api/live.ts';
import { useApp } from '../../state/app.tsx';
import { type ConnectorDraft, toSaveParams } from './logic.ts';

/** The MCP servers connected in the app, kept current by `connectors.changed`. */
const connectorsStore = createLiveValue({
  method: 'connectors.list',
  params: {},
  on: { 'connectors.changed': (list) => list },
});

/** The connectors with save / turn on and off / remove. Each resolves to the new list; errors are toasted, except by `setEnabled`. */
export function useConnectors() {
  const { api } = useApp();
  const { value, error, set } = useLiveValue(connectorsStore);
  const keep = (list: Connector[]) => {
    set(list);
    return list;
  };
  const [save, saving] = useAction(async (d: ConnectorDraft, replaces?: string) =>
    keep(await api.call('connectors.save', toSaveParams(d, replaces))),
  );
  /** Rejects when it was not saved: the switch itself says so. */
  const setEnabled = async (name: string, enabled: boolean, automation = false) =>
    keep(await api.call('connectors.setEnabled', { name, enabled, ...(automation ? { automation } : {}) }));
  const [remove, removing] = useAction(async (name: string) =>
    keep(await api.call('connectors.remove', { name })),
  );
  return { connectors: value, error, save, saving, setEnabled, remove, removing };
}

/** A test's state: running, or what it found. Kept for the app's lifetime, per connector name. */
export type CheckState = 'testing' | ConnectorCheck;
let checks: Readonly<Record<string, CheckState>> = {};
const watchers = new Set<() => void>();
const setCheck = (name: string, state: CheckState | null) => {
  const { [name]: _old, ...rest } = checks;
  checks = state ? { ...rest, [name]: state } : rest;
  for (const w of watchers) w();
};
const watch = (w: () => void) => {
  watchers.add(w);
  return () => watchers.delete(w);
};
const failed = (e: unknown): ConnectorCheck => ({
  ok: false,
  kind: 'unreachable',
  message: 'The test could not run.',
  hint: e instanceof Error ? e.message : String(e),
  tools: null,
});

/**
 * Connection tests. `test(name)` tests a saved connector and keeps the result for its row; `testDraft` tests
 * a form before it is saved. Neither throws: a test that cannot run is a failed result.
 */
export function useConnectorChecks() {
  const { api } = useApp();
  const all = useSyncExternalStore(watch, () => checks);
  const test = useCallback(
    async (name: string) => {
      setCheck(name, 'testing');
      const result = await api.call('connectors.test', { name }).catch(failed);
      setCheck(name, result);
      return result;
    },
    [api],
  );
  const testDraft = useCallback(
    (d: ConnectorDraft, replaces?: string) =>
      api.call('connectors.test', toSaveParams(d, replaces)).catch(failed),
    [api],
  );
  /** A result no longer says anything once the connector changed or is gone. */
  const forget = useCallback((name: string) => setCheck(name, null), []);
  return { checks: all, test, testDraft, forget };
}

export const connectorProposalsStore = createLiveValue({
  method: 'connectors.proposals',
  params: {},
  on: { 'connectors.proposals': (pending) => pending },
});

export function useConnectorProposal(sessionId: string) {
  const { api, toast } = useApp();
  const { value } = useLiveValue(connectorProposalsStore);
  const [respond, busy] = useAction(async (id: string, draft?: ConnectorDraft) => {
    await api.call('connectors.respond', { id, ...(draft ? toSaveParams(draft) : {}) });
    if (draft) toast(`${draft.name} added. Start a new session to use it.`);
  });
  return { proposal: value?.find((p) => p.sessionId === sessionId), respond, busy };
}
