import type { Automation, AutomationInput, AutomationProposal, MethodParams } from '@aieditor/shared';
import { useAction } from '../../api/action.ts';
import type { ConnState } from '../../api/client.ts';
import { useApiContext } from '../../api/context.ts';
import { createLiveValue, type LiveApi, useLiveValue } from '../../api/live.ts';

export const automationStore = createLiveValue({
  method: 'automations.list',
  params: {},
  on: { 'automations.changed': (state) => state },
});

const ref = ({ id, revision }: Automation) => ({ id, revision });

export async function saveAccess(api: LiveApi, params: MethodParams<'automations.access'>) {
  await api.call('automations.access', params);
  const expected = params.service === 'github' ? params.enabled : !!params.token;
  await automationStore(api).refreshAfterWrite((state) => state.access[params.service] === expected);
  return true;
}

export async function saveAutomation(api: LiveApi, input: AutomationInput, existing?: Automation) {
  const job = await api.call('automations.save', {
    input,
    ...(existing ? { existing: ref(existing) } : {}),
  });
  await automationStore(api).refreshAfterWrite((state) =>
    state.jobs.some((j) => j.id === job.id && j.revision === job.revision),
  );
  return job;
}

/** Drafts that agents left in their chats. */
export const automationProposalsStore = createLiveValue({
  method: 'automations.proposals',
  params: {},
  on: { 'automations.proposals': (pending) => pending },
});

/** The user's answer to a draft: saved as shown or as edited, or dismissed when there is no input. */
export async function answerProposal(api: LiveApi, { id }: AutomationProposal, input?: AutomationInput) {
  const job = await api.call('automations.respond', { id, ...(input ? { input } : {}) });
  await automationProposalsStore(api).refreshAfterWrite((pending) => !pending.some((p) => p.id === id));
  if (job) await automationStore(api).refreshAfterWrite((state) => state.jobs.some((j) => j.id === job.id));
  return { job };
}

export function useAutomationProposal(sessionId: string) {
  const { api } = useApiContext();
  const { value } = useLiveValue(automationProposalsStore);
  const [answer, answering] = useAction((proposal: AutomationProposal, input?: AutomationInput) =>
    answerProposal(api, proposal, input),
  );
  return { proposal: value?.find((p) => p.sessionId === sessionId), answer, answering };
}

export async function removeAutomation(api: LiveApi, job: Automation) {
  await api.call('automations.remove', ref(job));
  await automationStore(api).refreshAfterWrite((state) => !state.jobs.some((j) => j.id === job.id));
  return true;
}

export async function previewAutomation(api: LiveApi, job: Automation) {
  const run = await api.call('automations.preview', ref(job));
  await automationStore(api).refreshAfterWrite((state) => state.runs.some((r) => r.id === run.id));
  return run;
}

export interface Readiness {
  /** Nothing has arrived yet: the first answer is still on its way. */
  loading: boolean;
  /** The daemon has confirmed what is shown; only then may it be written. */
  confirmed: boolean;
}

/**
 * The first load has nothing to show and waits; every later load keeps the data it has (a reconnect, a missed
 * event) and only holds writes back until the daemon confirms it again.
 */
export function readiness(
  loaded: boolean,
  loading: boolean,
  error: Error | undefined,
  conn: ConnState,
): Readiness {
  return {
    loading: !loaded && !error,
    confirmed: loaded && !loading && !error && conn === 'open',
  };
}

export function useAutomations() {
  const { api, conn } = useApiContext();
  const { value, error, loading, reload } = useLiveValue(automationStore);
  // A failed initial load also marks the live store loaded, without confirming any permission.
  const loaded = value !== undefined;
  const state = readiness(loaded, loading, error, conn);
  const [save, saving] = useAction((input: AutomationInput, existing?: Automation) =>
    saveAutomation(api, input, existing),
  );
  const [remove, removing] = useAction((job: Automation) => removeAutomation(api, job));
  const [preview, running] = useAction((job: Automation) => previewAutomation(api, job));
  const [setAccess, connecting] = useAction((params: MethodParams<'automations.access'>) =>
    saveAccess(api, params),
  );
  return {
    jobs: value?.jobs ?? [],
    runs: value?.runs ?? [],
    access: value?.access ?? { github: false, sentry: false, mcp: [] as string[] },
    loaded,
    loading: state.loading,
    confirmed: state.confirmed,
    retry: () => void reload().catch(() => {}),
    error: error?.message ?? null,
    busy: saving || removing || running || connecting,
    save,
    remove,
    preview,
    setAccess,
  };
}
