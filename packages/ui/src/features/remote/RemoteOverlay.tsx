import type { RemoteProviderId } from '@aieditor/shared';
import { useEffect, useState } from 'react';
import { IconButton } from '../../design/controls.tsx';
import { Modal } from '../../design/Modal.tsx';
import { providerNames } from './logic.ts';
import { PairPhone } from './PairPhone.tsx';
import { RemoteSettings } from './RemoteSettings.tsx';
import { RemoteSetup } from './RemoteSetup.tsx';
import './remote.css';

type RemoteView = 'settings' | 'pair' | RemoteProviderId;
const EVT = 'remote:open';

/** Open the remote overlay from anywhere (the top bar's pill). */
export function openRemote(): void {
  window.dispatchEvent(new CustomEvent(EVT));
}

/** Remote & devices over the current screen. Mounted once in the shell. */
export function RemoteOverlay() {
  const [view, setView] = useState<RemoteView | null>(null);
  const settings = () => setView('settings');
  useEffect(() => {
    const open = () => setView('settings');
    window.addEventListener(EVT, open);
    return () => window.removeEventListener(EVT, open);
  }, []);
  if (!view) return null;
  const title =
    view === 'settings' ? 'Remote & devices' : view === 'pair' ? 'Pair phone' : providerNames[view];
  return (
    <Modal
      title={
        <>
          {view !== 'settings' && (
            <IconButton icon="cl" label="Back to Remote & devices" size="s" ghost onClick={settings} />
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
      {view === 'settings' ? (
        <RemoteSettings onPair={() => setView('pair')} onSetup={setView} />
      ) : view === 'pair' ? (
        <PairPhone onDone={settings} />
      ) : (
        <RemoteSetup provider={view} onBack={settings} />
      )}
    </Modal>
  );
}
