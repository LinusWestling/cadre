import { type AutomationRun, automationRequest } from '@aieditor/shared';

export function prepareDraft(run: AutomationRun) {
  const { job } = run;
  return {
    name: job.name,
    preset: { provider: job.provider, backend: job.backend, model: job.model, effort: job.effort },
    mode: job.mode,
    repoId: job.repoId,
    key: 'automation:' + run.id,
    ...automationRequest(run),
  };
}

// The composer can unmount while session.create is still waiting for a worktree.
const sending = new Set<string>();
export const runSending = (key: string) => sending.has(key);
export async function sendRunDraft(key: string, send: () => Promise<boolean>) {
  if (sending.has(key)) return false;
  sending.add(key);
  try {
    return await send();
  } finally {
    sending.delete(key);
  }
}
