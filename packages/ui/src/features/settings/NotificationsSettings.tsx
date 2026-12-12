import { APP_NAME } from '@aieditor/shared';
import { useDevices } from '../../domains/remote/data.ts';
import { NotificationTriggers } from '../../domains/remote/NotificationTriggers.tsx';
import { overlays } from '../../state/overlays.ts';

export function NotificationsSettings() {
  const devices = useDevices();
  return (
    <>
      <div className="card pad stack gap-2">
        <b className="sm">When {APP_NAME} sends a push alert</b>
        <NotificationTriggers />
      </div>
      <div className="card pad stack gap-2">
        <div className="row wrap">
          <b className="sm grow">Paired devices</b>
          <button type="button" className="btn sm" onClick={overlays.openPairing}>
            Pair a device…
          </button>
        </div>
        {devices.loading && <div className="t3 sm">Loading devices…</div>}
        {devices.error && <div className="note-k">{devices.error.message}</div>}
        {!devices.loading && !devices.error && !devices.list.length && (
          <div className="t3 sm">No paired devices yet.</div>
        )}
        {devices.list.map((d) => (
          <div className="row" key={d.id}>
            <span className="sm grow">{d.name}</span>
            <span className={`chip${d.push ? ' ac' : ''}`}>Push {d.push ? 'on' : 'off'}</span>
          </div>
        ))}
        <div className="t3 xs">Change push in Account on the paired phone.</div>
        <div>
          <button type="button" className="btn sm ghost" onClick={() => overlays.openSettings('remote')}>
            Manage in Remote &amp; devices
          </button>
        </div>
      </div>
    </>
  );
}
