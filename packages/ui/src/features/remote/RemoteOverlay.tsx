import { useEffect, useState } from 'react';
import { IconButton } from '../../design/controls.tsx';
import { Modal } from '../../design/Modal.tsx';
import { PairPhone } from './PairPhone.tsx';
import { Phones } from './Phones.tsx';
import './remote.css';

const EVT = 'remote:open';

/** Open the remote overlay from anywhere (the top bar's pill). */
export function openRemote(): void {
  window.dispatchEvent(new CustomEvent(EVT));
}

/** Phone status over the current screen. Connection management lives in Settings. */
export function RemoteOverlay() {
  const [view, setView] = useState<'phones' | 'pair' | null>(null);
  useEffect(() => {
    const open = () => setView('phones');
    window.addEventListener(EVT, open);
    return () => window.removeEventListener(EVT, open);
  }, []);
  if (!view) return null;
  const close = () => setView(null);
  const phones = () => setView('phones');
  if (view === 'phones') return <Phones onPair={() => setView('pair')} onClose={close} />;
  return (
    <Modal
      title="Pair phone"
      lead={<IconButton icon="cl" label="Back to Phones" size="s" ghost onClick={phones} />}
      size="xl"
      className="rmodal"
      closeButton
      onClose={close}
      testId="remote-overlay"
    >
      <PairPhone onDone={phones} />
    </Modal>
  );
}
