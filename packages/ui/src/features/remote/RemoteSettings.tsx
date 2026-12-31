import { APP_NAME, type PairedDevice, type RemoteProviderId } from '@aieditor/shared';
import { Fragment, useState } from 'react';
import { useAction } from '../../api/action.ts';
import { useSavedSwitch } from '../../api/savedSwitch.ts';
import { ChoiceRow, SwitchFailed, Toggle } from '../../design/controls.tsx';
import { Dot } from '../../design/Dot.tsx';
import { Icon } from '../../design/Icon.tsx';
import { Disclosure, SettingsGroup } from '../../design/layout.tsx';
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
  const { settings, patch } = useSettings();
  const configured = s.provider ?? settings?.remote.lastProvider;
  const [revoke, setRevoke] = useState<PairedDevice | null>(null);
  const on = s.state === 'on' || s.state === 'starting';
  const keepsAwake = api.app?.platform === 'darwin' || api.app?.platform === 'win32';

  const [toggle, toggling] = useAction(async () => {
    if (on) await api.call('remote.disable', {});
    else if (!configured) return;
    else if (s.state === 'error') onSetup(configured);
    else await api.call('remote.enable', { provider: configured });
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
  const chip =
    s.state === 'on' ? (
      <span className="chip ac">
        <Dot tone="ok" />
        reachable
      </span>
    ) : s.state === 'starting' ? (
      <span className="chip">
        <Dot tone="run" />
        starting
      </span>
    ) : s.state === 'error' ? (
      <span className="chip bad">
        <Dot tone="err" />
        error
      </span>
    ) : (
      <span className="chip">off</span>
    );
  const empty = !devices.loading && !devices.error && !devices.list.length;

  return (
    <div className="stack rset" data-testid="remote-settings">
      <SettingsGroup title="Phones">
        <div className="settings-row">
          <b className="grow">{empty ? 'No paired phones' : 'Paired phones'}</b>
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
        </div>
        {devices.loading && <div className="settings-block t3 sm">Loading devices…</div>}
        {devices.error && (
          <div className="settings-row">
            <span className="sm warn-t grow">{devices.error.message}</span>
            <button type="button" className="btn sm" onClick={devices.reload}>
              Check again
            </button>
          </div>
        )}
        {devices.list.map((d) => (
          <Fragment key={d.id}>
            <div className="settings-row" data-testid="device-row">
              <span className="row grow">
                <Icon name={d.kind === 'installed-app' ? 'phone' : 'monitor'} size="s" />
                <span className="stack grow">
                  <b>{d.name}</b>
                  <span className="t3 xs">
                    {d.connect ? 'Connect' : d.kind === 'installed-app' ? 'Installed app' : 'Browser'} ·
                    Paired {ago(d.createdAt)} · Last seen {d.connected ? 'now' : ago(d.lastSeenAt)} ·{' '}
                    {d.revokePending
                      ? 'Revocation not saved. Retry now.'
                      : d.push
                        ? 'Push registered'
                        : 'No push subscription'}
                  </span>
                </span>
              </span>
              <NotificationConsent device={d} />
              <button type="button" className="btn sm ghost danger" onClick={() => setRevoke(d)}>
                {d.connect ? 'Remove' : 'Revoke'}
              </button>
            </div>
            <ConnectAccessRow device={d} />
          </Fragment>
        ))}
      </SettingsGroup>
      <ConnectSettings {...connect} />
      {(configured || !!connect.data?.phones) && (
        <SettingsGroup title="Your own connection">
          {configured && (
            <div className="settings-row">
              <span className="stack grow">
                <b>{providerNames[configured]}</b>
                {s.appUrl && <span className="t3 xs">{s.appUrl}</span>}
              </span>
              {chip}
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
            </div>
          )}
          {on && keepsAwake && (
            <div className="settings-block t3 xs">
              This computer won’t sleep when idle; the screen can still turn off and lock. Choosing Sleep,
              closing the lid or signing out can still cut access.
            </div>
          )}
          {/* A saved provider keeps this recovery setting reachable while the tunnel is down. */}
          {settings && (settings.remote.provider != null || !!connect.data?.phones) && keepsAwake && (
            <div className="settings-row">
              <span className="stack grow">
                <b>Open {APP_NAME} when I log in</b>
                <span className="t3 xs">
                  After this computer restarts, remote access comes back by itself once you are logged in.
                </span>
              </span>
              <Toggle
                on={settings.remote.openAtLogin !== false}
                label={`Open ${APP_NAME} when I log in`}
                testId="remote-open-at-login"
                onChange={() =>
                  void patch({ remote: { openAtLogin: settings.remote.openAtLogin === false } })
                }
              />
            </div>
          )}
          {s.error && s.state === 'error' && (
            <div className="settings-row">
              <span className="warn-t sm grow">{s.error}</span>
            </div>
          )}
          {s.warning && <div className="settings-block sm t2">{s.warning}</div>}
        </SettingsGroup>
      )}

      {revoke && (
        <ConfirmModal
          title={`${revoke.connect ? 'Remove' : 'Revoke'} “${revoke.name}”?`}
          body="It is disconnected now and stops getting notifications. Pairing it again needs a new code."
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
      <SwitchFailed failed={failed} />
    </div>
  );
}
