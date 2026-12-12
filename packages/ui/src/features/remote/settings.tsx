import type { RemoteProviderId } from '@aieditor/shared';
import { useState } from 'react';
import { Icon } from '../../design/Icon.tsx';
import { overlays, useOverlays } from '../../state/overlays.ts';
import { PairPanel } from './PairPanel.tsx';
import { RemoteSettings as RemoteSettingsBody } from './RemoteSettings.tsx';
import { RemoteSetup } from './RemoteSetup.tsx';
import './remote.css';

/**
 * Contract with W7's Settings page: st-remote + st-revoke body only (no side nav, no page title).
 * Setup and pairing open in place, with a Back link.
 */
export function RemoteSettings() {
  const [setupOpen, setSetupOpen] = useState(false);
  const { pairing } = useOverlays();
  const [setupProvider, setSetupProvider] = useState<RemoteProviderId>();
  const setup = (provider?: RemoteProviderId) => {
    setSetupProvider(provider);
    setSetupOpen(true);
  };
  if (!setupOpen && !pairing) return <RemoteSettingsBody onPair={overlays.openPairing} onSetup={setup} />;
  const back = () => {
    setSetupOpen(false);
    overlays.closePairing();
  };
  return (
    <div className="stack rsub">
      <button type="button" className="btn sm ghost rback" onClick={back}>
        <Icon name="cl" size="s" />
        {pairing ? 'Pair your phone' : 'Remote access'}
      </button>
      {pairing ? (
        <PairPanel />
      ) : (
        <RemoteSetup
          initialProvider={setupProvider}
          onDone={back}
          onSkip={back}
          onPair={overlays.openPairing}
        />
      )}
    </div>
  );
}
