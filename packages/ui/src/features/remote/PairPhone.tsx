import { APP_NAME, type ConnectStatus, type RemoteProviderId, SUBSCRIPTION_DEVICES } from '@aieditor/shared';
import { useRef, useState } from 'react';
import { useAction } from '../../api/action.ts';
import { SettingsGroup, SettingsRow } from '../../design/layout.tsx';
import { ConfirmModal } from '../../design/Modal.tsx';
import { useSubscription } from '../../domains/account/data.ts';
import { ReplaceDevice } from '../../domains/account/ReplaceDevice.tsx';
import { pairStep } from '../../domains/account/subscriptionLogic.ts';
import { useConnect, useRemoteStatus } from '../../domains/remote/data.ts';
import { useApp } from '../../state/app.tsx';
import { Subscription } from './ConnectSettings.tsx';
import { connectBlocked, needsAccount, type PairMethod, providerNames, startProvider } from './logic.ts';
import { PairPanel } from './PairPanel.tsx';
import { PairSubscribe } from './PairSubscribe.tsx';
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

  const subscription = useSubscription();
  /** Connect lets a phone through only with a subscription. */
  const [gate, setGate] = useState(false);
  const step = gate ? pairStep(subscription.sub, subscription.status) : 'go';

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
    setGate(await needsAccount(api));
    setMethod('connect');
  });

  const back = () => {
    setMethod(null);
    setGate(false);
  };
  const busy = starting || turningOn;

  if (method === 'connect' && step === 'go')
    return <PairConnect status={connect.data} onBack={back} onDone={onDone} />;
  if (method && status.provider === method && status.state === 'on')
    return <PairPanel route="direct" onBack={back} onDone={onDone} />;
  if (method && method !== 'connect') return <RemoteSetup provider={method} onBack={back} />;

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
      {method === 'connect' && step !== 'go' && (
        <PairSubscribe step={step} here={subscription} onOther={back} onClose={back} />
      )}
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
      {status?.needsPlan && status.needs !== 'account' && <Subscription needed />}
      <PairPanel route="connect" state={status?.pairing} onBack={onBack} onDone={onDone} />
      <NewPhone />
    </div>
  );
}

/** The phone that was just paired is a fourth device: which one goes? Asked once. Afterwards Settings says it. */
function NewPhone() {
  const { sub } = useSubscription();
  /** The ones that waited before this one came, or that somebody was asked about. */
  const before = useRef<Set<string>>(undefined);
  const [, asked] = useState(0);
  if (!sub) return null;
  before.current ??= new Set(sub.waiting.map(({ deviceId }) => deviceId));
  const phone = sub.place ? sub.waiting.find(({ deviceId }) => !before.current?.has(deviceId)) : undefined;
  if (!phone || sub.devices.length < SUBSCRIPTION_DEVICES) return null;
  return (
    <ReplaceDevice
      key={phone.deviceId}
      sub={sub}
      phone={phone}
      onClose={() => {
        before.current?.add(phone.deviceId);
        asked((n) => n + 1);
      }}
    />
  );
}
