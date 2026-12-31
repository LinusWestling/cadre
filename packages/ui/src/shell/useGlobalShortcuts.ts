import { useEffect } from 'react';
import { useApp } from '../state/app.tsx';
import { overlays } from '../state/overlays.ts';
import { requestNewSession } from '../state/reviewLink.ts';

/** Shortcuts that work on every screen: ⌘, settings and ⌘N new session. `setup`: no sessions before the first run ends. */
export function useGlobalShortcuts(setup: boolean): void {
  const { setTab } = useApp();
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (!e.metaKey && !e.ctrlKey) return;
      if (e.key === ',') {
        e.preventDefault();
        e.stopPropagation();
        overlays.openSettings();
      } else if (e.key.toLowerCase() === 'n' && !e.shiftKey) {
        e.preventDefault();
        if (setup) return;
        overlays.closeSettings();
        requestNewSession();
        setTab('agent');
      }
    };
    window.addEventListener('keydown', on, true);
    return () => window.removeEventListener('keydown', on, true);
  }, [setTab, setup]);
}
