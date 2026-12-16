import { type AgentBackendInfo, PROVIDERS, type ProviderId } from '@aieditor/shared';
import { useCallback } from 'react';
import { useAction } from '../../api/action.ts';
import { useApp } from '../../state/app.tsx';
import { runInTerminal } from '../../state/terminalLink.ts';

/** The provider's own CLI login, plus the explicit confirmation that resumes every waiting session. */
export function useLogin(provider: ProviderId, info: AgentBackendInfo | undefined, cwd?: string) {
  const { api, repo } = useApp();
  const command = info?.loginCommand;
  const logIn = useCallback(() => {
    if (!command || api.role !== 'desktop') return false;
    return runInTerminal(command, cwd ?? repo?.path ?? '', `${PROVIDERS[provider].label} sign-in`);
  }, [api.role, command, cwd, provider, repo?.path]);
  const [loginDone, busy] = useAction(() => api.call('hub.loginDone', { provider }));
  return { command, logIn, loginDone, busy };
}
