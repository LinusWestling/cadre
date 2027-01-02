import { APP_NAME, type ConnectScope, type PairedDevice } from '@aieditor/shared';
import { useState } from 'react';
import { useAction } from '../../api/action.ts';
import { Checkbox, Segmented } from '../../design/controls.tsx';
import { Dot } from '../../design/Dot.tsx';
import { Disclosure, SettingsGroup, SettingsRow } from '../../design/layout.tsx';
import { ConfirmModal } from '../../design/Modal.tsx';
import { useSubscription } from '../../domains/account/data.ts';
import { SubscriptionRows } from '../../domains/account/SubscriptionRows.tsx';
import { connectRows } from '../../domains/account/subscriptionLogic.ts';
import { copyText } from '../../domains/CopyButton.tsx';
import { type useConnect, useConnectPlan } from '../../domains/remote/data.ts';
import {
  checkoutCurrency,
  connectSummary,
  manageUrl,
  problemText,
  subscriptionText,
  turnOffWarning,
} from '../../domains/remote/logic.ts';
import { useApp } from '../../state/app.tsx';

/** The managed relay. Pairing a phone turns it on (`PairPhone`); this is its state, recovery and end. */
export function ConnectSettings({
  data,
  error,
  reload,
  onPair,
}: ReturnType<typeof useConnect> & { onPair: () => void }) {
  const { api } = useApp();
  const subscription = useSubscription();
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
        <SettingsRow label={<span className="warn-t">{error.message}</span>}>
          <button type="button" className="btn sm" onClick={reload}>
            Retry
          </button>
        </SettingsRow>
      </SettingsGroup>
    ) : null;

  const move = (
    <Disclosure label="Move Connect" open={more} onToggle={() => setMore(!more)}>
      <Recover onDone={reload} />
    </Disclosure>
  );
  const summary = connectSummary(data);

  return (
    <SettingsGroup title={`${APP_NAME} Connect`}>
      {data.state === 'off' && move}
      {data.state === 'no-storage' && (
        <SettingsRow
          label={<span className="warn-t">Password store unavailable</span>}
          hint="Unlock your password store or install GNOME Keyring or KWallet on Linux. Starting over requires pairing again."
        >
          <button type="button" className="btn sm ghost danger" onClick={() => setTurnOff(true)}>
            Start over
          </button>
          <button type="button" className="btn sm" disabled={retrying} onClick={() => void retry()}>
            {retrying ? 'Trying…' : 'Retry'}
          </button>
        </SettingsRow>
      )}
      {data.state === 'gone' && (
        <>
          <SettingsRow
            label={<span className="warn-t">Connect ended</span>}
            hint="Connect was moved or removed. Pair your phones again to reach this computer."
          />
          {move}
        </>
      )}
      {data.state === 'on' && (
        <>
          <SettingsRow
            label={
              <span className="row gap-2">
                <Dot tone={summary.tone} />
                {summary.title}
              </span>
            }
            hint={summary.text}
          >
            {data.link === 'offline' && !data.needsPlan && (
              <button type="button" className="btn sm" disabled={retrying} onClick={() => void retry()}>
                {retrying ? 'Trying…' : 'Retry'}
              </button>
            )}
          </SettingsRow>
          <SubscriptionRows
            rows={connectRows(subscription.sub, data, subscription.status, !!subscription.unopened)}
            here={subscription}
            onFree={onPair}
          />
          {/* Connect sells by itself only where the account does not. */}
          {data.needs !== 'account' && (!subscription.sub || data.needsPlan) && (
            <Subscription key={String(data.needsPlan)} needed={data.needsPlan === true} />
          )}
          <Disclosure label="Recovery code and turning off" open={more} onToggle={() => setMore(!more)}>
            <div className="stack gap-3">
              <RecoveryCode />
              <SettingsRow label="Connect account">
                <button type="button" className="btn sm ghost danger" onClick={() => setTurnOff(true)}>
                  Turn off
                </button>
              </SettingsRow>
            </div>
          </Disclosure>
        </>
      )}
      {turnOff && (
        <TurnOff
          title={data.state === 'no-storage' ? 'Start over?' : 'Turn Connect off?'}
          // Without its keys this computer cannot ask the relay.
          askPlan={data.state === 'on'}
          body={
            data.state === 'no-storage'
              ? 'Paired Connect phones lose access. The old account expires after inactivity. Your chats stay on this computer.'
              : 'Turning off deletes the Connect account, removes its paired phones and invalidates the recovery code. Your chats stay on this computer.'
          }
          confirmLabel={
            data.state === 'no-storage'
              ? turningOff
                ? 'Starting over…'
                : 'Start over'
              : turningOff
                ? 'Turning off…'
                : 'Turn off'
          }
          busy={turningOff}
          onConfirm={() => void off()}
          onCancel={() => setTurnOff(false)}
        />
      )}
    </SettingsGroup>
  );
}

type TurnOffProps = Pick<
  Parameters<typeof ConfirmModal>[0],
  'title' | 'confirmLabel' | 'busy' | 'onConfirm' | 'onCancel'
> & { body: string };

