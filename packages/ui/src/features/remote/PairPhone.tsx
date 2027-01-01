import { APP_NAME, type ConnectStatus, type RemoteProviderId } from '@aieditor/shared';
import { useState } from 'react';
import { useAction } from '../../api/action.ts';
import { SettingsGroup, SettingsRow } from '../../design/layout.tsx';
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
    <div data-testid="pair-methods" aria-busy={busy}>
      <SettingsGroup title="Connection method">
        {connect.data && (
          <SettingsRow label={`${APP_NAME} Connect`} hint={blocked ?? 'Managed relay'}>
            <button
              type="button"
              className="btn sm pri"
              disabled={busy || !!blocked}
              onClick={() => void startRelay()}
              data-testid="pair-connect"
              aria-label={`Select ${APP_NAME} Connect`}
            >
              {turningOn ? 'Starting…' : 'Select'}
            </button>
          </SettingsRow>
        )}
        {(['tailscale', 'cloudflare'] as const).map((provider) => (
          <SettingsRow
            key={provider}
            label={providerNames[provider]}
            hint={provider === 'tailscale' ? 'Private network' : 'Your own domain'}
          >
            <button
              type="button"
              className="btn sm"
              disabled={busy}
              onClick={() => void startOwn(provider)}
              data-testid={`pair-${provider}`}
              aria-label={`Select ${providerNames[provider]}`}
            >
              Select
            </button>
          </SettingsRow>
        ))}
      </SettingsGroup>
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
