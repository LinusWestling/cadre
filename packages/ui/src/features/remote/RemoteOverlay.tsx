import type { RemoteProviderId } from '@aieditor/shared';
import { useEffect, useState } from 'react';
import { IconButton } from '../../design/controls.tsx';
import { Modal } from '../../design/Modal.tsx';
import { PairPanel } from './PairPanel.tsx';
import { RemoteSettings } from './RemoteSettings.tsx';
import { RemoteSetup } from './RemoteSetup.tsx';
import './remote.css';

export type RemoteView = 'settings' | 'setup' | 'pair';
const EVT = 'remote:open';

/** Open the remote overlay from anywhere (pill, palette, profile menu). */
export function openRemote(view: RemoteView = 'settings'): void {
  window.dispatchEvent(new CustomEvent<RemoteView>(EVT, { detail: view }));
}

/**
 * Desktop host for st-remote / ob-remote / ob-pair until W7's Settings page and onboarding mount
 * `RemoteSettings`, `RemoteSetup` and `PairPanel` themselves. Mounted once in the shell.
 */
export function RemoteOverlay() {
  const [view, setView] = useState<RemoteView | null>(null);
  const [setupProvider, setSetupProvider] = useState<RemoteProviderId>();
  const setup = (provider?: RemoteProviderId) => {
    setSetupProvider(provider);
    setView('setup');
  };
  useEffect(() => {
    const on = (e: Event) => {
      setSetupProvider(undefined);
      setView((e as CustomEvent<RemoteView>).detail);
    };
    window.addEventListener(EVT, on);
    return () => window.removeEventListener(EVT, on);
  }, []);
  if (!view) return null;
  const title = view === 'pair' ? 'Pair your phone' : view === 'setup' ? 'Remote access' : 'Remote & devices';
  return (
    <Modal
      title={
        <>
          {view !== 'settings' && (
            <IconButton icon="cl" label="Back" size="s" ghost onClick={() => setView('settings')} />
          )}
          {title}
        </>
      }
      width={720}
      className="rmodal"
      closeButton
      onClose={() => setView(null)}
      testId="remote-overlay"
    >
      {view === 'settings' && <RemoteSettings onPair={() => setView('pair')} onSetup={setup} />}
      {view === 'setup' && (
        <RemoteSetup
          initialProvider={setupProvider}
          onDone={() => setView('settings')}
          onSkip={() => setView('settings')}
          onPair={() => setView('pair')}
        />
      )}
      {view === 'pair' && <PairPanel />}
    </Modal>
  );
}
