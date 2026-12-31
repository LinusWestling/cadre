import { APP_NAME, type RemoteProviderId, type RemoteStatus } from '@aieditor/shared';
import { useState } from 'react';
import { useAction } from '../../api/action.ts';
import { Icon } from '../../design/Icon.tsx';
import { ConfirmModal } from '../../design/Modal.tsx';
import { useConnect, useDevices, useRemoteStatus } from '../../domains/remote/data.ts';
import { useApp } from '../../state/app.tsx';
import { Subscription } from './ConnectSettings.tsx';
import { connectBlocked, type PairMethod, providerNames, savedStart, switchesFrom } from './logic.ts';
import { PairPanel } from './PairPanel.tsx';
import { BackButton, RemoteSetup } from './RemoteSetup.tsx';
import './remote.css';

/**
 * Pair phone: pick how it reaches this computer, scan, compare the words. What a method still needs on this computer
 * shows up between the first two, and only then.
 */
export function PairPhone({ onDone }: { onDone: () => void }) {
  const { api } = useApp();
  const status = useRemoteStatus();
  const devices = useDevices();
  const connect = useConnect();
  const [method, setMethod] = useState<PairMethod | null>(null);
  const [replace, setReplace] = useState<{ from: RemoteProviderId; to: RemoteProviderId } | null>(null);

  const [startOwn, starting] = useAction(async (to: RemoteProviderId) => {
    setReplace(null);
    const [now, found, settings] = await Promise.all([
      api.call('remote.status', {}),
      api.call('remote.providers', {}),
      api.call('settings.get', {}),
    ]);
    const params = savedStart(to, now, found, settings.remote);
    if (params) await api.call('remote.enable', params);
    setMethod(to);
  });
  const [startRelay, turningOn] = useAction(async () => {
    if (connect.data?.state !== 'on') {
      await api.call('connect.turnOn', {});
      connect.reload();
    }
    setMethod('connect');
  });
  const pick = (to: RemoteProviderId) => {
    const from = switchesFrom(status, to, devices.list);
    if (from) setReplace({ from, to });
    else void startOwn(to);
  };

  const back = () => setMethod(null);
  const busy = starting || turningOn;

  if (method === 'connect' && connect.data?.needsPlan)
    return (
      <div className="stack rsetup">
        <Subscription />
        <BackButton onClick={back} />
      </div>
    );
  if (method === 'connect')
    return <PairPanel route="connect" state={connect.data?.pairing} onBack={back} onDone={onDone} />;
  if (method && status.provider === method && status.state === 'on')
    return <PairPanel route="direct" onBack={back} onDone={onDone} />;
  if (method) return <RemoteSetup provider={method} onBack={back} />;

  const blocked = connectBlocked(connect.data);
  return (
    <div className="stack rmethods" data-testid="pair-methods" aria-busy={busy}>
      {connect.data && (
        <Method
          name={`${APP_NAME} Connect`}
          note={turningOn ? 'Turning on…' : (blocked ?? 'Easiest. Works from anywhere.')}
          disabled={busy || !!blocked}
          onClick={() => void startRelay()}
          testId="pair-connect"
        />
      )}
      <Method
        name="Tailscale"
        note={on(status, 'tailscale') ?? 'Your private network'}
        disabled={busy}
        onClick={() => pick('tailscale')}
        testId="pair-tailscale"
      />
      <Method
        name="Cloudflare"
        note={on(status, 'cloudflare') ?? 'Your own domain'}
        disabled={busy}
        onClick={() => pick('cloudflare')}
        testId="pair-cloudflare"
      />
      {replace && (
        <ConfirmModal
          title={`Switch to ${providerNames[replace.to]}?`}
          body={`Phones paired over ${providerNames[replace.from]} lose access until you pair them again.`}
          glyph="phone"
          confirmLabel="Switch"
          onConfirm={() => void startOwn(replace.to)}
          onCancel={() => setReplace(null)}
          testId="pair-switch"
        />
      )}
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
