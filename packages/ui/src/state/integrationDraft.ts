import { useSyncExternalStore } from 'react';

/** A one-shot navigation request, kept until the desktop Agent tab is visible and can open it. */
export interface IntegrationDraftRequest {
  service: string | undefined;
  prompt: string;
}

let waiting: IntegrationDraftRequest | undefined;
const listeners = new Set<() => void>();

function set(next: IntegrationDraftRequest | undefined): void {
  waiting = next;
  for (const listener of listeners) listener();
}

export const integrationDraftRequests = {
  request: (next: IntegrationDraftRequest) => set(next),
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  snapshot: () => waiting,
  take(request: IntegrationDraftRequest): boolean {
    if (request !== waiting) return false;
    set(undefined);
    return true;
  },
};

export function useIntegrationDraftRequest(): IntegrationDraftRequest | undefined {
  const { subscribe, snapshot } = integrationDraftRequests;
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/** Onboarding completion can arrive before or after the pending setup opens. Both should lead to setup. */
export function onboardingDraftNeeded(
  finished: boolean,
  setupActive: boolean,
  setupWaiting: boolean,
): boolean {
  return finished && !setupActive && !setupWaiting;
}
