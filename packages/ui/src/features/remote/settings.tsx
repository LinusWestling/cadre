import type { RemoteProviderId } from '@aieditor/shared';
import { useState } from 'react';
import { PanelHeader } from '../../design/layout.tsx';
import { overlays, useOverlays } from '../../state/overlays.ts';
import { PairPhone } from './PairPhone.tsx';
import { RemoteSettings as RemoteSettingsBody } from './RemoteSettings.tsx';
import { RemoteSetup } from './RemoteSetup.tsx';
import './remote.css';

/** The Settings page's Remote & devices body. Setup and pairing open in place, with a way back. */
export function RemoteSettings() {
  const { pairing } = useOverlays();
  const [setup, setSetup] = useState<RemoteProviderId | null>(null);
  if (pairing)
    return (
      <div className="stack rsub">
        <PanelHeader title="Pair phone" onBack={overlays.closePairing} />
        <PairPhone onDone={overlays.closePairing} />
      </div>
    );
  if (setup) return <RemoteSetup provider={setup} onBack={() => setSetup(null)} />;
  return <RemoteSettingsBody onPair={overlays.openPairing} onSetup={setSetup} />;
}
