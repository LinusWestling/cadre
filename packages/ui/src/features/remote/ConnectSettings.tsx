import { APP_NAME, type ConnectScope, type PairedDevice } from '@aieditor/shared';
import { type ReactNode, useState } from 'react';
import { useAction } from '../../api/action.ts';
import { Checkbox, Segmented } from '../../design/controls.tsx';
import { Dot } from '../../design/Dot.tsx';
import { Disclosure, SettingsGroup } from '../../design/layout.tsx';
import { ConfirmModal } from '../../design/Modal.tsx';
import { copyText } from '../../domains/CopyButton.tsx';
import { type useConnect, useConnectPlan } from '../../domains/remote/data.ts';
import { checkoutCurrency, connectSummary } from '../../domains/remote/logic.ts';
import { useApp } from '../../state/app.tsx';

/** The managed relay. Pairing a phone turns it on (`PairPhone`); this is its state, recovery and end. */
export function ConnectSettings({ data, error, reload }: ReturnType<typeof useConnect>) {
  const { api } = useApp();
  const [more, setMore] = useState(false);
  const [turnOff, setTurnOff] = useState(false);

  const [off, turningOff] = useAction(async () => {
    await api.call('connect.turnOff', {});
    setTurnOff(false);
    setMore(false);
    reload();
  });
  const [retry, retrying] = useAction(async () => {
    await api.call('connect.retry', {});
    reload();
  });

  if (!data)
    return error ? (
      <SettingsGroup title={`${APP_NAME} Connect`}>
        <Line text={error.message}>
          <button type="button" className="btn sm" onClick={reload}>
            Check again
          </button>
        </Line>
      </SettingsGroup>
    ) : null;

  const move = (
    <Disclosure label="Move Connect from another computer" open={more} onToggle={() => setMore(!more)}>
      <Recover onDone={reload} />
    </Disclosure>
  );
  const summary = connectSummary(data);

  return (
    <SettingsGroup title={`${APP_NAME} Connect`}>
      {data.state === 'off' && move}
      {data.state === 'no-storage' && (
        <Line
          title="This computer cannot keep the keys safe"
          text={`Connect needs the system’s password store. Unlock it, or on Linux install GNOME Keyring or KWallet, then try again. If that does not help, start over and pair your phones again.`}
          warn
        >
          <button type="button" className="btn sm ghost danger" onClick={() => setTurnOff(true)}>
            Start over
          </button>
          <button type="button" className="btn sm" disabled={retrying} onClick={() => void retry()}>
            {retrying ? 'Trying…' : 'Try again'}
          </button>
        </Line>
      )}
      {data.state === 'gone' && (
        <>
          <Line
            title="Connect ended on this computer"
            text="It was moved to another computer or removed. Your phones no longer reach this one. Pair them again here."
            warn
          />
          {move}
        </>
      )}
      {data.state === 'on' && (
        <>
          <Line
            title={
              <span className="row gap-2">
                <Dot tone={summary.tone} />
                {summary.title}
              </span>
            }
            text={summary.text}
          >
            {data.link === 'offline' && !data.needsPlan && (
              <button type="button" className="btn sm" disabled={retrying} onClick={() => void retry()}>
                {retrying ? 'Trying…' : 'Try now'}
              </button>
            )}
          </Line>
          {data.needsPlan && <Subscription />}
          <Disclosure label="Recovery code and turning off" open={more} onToggle={() => setMore(!more)}>
            <div className="stack gap-3">
              <RecoveryCode />
              <Line
                title="Turn Connect off"
                text="Removes the phones paired here and deletes the Connect account."
              >
                <button type="button" className="btn sm ghost danger" onClick={() => setTurnOff(true)}>
                  Turn off
                </button>
              </Line>
            </div>
          </Disclosure>
        </>
      )}
      {turnOff && (
        <ConfirmModal
          title={data.state === 'no-storage' ? 'Start over?' : 'Turn Connect off?'}
          body={
            data.state === 'no-storage'
              ? 'Every phone paired through Connect is removed from this computer. The old Connect account cannot be opened here, so it is not deleted now. It expires by itself when nobody uses it. Your chats stay on this computer.'
              : 'Every phone paired through Connect is removed and the Connect account is deleted. The recovery code stops working. Your chats stay on this computer.'
          }
          glyph="phone"
          glyphTone="bad"
          confirmLabel={
            data.state === 'no-storage'
              ? turningOff
                ? 'Starting over…'
                : 'Start over'
              : turningOff
                ? 'Turning off…'
                : 'Turn off'
          }
          danger
          busy={turningOff}
          onConfirm={() => void off()}
          onCancel={() => setTurnOff(false)}
          testId="connect-off-modal"
        />
      )}
    </SettingsGroup>
  );
}

