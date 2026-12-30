import type { Automation, AutomationInput, MethodParams } from '@aieditor/shared';
import { useAction } from '../../api/action.ts';
import { useApiContext } from '../../api/context.ts';
import { createLiveValue, type LiveApi, useLiveValue } from '../../api/live.ts';

export const automationStore = createLiveValue({
  method: 'automations.list',
  params: {},
  on: { 'automations.changed': (state) => state },
});
export async function saveAccess(api: LiveApi, params: MethodParams<'automations.access'>) {
  await api.call('automations.access', params);
  const store = automationStore(api);
  const expected = params.service === 'github' ? params.enabled : !!params.token;
  // A successful write can outlive the connection that carried its change event.
  if (store.getSnapshot().data?.access[params.service] !== expected) await store.reload();
  return true;
}
const ref = ({ id, revision }: Automation) => ({ id, revision });
export function useAutomations() {
  const { api } = useApiContext();
  const { value, error, loaded, loading, reload } = useLiveValue(automationStore);
  const [save, saving] = useAction((input: AutomationInput, existing?: Automation) => {
    return api.call('automations.save', {
      input,
      ...(existing ? { existing: ref(existing) } : {}),
    });
  });
  const [remove, removing] = useAction(async (job: Automation) => {
    await api.call('automations.remove', ref(job));
    return true;
  });
  const [preview, running] = useAction((job: Automation) => api.call('automations.preview', ref(job)));
  const [setAccess, connecting] = useAction((params: MethodParams<'automations.access'>) =>
    saveAccess(api, params),
  );
  return {
    jobs: value?.jobs ?? [],
    runs: value?.runs ?? [],
    access: value?.access ?? { github: false, sentry: false, mcp: [] as string[] },
    loading: loading || (!loaded && !error),
    retry: () => void reload().catch(() => {}),
    error: error?.message ?? null,
    busy: saving || removing || running || connecting,
    save,
    remove,
    preview,
    setAccess,
  };
}
