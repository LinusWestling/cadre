import {
  type AgentBackendInfo,
  APP_NAME,
  type BackendId,
  type ProviderId,
  type Settings,
} from '@aieditor/shared';
import { backendReady } from '../agents/providerStatus.ts';

export const ACCOUNT_OPTIONS = [
  { id: 'claude-native', label: 'Claude subscription' },
  { id: 'codex-acp', label: 'ChatGPT account' },
  { id: 'antigravity-acp', label: 'Google account' },
  { id: 'kimi-acp', label: 'Kimi account' },
  { id: 'minimax-acp', label: 'MiniMax account' },
  { id: 'claude-acp', label: 'Anthropic API credit' },
  { id: 'gemini-cli-acp', label: 'Gemini API credit' },
] as const satisfies readonly { id: BackendId; label: string }[];

export const ACCOUNT_NOTE = `Agents use their own accounts or API credit. ${APP_NAME} does not include model access.`;

export function needsSetup(desktop: boolean, onboarded: boolean | undefined, hasRepo: boolean) {
  return desktop && (onboarded === false || (onboarded === undefined && !hasRepo));
}

/** Gemini CLI answers no sign-in check (it reads its API key from the environment): its login stays unknown. */
const NO_LOGIN_CHECK: ReadonlySet<BackendId> = new Set(['gemini-cli-acp']);

/** Strict readiness applies to both the setup badge and desktop draft. Other entry points may try an unconfirmed CLI. */
export function setupReady(info?: AgentBackendInfo): boolean {
  if (!info || !backendReady(info).ok) return false;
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
  text: 'Read this project and give me a short tour. Explain what it does, how it is organized, and where I should start reading. Do not edit files or run commands.',
};

export function firstTaskResult(state: string, assistantReplied: boolean, files: number, readOnly: boolean) {
  if ((state !== 'idle' && state !== 'done') || !assistantReplied) return null;
  if (files > 0)
    return readOnly ? 'The task asked for no edits, but files changed.' : 'Your task changed files.';
  return readOnly ? 'First task complete. No file edits were reported.' : 'First task complete.';
}
