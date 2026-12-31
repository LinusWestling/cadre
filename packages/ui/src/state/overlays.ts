import { useSyncExternalStore } from 'react';

/** Which full-window page or overlay the shell shows besides the three tabs. */
import { type SettingsSection, settingsSection, settingsUrl } from './settingsSections.ts';

export interface Overlays {
  settings: SettingsSection | null;
  /** Open the prompts disclosure on arrival from the Agents or Help shortcut. */
  expandPrompts: boolean;
  integrationDetail: string | null;
  pairing: boolean;
  quit: boolean;
  update: boolean;
  /** Onboarding opened again from Settings (the first run shows it on its own). */
  onboarding: boolean;
}

let state: Overlays = {
  settings: typeof window === 'undefined' ? null : settingsSection(window.location.search),
  expandPrompts: false,
  integrationDetail: null,
  pairing: false,
  quit: false,
  update: false,
  onboarding: false,
};
const subs = new Set<() => void>();

function set(patch: Partial<Overlays>): void {
  state = { ...state, ...patch };
  for (const cb of subs) cb();
}

function showSettings(
  section: SettingsSection | null,
  target?: 'pairing' | 'prompts',
  integrationDetail: string | null = null,
) {
  const url = settingsUrl(new URL(window.location.href), section);
  if (url.href !== window.location.href) window.history.pushState(null, '', url);
  set({
    settings: section,
    integrationDetail,
    pairing: target === 'pairing',
    expandPrompts: target === 'prompts',
  });
}

if (typeof window !== 'undefined') {
  window.addEventListener('popstate', () => {
    set({
      settings: settingsSection(window.location.search),
      expandPrompts: false,
      pairing: false,
      integrationDetail: null,
    });
  });
}

export const overlays = {
  openSettings: (page: SettingsSection = 'agents') => showSettings(page),
  openIntegrations: (name?: string) => showSettings('integrations', undefined, name ?? null),
  openPrompts: () => showSettings('knowledge', 'prompts'),
  openPairing: () => showSettings('remote', 'pairing'),
  closePairing: () => set({ pairing: false }),
  closeSettings: () => showSettings(null),
  setQuit: (open: boolean) => set({ quit: open }),
  openOnboarding: () => {
    showSettings(null);
    set({ onboarding: true });
  },
  closeOnboarding: () => set({ onboarding: false }),
  setUpdate: (open: boolean) => set({ update: open }),
};

export const getOverlays = () => state;

export function useOverlays(): Overlays {
  return useSyncExternalStore((cb) => {
    subs.add(cb);
    return () => {
      subs.delete(cb);
    };
  }, getOverlays);
}
