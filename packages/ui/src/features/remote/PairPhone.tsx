import { APP_NAME, type ConnectStatus, type RemoteProviderId, type RemoteStatus } from '@aieditor/shared';
import { useState } from 'react';
import { useAction } from '../../api/action.ts';
import { Icon } from '../../design/Icon.tsx';
import { ConfirmModal } from '../../design/Modal.tsx';
import { useConnect, useRemoteStatus } from '../../domains/remote/data.ts';
import { useApp } from '../../state/app.tsx';
import { Subscription } from './ConnectSettings.tsx';
import { connectBlocked, type PairMethod, providerNames, startProvider } from './logic.ts';
import { PairPanel } from './PairPanel.tsx';
import { RemoteSetup } from './RemoteSetup.tsx';
import './remote.css';

/**
 * Pair phone: pick how it reaches this computer, scan, compare the words. What a method still needs on this computer
 * shows up between the first two, and only then.
 */
export function PairPhone({ onDone }: { onDone: () => void }) {
  const { api } = useApp();
  const status = useRemoteStatus();
  const connect = useConnect();
  const [method, setMethod] = useState<PairMethod | null>(null);
  const [replace, setReplace] = useState<{ from: RemoteProviderId; to: RemoteProviderId } | null>(null);

  const [startOwn, starting] = useAction(async (to: RemoteProviderId, confirmed?: boolean) => {
    setReplace(null);
    const from = await startProvider(api, to, !!confirmed);
    if (from) setReplace({ from, to });
    else setMethod(to);
  });
  const [startRelay, turningOn] = useAction(async () => {
    if (connect.data?.state !== 'on') {
      await api.call('connect.turnOn', {});
      connect.reload();
    }
    setMethod('connect');
  });

  const back = () => setMethod(null);
  const busy = starting || turningOn;

  if (method === 'connect') return <PairConnect status={connect.data} onBack={back} onDone={onDone} />;
  if (method && status.provider === method && status.state === 'on')
    return <PairPanel route="direct" onBack={back} onDone={onDone} />;
  if (method) return <RemoteSetup provider={method} onBack={back} />;

  const blocked = connectBlocked(connect.data);
  return (
    <div className="stack rmethods" data-testid="pair-methods" aria-busy={busy}>
      {connect.data && (
        <Method
          name={`${APP_NAME} Connect`}
          note={turningOn ? 'Turning on…' : (blocked ?? 'Pair with one QR. Works from anywhere.')}
          disabled={busy || !!blocked}
          onClick={() => void startRelay()}
          testId="pair-connect"
        />
      )}
      <Method
        name="Tailscale"
        note={on(status, 'tailscale') ?? 'Your private network'}
        disabled={busy}
        onClick={() => void startOwn('tailscale')}
        testId="pair-tailscale"
      />
      <Method
        name="Cloudflare"
        note={on(status, 'cloudflare') ?? 'Your own domain'}
        disabled={busy}
        onClick={() => void startOwn('cloudflare')}
        testId="pair-cloudflare"
      />
      {replace && (
        <ConfirmModal
          title={`Switch to ${providerNames[replace.to]}?`}
          body={`Phones paired over ${providerNames[replace.from]} lose access until you pair them again.`}
          glyph="phone"
          confirmLabel="Switch"
          onConfirm={() => void startOwn(replace.to, true)}
          onCancel={() => setReplace(null)}
          testId="pair-switch"
        />
      )}
    </div>
  );
}

/**
 * The code stays when Connect asks for a subscription: pairing needs none, and the phone that scans it can buy one.
 * Closing the panel would end the pairing that the purchase is for.
 */
export function PairConnect({
  status,
  onBack,
  onDone,
}: {
  status: ConnectStatus | null;
  onBack: () => void;
  onDone: () => void;
}) {
  return (
    <div className="stack rsetup">
      {status?.needsPlan && <Subscription needed />}
      <PairPanel route="connect" state={status?.pairing} onBack={onBack} onDone={onDone} />
    </div>
  );
}

const on = (status: RemoteStatus, id: RemoteProviderId) =>
  status.provider === id && status.state === 'on' ? 'On' : undefined;

function Method({
  name,
  note,
  disabled,
  onClick,
  testId,
}: {
  name: string;
  note: string;
  disabled: boolean;
  onClick: () => void;
  testId: string;
}) {
  return (
    <button
      type="button"
      className="choice rmethod"
      disabled={disabled}
      onClick={onClick}
      data-testid={testId}
    >
      <span className="choice-txt">
        <span className="choice-lbl">{name}</span>
        <span className="choice-desc">{note}</span>
      </span>
      <Icon name="cr" size="s" />
    </button>
  );
}