function Line({
  title,
  text,
  warn,
  children,
}: {
  title?: ReactNode;
  text: string;
  warn?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="settings-row">
      <span className="stack grow">
        {title && <b className={warn ? 'warn-t' : undefined}>{title}</b>}
        <span className="t3 xs">{text}</span>
      </span>
      {children}
    </div>
  );
}

function RecoveryCode() {
  const { api, toast } = useApp();
  // The code goes to the clipboard only. It is never on screen or kept here.
  const [copy, busy] = useAction(async () => {
    if (await copyText(() => api.call('connect.recoveryCode', {}).then((r) => r.code)))
      toast('Recovery code copied. Keep it in a password manager.');
  });
  return (
    <Line
      title="Recovery code"
      text="Moves Connect to a new computer. Anyone who has it can take over Connect, so keep it private."
    >
      <button type="button" className="btn sm" disabled={busy} onClick={() => void copy()}>
        {busy ? 'Copying…' : 'Copy recovery code'}
      </button>
    </Line>
  );
}

function Recover({ onDone }: { onDone: () => void }) {
  const { api, toast } = useApp();
  const [code, setCode] = useState('');
  const [run, busy] = useAction(async () => {
    await api.call('connect.recover', { code: code.trim() });
    setCode('');
    toast('Connect moved to this computer. Pair your phones again.');
    onDone();
  });
  return (
    <form
      className="stack gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) void run();
      }}
    >
      <label className="stack gap-2 sm">
        Paste the recovery code. The other computer loses Connect, and phones need to be paired again.
        <span className="in mono">
          <input
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={code}
            maxLength={200}
            placeholder="Recovery code"
            onChange={(e) => setCode(e.target.value)}
          />
        </span>
      </label>
      <div className="row">
        <button type="submit" className="btn sm" disabled={busy || !code.trim()}>
          {busy ? 'Moving…' : 'Move Connect here'}
        </button>
      </div>
    </form>
  );
}

/** Mounted only while the relay asks for a subscription. */
export function Subscription() {
  const { api } = useApp();
  const plan = useConnectPlan();
  const [open, busy] = useAction(async (choice: 'monthly' | 'annual') => {
    const { url } = await api.call('connect.checkout', {
      plan: choice,
      currency: checkoutCurrency(navigator.language),
    });
    window.open(url, '_blank', 'noopener');
  });
  return (
    <div className="settings-block stack gap-2">
      <span className="sm">
        {plan.data?.access === 'pending'
          ? 'Your payment is being processed. This can take a few minutes.'
          : 'Connect needs a subscription, which pays for the relay. You choose and pay in your browser. Tailscale and Cloudflare work without one.'}
      </span>
      <div className="row">
        <button type="button" className="btn sm pri" disabled={busy} onClick={() => void open('annual')}>
          Annual
        </button>
        <button type="button" className="btn sm" disabled={busy} onClick={() => void open('monthly')}>
          Monthly
        </button>
        <button type="button" className="btn sm ghost" disabled={plan.loading} onClick={plan.reload}>
          {plan.loading ? 'Checking…' : 'I have paid'}
        </button>
      </div>
    </div>
  );
}

/** What one Connect phone may do, under its row in the device list. */
export function ConnectAccessRow({ device }: { device: PairedDevice }) {
  const { api } = useApp();
  const [save, busy] = useAction((change: { access?: ConnectScope; locked?: boolean }) =>
    api.call('devices.setAccess', { deviceId: device.id, ...change }),
  );
  const { connect } = device;
  if (!connect) return null;
  return (
    <div className="settings-row" data-testid="connect-access">
      <span className="stack grow">
        <b>What {device.name} may do</b>
        <span className="t3 xs">
          {connect.access === 'full'
            ? 'The same as a phone on your own network.'
            : 'Read, reply and stop. Everything else is done on this computer.'}
        </span>
      </span>
      <Segmented
        value={connect.access}
        options={[
          { value: 'full', label: 'Full' },
          { value: 'limited', label: 'Limited' },
        ]}
        onChange={(access) => !busy && void save({ access })}
        ariaLabel={`Access for ${device.name}`}
      />
      <span className="row sm">
        <Checkbox
          on={connect.locked}
          label={`Only this computer can change the access of ${device.name}`}
          disabled={busy}
          onChange={(locked) => void save({ locked })}
        />
        Only change it here
      </span>
    </div>
  );
}
