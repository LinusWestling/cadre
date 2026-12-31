import type { Automation, AutomationInput, AutomationProposal } from '@aieditor/shared';
import { useState } from 'react';
import { useAction } from '../../api/action.ts';
import { useApiContext } from '../../api/context.ts';
import { createLiveValue, type LiveApi, useLiveValue } from '../../api/live.ts';
import { useSwitches } from '../../api/switches.ts';

export const automationStore = createLiveValue({
  method: 'automations.list',
  params: {},
  on: { 'automations.changed': (state) => state },
});

const ref = ({ id, revision }: Automation) => ({ id, revision });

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
  const [dismiss, dismissing] = useAction((proposal: AutomationProposal) => answerProposal(api, proposal));
  return { proposal: value?.find((p) => p.sessionId === sessionId), dismiss, dismissing };
}

export async function removeAutomation(api: LiveApi, job: Automation) {
  await api.call('automations.remove', ref(job));
  await automationStore(api).refreshAfterWrite((state) => !state.jobs.some((j) => j.id === job.id));
  return true;
}

export async function runAutomation(api: LiveApi, job: Automation) {
  const run = await api.call('automations.run', ref(job));
  await automationStore(api).refreshAfterWrite((state) => state.runs.some((r) => r.id === run.id));
  return run;
}

/** The fields the user edits. */
export function automationFields({ id: _id, revision: _revision, nextAt: _nextAt, ...fields }: Automation) {
  return fields;
}

/** A save whose error stays beside the text it could not save, instead of in a toast. */
function useSaving<A extends unknown[]>(write: (api: LiveApi, ...args: A) => Promise<Automation | null>) {
  const { api } = useApiContext();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** `saved` runs before the busy state ends, so a screen can move on without showing itself once more. */
  const save = async (saved: (job: Automation) => void, ...args: A): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      const job = await write(api, ...args);
      if (job) saved(job);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { save, busy, error, clear: () => setError(null) };
}

/** Create an automation, or change `existing`. */
export const useSaveAutomation = () => useSaving(saveAutomation);

/** Create what an agent drafted, as shown or as edited. */
export const useCreateProposal = () =>
  useSaving(async (api, proposal: AutomationProposal, input: AutomationInput) => {
    const { job } = await answerProposal(api, proposal, input);
    return job;
  });

export function useAutomations() {
  const { api } = useApiContext();
  const { value, error, reload } = useLiveValue(automationStore);
  const [remove, removing] = useAction((job: Automation) => removeAutomation(api, job));
  const [run] = useAction((job: Automation) => runAutomation(api, job));
  const { on, flip } = useSwitches<Automation>(
    (job) => job.id,
    (job, enabled) => saveAutomation(api, { ...automationFields(job), enabled }, job),
  );
  return {
    jobs: value?.jobs ?? [],
    runs: value?.runs ?? [],
    loaded: value !== undefined,
    error: error?.message ?? null,
    retry: () => void reload().catch(() => {}),
    remove,
    removing,
    run,
    /** What each switch shows. */
    on,
    flip,
  };
}
