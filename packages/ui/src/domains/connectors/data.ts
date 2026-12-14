import type { Connector } from '@aieditor/shared';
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

/** The connectors with save / turn on and off / remove. Errors are toasted; each resolves to the new list. */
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
  const [setEnabled] = useAction(async (name: string, enabled: boolean) =>
    keep(await api.call('connectors.setEnabled', { name, enabled })),
  );
  const [remove, removing] = useAction(async (name: string) =>
    keep(await api.call('connectors.remove', { name })),
  );
  return { connectors: value, error, save, saving, setEnabled, remove, removing };
}