function TurnOff({ askPlan, ...modal }: TurnOffProps & { askPlan: boolean }) {
  return askPlan ? (
    <TurnOffPaid {...modal} />
  ) : (
    <TurnOffModal {...modal} warning={turnOffWarning(undefined)} />
  );
}

/** The store goes on charging for an account that no longer exists, so say it before the account is deleted. */
function TurnOffPaid(modal: TurnOffProps) {
  const { data } = useConnectPlan();
  return <TurnOffModal {...modal} warning={turnOffWarning(data)} />;
}

export function TurnOffModal({ body, warning, ...modal }: TurnOffProps & { warning: string | null }) {
  return (
    <ConfirmModal
      {...modal}
      body={
        <>
          {body}
          {warning && (
            <b className="stack mt-2" role="status">
              {warning}
            </b>
          )}
        </>
      }
      glyph="phone"
      glyphTone="bad"
      danger
      testId="connect-off-modal"
    />
  );
}

function RecoveryCode() {
  const { api, toast } = useApp();
  // The code goes to the clipboard only. It is never on screen or kept here.
  const [copy, busy] = useAction(async () => {
    if (await copyText(() => api.call('connect.recoveryCode', {}).then((r) => r.code)))
      toast('Recovery code copied');
  });
  return (
    <SettingsRow label="Recovery code" hint="Anyone with this code can take over Connect. Keep it private.">
      <button
        type="button"
        className="btn sm"
        disabled={busy}
        onClick={() => void copy()}
        aria-label="Copy recovery code"
      >
        {busy ? 'Copying…' : 'Copy'}
      </button>
    </SettingsRow>
  );
}

function Recover({ onDone }: { onDone: () => void }) {
  const { api, toast } = useApp();
  const [code, setCode] = useState('');
  const [run, busy] = useAction(async () => {
    await api.call('connect.recover', { code: code.trim() });
    setCode('');
    toast('Connect moved. Pair your phones again.');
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
      <SettingsRow
        label="Recovery code"
        hint="The other computer loses Connect and phones need pairing again."
        control
      >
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
      </SettingsRow>
      <div className="row">
        <button type="submit" className="btn sm" disabled={busy || !code.trim()}>
          {busy ? 'Moving…' : 'Move Connect'}
        </button>
      </div>
    </form>
  );
}

/** What the relay asks for (`needed`) or what is paid. Nothing while Connect is free. */
export function Subscription({ needed }: { needed: boolean }) {
  const { api } = useApp();
  const plan = useConnectPlan();
  const [open, busy] = useAction(async (choice: 'monthly' | 'annual') => {
    const { url } = await api.call('connect.checkout', {
      plan: choice,
      currency: checkoutCurrency(navigator.language),
    });
    window.open(url, '_blank', 'noopener');
  });
  const manage = manageUrl(plan.data?.store);
  const manageLink = manage && (
    <a className="btn sm" href={manage} target="_blank" rel="noopener noreferrer">
      Manage
    </a>
  );
  const again = (
    <button type="button" className="btn sm ghost" onClick={plan.reload}>
      Retry
    </button>
  );
  if (plan.loading) return needed ? <SettingsRow label="Checking subscription…" /> : null;
  if (plan.error || plan.data?.access === 'unavailable')
    return (
      <SettingsRow label={<span className="warn-t">Couldn’t check subscription</span>}>{again}</SettingsRow>
    );
  if (plan.data?.access === 'active')
    return (
      <SettingsRow label="Subscription" hint={subscriptionText(plan.data)}>
        {manageLink}
      </SettingsRow>
    );
  // Nothing to buy: a second subscription would not repair the first.
  if (plan.data?.access === 'pending')
    return (
      <SettingsRow
        label={<span className="warn-t">Subscription needs attention</span>}
        hint={problemText(plan.data)}
      >
        {manageLink}
        {again}
      </SettingsRow>
    );
  if (plan.data?.access !== 'inactive') return null;
  return (
    <div className="settings-block stack gap-2">
      {needed && <b>Subscription required</b>}
      <span className="sm">
        14 days free for new subscribers. Paid renewal starts after the trial and continues until cancelled.
      </span>
      <div className="row">
        <button type="button" className="btn sm pri" disabled={busy} onClick={() => void open('annual')}>
          Annual
        </button>
        <button type="button" className="btn sm" disabled={busy} onClick={() => void open('monthly')}>
          Monthly
        </button>
        {again}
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
  if (!connect || device.revokePending) return null;
  return (
    <SettingsRow
      testId="connect-access"
      label={`Access for ${device.name}`}
      hint={
        connect.access === 'full'
          ? 'Same access as a phone on your own network.'
          : connect.locked
            ? 'Read, reply and stop.'
            : 'Read, reply and stop. This phone can switch to Full.'
      }
    >
      <Segmented
        value={connect.access}
        disabled={busy}
        options={[
          { value: 'full', label: 'Full' },
          { value: 'limited', label: 'Limited' },
        ]}
        onChange={(access) => void save({ access })}
        ariaLabel={`Access for ${device.name}`}
      />
      <span className="row sm">
        <Checkbox
          on={connect.locked}
          label={`Only this computer can change the access of ${device.name}`}
          disabled={busy}
          onChange={(locked) => void save({ locked })}
        />
        Lock access here
      </span>
    </SettingsRow>
  );
}
