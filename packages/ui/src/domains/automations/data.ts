import type { Automation, AutomationInput, MethodParams } from '@aieditor/shared';
import { useAction } from '../../api/action.ts';
import { createLiveValue, useLiveValue } from '../../api/live.ts';
import { useApp } from '../../state/app.tsx';

export const automationStore = createLiveValue({
  method: 'automations.list',
  params: {},
  on: { 'automations.changed': (state) => state },
});
const ref = ({ id, revision }: Automation) => ({ id, revision });
export function useAutomations() {
  const { api } = useApp();
  const { value, error, loaded } = useLiveValue(automationStore);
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
  const [setAccess, connecting] = useAction(async (params: MethodParams<'automations.access'>) => {
    await api.call('automations.access', params);
    return true;
  });
  return {
    jobs: value?.jobs ?? [],
    runs: value?.runs ?? [],
    access: value?.access ?? { github: false, sentry: false, mcp: [] as string[] },
    loading: !loaded && !error,
    error: error?.message ?? null,
    busy: saving || removing || running || connecting,
    save,
    remove,
    preview,
    setAccess,
  };
}
