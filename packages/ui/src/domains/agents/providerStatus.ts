import type { AgentBackendInfo, ProviderId, Settings } from '@aieditor/shared';

/** Best backend of a provider for a new session, and a one-line status for its card. */
export function providerStatus(
  p: ProviderId,
  agents: AgentBackendInfo[] | null,
  settings?: Pick<Settings, 'backends'>,
) {
  const mine = (agents ?? []).filter(
    (a) => a.provider === p && settings?.backends[a.backend]?.enabled !== false,
  );
  const ready =
    mine.find((a) => a.installed && a.login.status === 'signed-in') ??
    mine.find((a) => a.installed && a.login.status !== 'signed-out');
  const any = mine.find((a) => a.installed);
  if (!agents) return { backend: undefined, line: 'checking…', ok: false };
  if (ready) {
    const kind =
      ready.backend === 'claude-native'
        ? 'native'
        : ready.backend === 'gemini-cli-acp'
          ? 'Gemini CLI'
          : 'ACP';
    const plan =
      ready.login.plan ?? (ready.login.method === 'api-key' ? 'API key' : (ready.login.method ?? ''));
    return {
      backend: ready.backend,
      line: [kind, plan].filter(Boolean).join(' · '),
      ok: true,
      mock: ready.mock,
    };
  }
  // Installed but signed out: it can't start a session until the user signs in (same rule as onboarding).
  if (any) return { backend: any.backend, line: 'not signed in', ok: false, signedOut: true, mock: any.mock };
  if (!mine.length) return { backend: undefined, line: 'not available yet', ok: false };
  return { backend: undefined, line: 'not installed', ok: false };
}

/** The model menu's harnesses: those that can start a session, and the one in use. */
export function pickableProviders(
  providers: ProviderId[],
  current: ProviderId,
  agents: AgentBackendInfo[] | null,
  settings?: Pick<Settings, 'backends'>,
): ProviderId[] {
  return providers.filter((p) => p === current || providerStatus(p, agents, settings).ok);
}

/**
 * Whether one backend can start a session now: the rule `providerStatus` applies to a provider's best
 * backend, for the backend that is actually sent (a remembered one may be signed out while another backend
 * of the same provider is signed in).
 */
export function backendReady(info: Pick<AgentBackendInfo, 'installed' | 'login'> | undefined): {
  ok: boolean;
  signedOut: boolean;
} {
  const signedOut = !!info?.installed && info.login.status === 'signed-out';
  return { ok: !!info?.installed && !signedOut, signedOut };
}
