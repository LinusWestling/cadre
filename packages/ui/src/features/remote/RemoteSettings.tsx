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
import './remote.css';

/** Remote provider, reachability, pairing and paired-device management. */
export function RemoteSettings({
  onPair,
  onSetup,
}: {
  onPair: () => void;
  onSetup: (provider?: RemoteProviderId) => void;
}) {
  const { api, toast } = useApp();
  const s = useRemoteStatus();
  const devices = useDevices();
  const connect = useConnect();
  const { settings, patch } = useSettings();
  const configured = s.provider ?? settings?.remote.lastProvider;
  const [revoke, setRevoke] = useState<PairedDevice | null>(null);
  const [showSetup, setShowSetup] = useState(false);
  const [pairingSteps, setPairingSteps] = useState(false);
  const on = s.state === 'on' || s.state === 'starting';
  const keepsAwake = api.app?.platform === 'darwin' || api.app?.platform === 'win32';

  const [toggle, toggling] = useAction(async () => {
    if (on) await api.call('remote.disable', {});
    else if (s.state === 'error') onSetup(configured);
    else if (configured) await api.call('remote.enable', { provider: configured });
    else onSetup();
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
      <ConnectSettings {...connect} />
      <SettingsGroup title={connect.data ? 'Self-managed access' : 'Remote access'}>
        <div className="settings-row">
          <span className="stack grow">
            <b>
              {s.state === 'on'
                ? 'Remote access is on'
                : s.state === 'starting'
                  ? 'Remote access is starting'
                  : s.state === 'error'
                    ? 'Remote access needs attention'
                    : connect.data
                      ? 'Self-managed access is off'
                      : 'Remote access is off'}
            </b>
            <span className="t3 xs">
              {connect.data
                ? 'This switch only controls Tailscale and Cloudflare.'
                : on
                  ? `On while ${APP_NAME} is open`
                  : `Only a browser on this computer can reach ${APP_NAME}.`}
            </span>
          </span>
          <Toggle
            on={on}
            label="Remote access"
            disabled={toggling}
            testId="remote-toggle"
            onChange={() => void toggle()}
          />
        </div>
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
              onChange={() => void patch({ remote: { openAtLogin: settings.remote.openAtLogin === false } })}
            />
          </div>
        )}
        {configured && (
          <div className="settings-row">
            <span className="stack grow">
              <b>{configured === 'tailscale' ? 'Tailscale' : 'Cloudflare Tunnel + Access'}</b>
              {s.appUrl && <span className="sm t2">{s.appUrl}</span>}
            </span>
            {chip}
          </div>
        )}
        {s.error && s.state === 'error' && (
          <div className="settings-row">
            <span className="warn-t sm grow">{s.error}</span>
            <button type="button" className="btn sm" onClick={() => onSetup(configured)}>
              Open setup
            </button>
          </div>
        )}
        {s.warning && <div className="settings-block sm t2">{s.warning}</div>}
        <Disclosure
          label="Set up a connection"
          meta="Tailscale or Cloudflare"
          open={showSetup}
          onToggle={() => setShowSetup(!showSetup)}
        >
          <div className="stack gap-2" role="radiogroup" aria-label="Remote provider">
            <ChoiceRow
              on={configured === 'tailscale'}
              onClick={() => onSetup('tailscale')}
              label="Tailscale"
              description={
                s.provider === 'tailscale' && s.appUrl ? s.appUrl : 'Private network · no domain needed'
              }
            />
            <ChoiceRow
              on={configured === 'cloudflare'}
              onClick={() => onSetup('cloudflare')}
              label="Cloudflare Tunnel + Access"
              description={
                s.provider === 'cloudflare' && s.appUrl ? s.appUrl : 'Requires a domain on Cloudflare'
              }
            />
          </div>
        </Disclosure>
      </SettingsGroup>

      <SettingsGroup title="Paired devices">
        <div className="settings-row">
          <span className="stack grow">
            <b>
              {empty ? 'No paired devices' : connect.data ? 'Pair over your own connection' : 'Pair a device'}
            </b>
            <span className="t3 xs">
              {empty
                ? on
                  ? 'Pair your phone to connect to this computer.'
                  : connect.data
                    ? `Turn on ${APP_NAME} Connect above, or set up your own connection.`
                    : 'For a phone, set up remote access first.'
                : 'Each device has its own token. Phones never get a terminal or the editor.'}
            </span>
          </span>
          <button
            type="button"
            className={connect.data ? 'btn sm' : 'btn sm pri'}
            onClick={onPair}
            data-testid="pair-btn"
          >
            <Icon name="qr" size="s" />
            Pair a device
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
        <Disclosure label="Pairing steps" open={pairingSteps} onToggle={() => setPairingSteps(!pairingSteps)}>
          <div className="t3 sm">
            Scan the install QR code → add {APP_NAME} to the Home Screen → enter the expiring code → check
            that both devices show the same words → confirm.
          </div>
        </Disclosure>
      </SettingsGroup>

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
