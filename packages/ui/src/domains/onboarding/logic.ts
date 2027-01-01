import { type AgentBackendInfo, type BackendId, type ProviderId, STARTER_TOUR } from '@aieditor/shared';
import { NO_LOGIN_CHECK } from '../agents/connectLogic.ts';
import { backendReady } from '../agents/providerStatus.ts';

/** Strict readiness applies to both the setup badge and desktop draft. Other entry points may try an unconfirmed CLI. */
export function setupReady(info?: AgentBackendInfo): boolean {
  if (!info || info.error || !backendReady(info).ok) return false;
  const { status } = info.login;
  return status === 'signed-in' || (status === 'unknown' && NO_LOGIN_CHECK.has(info.backend));
}

export function readyForProvider(
  agents: readonly AgentBackendInfo[],
  provider: ProviderId,
  preferred?: BackendId,
) {
  const ready = agents.filter((a) => a.provider === provider && setupReady(a));
  return ready.find((a) => a.backend === preferred) ?? ready[0];
}

export const STARTER_TASK = {
  label: 'Explain this project',
  text: STARTER_TOUR,
};

export function firstTaskResult(state: string, assistantReplied: boolean, files: number, readOnly: boolean) {
  if ((state !== 'idle' && state !== 'done') || !assistantReplied) return null;
  if (files > 0)
    return readOnly ? 'The task asked for no edits, but files changed.' : 'Your task changed files.';
  return readOnly ? 'First reply received. No file edits were reported.' : 'First reply received.';
}
