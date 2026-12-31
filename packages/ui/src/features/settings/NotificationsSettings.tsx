import { APP_NAME } from '@aieditor/shared';
import { SettingsGroup } from '../../design/layout.tsx';
import { useDevices } from '../../domains/remote/data.ts';
import { pushStatus } from '../../domains/remote/logic.ts';
import { NotificationTriggers } from '../../domains/remote/NotificationTriggers.tsx';
import { overlays } from '../../state/overlays.ts';

export function NotificationsSettings() {
  const devices = useDevices();
  const rows = devices.list.map((d) => ({ ...d, status: pushStatus(d.push, d.notificationsAllowed) }));
  const empty = !devices.loading && !devices.error && !devices.list.length;
  return (
    <>
      <SettingsGroup title="Delivery">
        {devices.loading && <div className="settings-block t3 sm">Loading devices…</div>}
        {devices.error && (
          <div className="settings-row">
            <span className="sm warn-t grow">{devices.error.message}</span>
            <button type="button" className="btn sm" onClick={devices.reload}>
              Check again
            </button>
          </div>
        )}
        {empty && (
          <div className="settings-row">
            <span className="stack grow">
              <b>No paired devices</b>
              <span className="t3 xs">Pair your phone to receive notifications.</span>
            </span>
            <button type="button" className="btn sm pri" onClick={overlays.openPairing}>
              Pair a device
            </button>
          </div>
        )}
        {rows.map((d) => (
          <div className="settings-row" key={d.id}>
            <span className="stack grow">
              <b>{d.name}</b>
              <span className="t3 xs">{d.kind === 'installed-app' ? 'Installed app' : 'Browser'}</span>
            </span>
            <span className={`chip${d.status === 'on' ? ' ac' : ''}`}>
              {d.status === 'pending' ? 'Approval required' : `Push ${d.status}`}
            </span>
          </div>
        ))}
        {!!devices.list.length && (
          <div className="settings-block t3 sm">
            {rows.some((d) => d.status === 'pending') && (
              <div>Open Manage paired devices and allow notifications for each trusted device.</div>
            )}
            {rows.some((d) => d.status === 'off') && (
              <div>Turn on notifications in {APP_NAME} on your iPhone to enable push.</div>
            )}
            {rows.every((d) => d.status === 'on') && 'Push is on for every paired device.'}
          </div>
        )}
      </SettingsGroup>
      <SettingsGroup title={`When ${APP_NAME} sends an alert`}>
        <NotificationTriggers />
      </SettingsGroup>
      <div>
        <button type="button" className="btn sm ghost" onClick={() => overlays.openSettings('remote')}>
          Manage paired devices →
        </button>
      </div>
    </>
  );
}
