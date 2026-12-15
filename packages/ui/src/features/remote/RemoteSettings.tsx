import { APP_NAME, type PairedDevice, type RemoteProviderId } from '@aieditor/shared';
import { useState } from 'react';
import { useAction } from '../../api/action.ts';
import { ChoiceRow, Toggle } from '../../design/controls.tsx';
import { Dot } from '../../design/Dot.tsx';
import { Icon } from '../../design/Icon.tsx';
import { ConfirmModal } from '../../design/Modal.tsx';
import { ago, useDevices, useRemoteStatus } from '../../domains/remote/data.ts';
import { useSettings } from '../../domains/settings/data.ts';
import { useApp } from '../../state/app.tsx';
import './remote.css';

/**
 * st-remote + st-revoke: provider, reachability, the device list with revoke. Exported for W7's
 * Settings page ("Remote access & devices").
 */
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
  const { settings, patch } = useSettings();
  const configured = s.provider ?? settings?.remote.lastProvider;
  const [revoke, setRevoke] = useState<PairedDevice | null>(null);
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
    toast(`${d.name} revoked`);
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

  return (
    <div className="stack rset" data-testid="remote-settings">
      <div className="sh3">
        <b>Remote access</b>
        <span className="sp" />
        <span className="sm t2">{on ? `On while ${APP_NAME} is open` : 'Off'}</span>
        <Toggle
          on={on}
          label="Remote access"
          disabled={toggling}
          testId="remote-toggle"
          onChange={() => void toggle()}
        />
      </div>
      {on && keepsAwake && (
        <div className="t3 xs">
          This computer won’t sleep when idle; the screen can still turn off and lock. Choosing Sleep, closing
          the lid or signing out can still cut access.
        </div>
      )}
      {/* By the saved choice, not by whether the tunnel is up: the app opens at login for as long as a
          provider is saved, so this must be reachable while remote access is failing too. */}
      {settings?.remote.provider != null && keepsAwake && (
        <div className="row">
          <span className="stack grow">
            <span className="sm">Open {APP_NAME} when I log in</span>
            <span className="t3 xs">
              After this computer restarts, remote access comes back by itself once you are logged in.
            </span>
          </span>
          <Toggle
            on={settings?.remote.openAtLogin !== false}
            label={`Open ${APP_NAME} when I log in`}
            testId="remote-open-at-login"
            onChange={() => void patch({ remote: { openAtLogin: settings?.remote.openAtLogin === false } })}
          />
        </div>
      )}
      <div className="stack gap-2" role="radiogroup" aria-label="Remote provider">
        <ChoiceRow
          on={configured === 'tailscale'}
          onClick={() => onSetup('tailscale')}
          label="Tailscale"
          description={
            s.provider === 'tailscale' && s.appUrl ? s.appUrl : 'Private network · no domain needed'
          }
          trailing={configured === 'tailscale' ? chip : undefined}
        />
        <ChoiceRow
          on={configured === 'cloudflare'}
          onClick={() => onSetup('cloudflare')}
          label="Cloudflare Tunnel + Access"
          description={s.provider === 'cloudflare' && s.appUrl ? s.appUrl : 'Needs a domain on Cloudflare'}
          trailing={configured === 'cloudflare' ? chip : undefined}
        />
      </div>
      {s.state === 'error' && s.error && <div className="chip bad wrap">{s.error}</div>}
      {s.warning && <div className="t3 xs">{s.warning}</div>}

      <div className="sh3">
        <b>Paired devices</b>
        <span className="sp" />
        <button type="button" className="btn sm pri" onClick={onPair} data-testid="pair-btn">
          <Icon name="qr" size="s" />
          Pair a device…
        </button>
      </div>
      <div className="card scroll-x">
        <table className="tbl">
          <thead>
            <tr>
              <th>Device</th>
              <th>Paired</th>
              <th>Last seen</th>
              <th>Push</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {devices.list.map((d) => (
              <tr key={d.id} data-testid="device-row">
                <td>
                  <span className="row">
                    <Icon name={d.kind === 'installed-app' ? 'phone' : 'monitor'} size="s" />
                    <b>{d.name}</b>
                    <span className="t3">{d.kind === 'installed-app' ? 'installed app' : 'browser'}</span>
                  </span>
                </td>
                <td>{ago(d.createdAt)}</td>
                <td>
                  {d.connected ? (
                    <span className="row">
                      <Dot tone="ok" />
                      now
                    </span>
                  ) : (
                    ago(d.lastSeenAt)
                  )}
                </td>
                <td>{d.push ? 'on' : 'off'}</td>
                <td className="end">
                  <button type="button" className="btn sm ghost danger" onClick={() => setRevoke(d)}>
                    Revoke
                  </button>
                </td>
              </tr>
            ))}
            {!devices.list.length && (
              <tr>
                <td colSpan={5} className="t3">
                  No paired devices yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="t3 xs">Each device has its own token. Phones never get a terminal or the editor.</div>

      {revoke && (
        <ConfirmModal
          title={`Revoke “${revoke.name}”?`}
          body="It is disconnected now and stops getting notifications. Pairing it again needs a new code."
          glyph={revoke.kind === 'installed-app' ? 'phone' : 'monitor'}
          glyphTone="bad"
          confirmLabel="Revoke"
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
