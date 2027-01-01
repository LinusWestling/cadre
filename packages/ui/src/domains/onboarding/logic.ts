import {
  type AgentBackendInfo,
  APP_NAME,
  type BackendId,
  type ProviderId,
  type Settings,
  STARTER_TOUR,
} from '@aieditor/shared';
import { NO_LOGIN_CHECK } from '../agents/connectLogic.ts';
import { backendReady } from '../agents/providerStatus.ts';

export const ACCOUNT_OPTIONS = [
  { id: 'claude-native', label: 'Claude subscription' },
  { id: 'codex-acp', label: 'ChatGPT account' },
  { id: 'antigravity-acp', label: 'Google account' },
  { id: 'kimi-acp', label: 'Kimi account' },
  { id: 'minimax-acp', label: 'MiniMax account' },
  { id: 'grok-acp', label: 'Grok account' },
  { id: 'muse-acp', label: 'Meta account · Muse Code' },
  { id: 'copilot-acp', label: 'GitHub account' },
  { id: 'mistral-acp', label: 'Mistral account' },
  { id: 'claude-acp', label: 'Anthropic API credit' },
  { id: 'gemini-cli-acp', label: 'Gemini API credit' },
] as const satisfies readonly { id: BackendId; label: string }[];

export const ACCOUNT_NOTE = `Agents use their own accounts or API credit. ${APP_NAME} does not include model access.`;

export function needsSetup(desktop: boolean, onboarded: boolean | undefined, hasRepo: boolean) {
  return desktop && (onboarded === false || (onboarded === undefined && !hasRepo));
}

/**
 * Where setup stands with the unanswered crash report question. Without a connection it is not asked, so that
 * the recovery guidance shows. It waits for the settings, which tell whether this is a first start at all.
 */
export function crashQuestion(unanswered: boolean, connected: boolean, settingsLoaded: boolean) {
  if (!unanswered || !connected) return null;
  return settingsLoaded ? 'ask' : 'wait';
}

/** Strict readiness applies to both the setup badge and desktop draft. Other entry points may try an unconfirmed CLI. */
export function setupReady(info?: AgentBackendInfo): boolean {
  if (!info || info.error || !backendReady(info).ok) return false;
  const { status } = info.login;
  return status === 'signed-in' || (status === 'unknown' && NO_LOGIN_CHECK.has(info.backend));
}

/** The account the manual fallback sets up: the saved one while its backend is enabled, else the first enabled. */
export function setupFallback(
  account: BackendId | '',
  settings: Pick<Settings, 'backends'> | undefined,
): BackendId | undefined {
  const enabled = (id: BackendId) => settings?.backends[id]?.enabled !== false;
  if (account && enabled(account)) return account;
  return ACCOUNT_OPTIONS.find(({ id }) => enabled(id))?.id;
}

export function readyForProvider(
  agents: readonly AgentBackendInfo[],
  provider: ProviderId,
  preferred?: BackendId,
) {
  const ready = agents.filter((a) => a.provider === provider && setupReady(a));
  return ready.find((a) => a.backend === preferred) ?? ready[0];
}

export function recommendAgent(
  agents: readonly AgentBackendInfo[],
  settings: Pick<Settings, 'defaultProvider' | 'backends'> | undefined,
  last: ProviderId | undefined,
  account?: BackendId,
) {
  const list = agents.filter((a) => settings?.backends[a.backend]?.enabled !== false);
  if (account) return list.find((a) => a.backend === account);
  const ready = list.filter(setupReady);
  return (
    ready.find((a) => a.provider === settings?.defaultProvider) ??
    ready.find((a) => a.provider === last) ??
    ready[0] ??
    list.find((a) => a.installed && a.provider === settings?.defaultProvider) ??
    list.find((a) => a.installed) ??
    list.find((a) => a.backend === 'claude-native') ??
    list[0]
  );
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
