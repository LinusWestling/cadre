import { useSyncExternalStore } from 'react';

/** Which full-window page or overlay the shell shows besides the three tabs. W7 owns it. */
import { type SettingsSection, settingsSection, settingsUrl } from '../domains/settings/sections.ts';

export interface Overlays {
  settings: SettingsSection | null;
  pairing: boolean;
  palette: boolean;
  quit: boolean;
  update: boolean;
  /** Onboarding opened again from Settings (the first run shows it on its own). */
  onboarding: boolean;
}

let state: Overlays = {
  settings: typeof window === 'undefined' ? null : settingsSection(window.location.search),
  pairing: false,
  palette: false,
  quit: false,
  update: false,
  onboarding: false,
};
const subs = new Set<() => void>();

function set(patch: Partial<Overlays>): void {
  state = { ...state, ...patch };
  for (const cb of subs) cb();
}

function showSettings(section: SettingsSection | null, pairing = false) {
  const url = settingsUrl(new URL(window.location.href), section);
  if (url.href !== window.location.href) window.history.pushState(null, '', url);
  set({ settings: section, pairing, palette: false });
}

if (typeof window !== 'undefined') {
  window.addEventListener('popstate', () => {
    set({ settings: settingsSection(window.location.search), pairing: false });
  });
}

export const overlays = {
  openSettings: (page: SettingsSection = 'agents') => showSettings(page),
  openPairing: () => showSettings('remote', true),
  closePairing: () => set({ pairing: false }),
  closeSettings: () => showSettings(null),
  setPalette: (open: boolean) => set({ palette: open }),
  setQuit: (open: boolean) => set({ quit: open, palette: false }),
  openOnboarding: () => {
    showSettings(null);
    set({ onboarding: true });
  },
  closeOnboarding: () => set({ onboarding: false }),
  setUpdate: (open: boolean) => set({ update: open }),
};

export function useOverlays(): Overlays {
  return useSyncExternalStore(
    (cb) => {
      subs.add(cb);
      return () => {
        subs.delete(cb);
      };
    },
    () => state,
  );
}

/** Other features listen for these (document in handover): palette and menu actions that need a tab's own UI. */
export type AppCommand =
  | { id: 'session.new' }
  | { id: 'session.select'; sessionId: string }
  | { id: 'git.merge' }
  | { id: 'usage.open' }
  | { id: 'file.open'; path: string };

export const runCommand = (cmd: AppCommand): void => {
  window.dispatchEvent(new CustomEvent('app:command', { detail: cmd }));
};
