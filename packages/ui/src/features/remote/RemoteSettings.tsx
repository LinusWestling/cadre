import { APP_NAME, DEFAULT_PUSH_RELAY_URL, type PairedDevice, type RemoteProviderId } from '@aieditor/shared';
import { Fragment, useId, useState } from 'react';
import { useAction } from '../../api/action.ts';
import { useSavedSwitch } from '../../api/savedSwitch.ts';
import { SwitchFailed, Toggle } from '../../design/controls.tsx';
import { Dot } from '../../design/Dot.tsx';
import { Icon } from '../../design/Icon.tsx';
import { Disclosure, SettingsGroup, SettingsRow } from '../../design/layout.tsx';
import { ConfirmModal } from '../../design/Modal.tsx';
import { ago, useConnect, useDevices, useRemoteStatus } from '../../domains/remote/data.ts';
import { useSettings } from '../../domains/settings/data.ts';
import { useApp } from '../../state/app.tsx';
import { ConnectAccessRow, ConnectSettings } from './ConnectSettings.tsx';
import { providerNames } from './logic.ts';
import './remote.css';

/** Remote provider, reachability, pairing and paired-device management. */
export function RemoteSettings({
  onPair,
  onSetup,
}: {
  onPair: () => void;
  onSetup: (provider: RemoteProviderId) => void;
}) {
  const { api, toast } = useApp();
  const s = useRemoteStatus();
  const devices = useDevices();
  const connect = useConnect();
  const { settings, patch, save } = useSettings();
  const configured = s.provider ?? settings?.remote.lastProvider;
  const [revoke, setRevoke] = useState<PairedDevice | null>(null);
  const on = s.provider !== null;
  const keepsAwake = api.app?.platform === 'darwin' || api.app?.platform === 'win32';

  const [toggle, toggling] = useAction(async () => {
    if (on) await api.call('remote.disable', {});
    else if (configured) await api.call('remote.enable', { provider: configured });
  });
  const [runRevoke, revoking] = useAction(async (d: PairedDevice) => {
    await api.call('devices.revoke', { deviceId: d.id });
    toast(`${d.name} ${d.connect ? 'removed' : 'revoked'}`);
    setRevoke(null);
  });
  const doRevoke = async () => {
    if (!revoke) return;
    await runRevoke(revoke);
  };
  const [advanced, setAdvanced] = useState(false);
  const relay = settings?.remote.pushRelayUrl;
  const [relayError, setRelayError] = useState('');
  const relayHint = useId();
  const [saveRelay, savingRelay] = useAction(async (pushRelayUrl: string, field?: HTMLInputElement) => {
    if (!relay || pushRelayUrl === relay) return;
    setRelayError('');
    try {
      await save({ remote: { pushRelayUrl } });
    } catch (error) {
      if (field) field.value = relay;
      setRelayError(error instanceof Error ? error.message : 'Couldn’t save push relay.');
    }
  });
  const empty = !devices.loading && !devices.error && !devices.list.length;

  return (
    <div className="stack rset" data-testid="remote-settings">
      <SettingsGroup
        title="Phones"
        action={
          <button
            type="button"
            className={empty ? 'btn sm pri' : 'btn sm'}
            disabled={devices.loading}
            onClick={onPair}
            data-testid="pair-btn"
          >
            <Icon name="qr" size="s" />
            Pair phone
          </button>
        }
      >
        {devices.loading && <div className="settings-block t3 sm">Loading phones…</div>}
        {devices.error && (
          <SettingsRow label={<span className="warn-t">{devices.error.message}</span>}>
            <button type="button" className="btn sm" onClick={devices.reload}>
              Retry
            </button>
          </SettingsRow>
        )}
        {empty && <div className="settings-block t3 sm">No paired phones</div>}
        {devices.list.map((d) => (
          <Fragment key={d.id}>
            <SettingsRow
              testId="device-row"
              label={d.name}
              icon={<Icon name={d.kind === 'installed-app' ? 'phone' : 'monitor'} size="s" />}
              hint={
                d.revokePending ? (
                  <span className="warn-t">Revocation failed</span>
                ) : (
                  `Last seen ${d.connected ? 'now' : ago(d.lastSeenAt)}`
                )
              }
            >
              <NotificationConsent device={d} />
              <button
                type="button"
                className="btn sm ghost danger"
                aria-label={`${d.connect ? 'Remove' : 'Revoke'} ${d.name}`}
                onClick={() => setRevoke(d)}
              >
                {d.revokePending ? 'Retry' : d.connect ? 'Remove' : 'Revoke'}
              </button>
            </SettingsRow>
            <ConnectAccessRow device={d} />
          </Fragment>
        ))}
      </SettingsGroup>
      <ConnectSettings {...connect} />
      {(configured || !!connect.data?.phones) && (
        <SettingsGroup title="Your own connection">
          {configured && (
            <SettingsRow
              label={providerNames[configured]}
              hint={s.state === 'error' ? <span className="warn-t">{s.error}</span> : s.appUrl}
            >
              {s.state === 'on' && (
                <span className="row gap-1 sm">
                  <Dot tone="ok" />
                  Reachable
                </span>
              )}
              {s.state === 'starting' && (
                <span className="row gap-1 sm">
                  <Dot tone="run" />
                  Starting
                </span>
              )}
              <button type="button" className="btn sm" onClick={() => onSetup(configured)}>
                Set up
              </button>
              <Toggle
                on={on}
                label="Remote access"
                disabled={toggling}
                testId="remote-toggle"
                onChange={() => void toggle()}
              />
            </SettingsRow>
          )}
          {on && keepsAwake && (
            <div className="settings-block t3 xs">
              This computer stays awake when idle. Sleep, closing the lid or signing out can cut access.
            </div>
          )}
          {/* A saved provider keeps this recovery setting reachable while the tunnel is down. */}
          {settings && (settings.remote.provider != null || !!connect.data?.phones) && keepsAwake && (
            <SettingsRow label={`Open ${APP_NAME} at login`} hint="Restores remote access after you log in.">
              <Toggle
                on={settings.remote.openAtLogin !== false}
                label={`Open ${APP_NAME} at login`}
                testId="remote-open-at-login"
                onChange={() =>
                  void patch({ remote: { openAtLogin: settings.remote.openAtLogin === false } })
                }
              />
            </SettingsRow>
          )}
          {s.warning && <div className="settings-block sm t2">{s.warning}</div>}
        </SettingsGroup>
      )}

      <div className="settings-surface">
        <Disclosure
          label="Advanced"
          open={advanced}
          onToggle={() => setAdvanced(!advanced)}
          warn={!!relayError}
          meta={!advanced && relayError ? 'Push relay not saved' : undefined}
        >
          <SettingsRow
            label="Push relay"
            hint={
              <span id={relayHint}>
                Use a trusted HTTPS relay. If alerts stop, reopen {APP_NAME} on each iPhone.
                {relayError && (
                  <span className="stack warn-t" role="alert">
                    {relayError}
                  </span>
                )}
              </span>
            }
          >
            <input
              className="in mono grow"
              aria-label="Push relay"
              aria-describedby={relayHint}
              aria-busy={savingRelay}
              key={relay}
              defaultValue={relay}
              disabled={!relay || savingRelay}
              spellCheck={false}
              onChange={() => setRelayError('')}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
              onBlur={(e) => {
                const field = e.currentTarget;
                field.value = field.value.trim();
                if (!savingRelay) void saveRelay(field.value, field);
              }}
            />
            {relay && relay !== DEFAULT_PUSH_RELAY_URL && (
              <button
                type="button"
                className="btn sm"
                aria-label="Reset push relay"
                disabled={savingRelay}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => void saveRelay(DEFAULT_PUSH_RELAY_URL)}
              >
                Reset
              </button>
            )}
          </SettingsRow>
        </Disclosure>
      </div>

      {revoke && (
        <ConfirmModal
          title={`${revoke.connect ? 'Remove' : 'Revoke'} “${revoke.name}”?`}
          body="The phone loses access and notifications. Pairing again requires a new code."
          glyph={revoke.kind === 'installed-app' ? 'phone' : 'monitor'}
          glyphTone="bad"
          confirmLabel={revoke.connect ? 'Remove' : 'Revoke'}
          danger
          busy={revoking}
          onConfirm={() => void doRevoke()}
          onCancel={() => setRevoke(null)}
          testId="revoke-modal"
          confirmTestId="revoke-confirm"
        />
      )}
    </div>
  );
}

function NotificationConsent({ device }: { device: PairedDevice }) {
  const { api } = useApp();
  const { on, flip, failed } = useSavedSwitch(
    `device-notifications:${device.id}`,
    !!device.notificationsAllowed,
    (allowed) => api.call('devices.allowNotifications', { deviceId: device.id, allowed }),
  );
  return (
    <div className="stack">
      <span className="row sm">
        Notifications
        <Toggle
          on={on}
          label={`Allow notifications on ${device.name}`}
          disabled={device.revokePending}
          onChange={flip}
        />
      </span>
      {/* Allowed here, but the phone has not registered: iOS has them off. */}
      {on && !device.push && !device.revokePending && (
        <span className="warn-t xs">Check notifications on iPhone</span>
      )}
      <SwitchFailed failed={failed} />
    </div>
  );
}
