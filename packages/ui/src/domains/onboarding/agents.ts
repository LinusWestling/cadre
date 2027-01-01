import {
  type AgentBackendInfo,
  type BackendId,
  HARNESSES,
  PROVIDERS,
  type ProviderId,
} from '@aieditor/shared';
import type { CommandResult } from '../agents/useConnect.ts';
import { setupReady } from './logic.ts';

const featured: readonly ProviderId[] = ['codex', 'claude', 'gemini'];
export const moreProviders = (Object.keys(PROVIDERS) as ProviderId[]).filter((id) => !featured.includes(id));
export const setupProviders = [...featured, ...moreProviders];

export type SetupMethod = 'API' | 'Subscription';
export type SetupTarget = { backend: BackendId; provider: ProviderId; method: SetupMethod };
export type SetupPhase = 'install' | 'sign-in' | 'key';
export type SetupAttempt = { target: SetupTarget; phase: SetupPhase; failed?: boolean };

export function setupTargets(provider: ProviderId, enabled: (backend: BackendId) => boolean) {
  const backends = PROVIDERS[provider].backends.filter(enabled);
  // A dedicated subscription harness takes priority over a harness that also takes a key.
  const subscription =
    backends.find((id) => HARNESSES[id].login && !HARNESSES[id].apiKey) ??
    backends.find((id) => HARNESSES[id].login);
  const api = backends.find((id) => HARNESSES[id].apiKey);
  const result: SetupTarget[] = [];
  if (api) result.push({ provider, backend: api, method: 'API' });
  if (subscription) result.push({ provider, backend: subscription, method: 'Subscription' });
  return result;
}

export function setupAgentReady(info: AgentBackendInfo, connected: ReadonlySet<BackendId>) {
  return (
    info.installed &&
    !info.error &&
    (info.login.status === 'signed-in' ||
      !!info.savedKey ||
      (info.login.status === 'unknown' && connected.has(info.backend)))
  );
}

export function setupRow(
  agents: readonly AgentBackendInfo[] | undefined,
  targets: readonly SetupTarget[],
  choosing: boolean,
  preferred?: BackendId,
  connected: ReadonlySet<BackendId> = new Set(),
) {
  const available = agents?.filter((info) => targets.some((target) => target.backend === info.backend)) ?? [];
  const ready = available.filter((info) => setupAgentReady(info, connected));
  const best = ready.find((info) => info.backend === preferred) ?? ready[0];
  const installed = available.some((info) => info.installed);
  return {
    installed,
    ready: best,
    action:
      !agents || !targets.length ? 'none' : best ? 'ready' : installed || choosing ? 'methods' : 'install',
    method:
      best?.login.method === 'api-key' || (best?.savedKey && !best.login.method)
        ? 'API'
        : best?.login.method
          ? 'Subscription'
          : targets.some((target) => target.backend === best?.backend && target.method === 'Subscription')
            ? 'Subscription'
            : 'API',
  } as const;
}

export function nextSetupAgent(ready: readonly AgentBackendInfo[], last: BackendId | undefined) {
  return ready.find((info) => info.backend === last) ?? ready[0];
}

export function connectSetupTarget(
  target: SetupTarget,
  info: AgentBackendInfo | undefined,
  commands: {
    install: (target: SetupTarget, done: CommandResult) => void;
    signIn: (info: AgentBackendInfo, done: CommandResult) => void;
  },
  current: () => boolean,
  update: (phase: SetupPhase, failed?: boolean) => void,
  done: (backend: BackendId) => void,
) {
  const authenticate = (installed: AgentBackendInfo) => {
    if (target.method === 'API') {
      update('key');
      return;
    }
    update('sign-in');
    commands.signIn(installed, (verified) => {
      if (!current()) return;
      if (setupReady(verified)) done(target.backend);
      else update('sign-in', true);
    });
  };
  if (info?.installed) authenticate(info);
  else {
    update('install');
    commands.install(target, (installed) => {
      if (!current()) return;
      if (installed?.installed) authenticate(installed);
      else update('install', true);
    });
  }
}
