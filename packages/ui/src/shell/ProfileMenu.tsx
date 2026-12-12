import { APP_NAME } from '@aieditor/shared';
import { Icon } from '../design/Icon.tsx';
import { Popover } from '../design/Popover.tsx';
import { SETTINGS_SECTIONS } from '../domains/settings/sections.ts';
import { ThemeControl } from '../domains/settings/ThemeControl.tsx';
import { useApp } from '../state/app.tsx';
import { desktop, hint } from '../state/desktop.ts';
import { overlays } from '../state/overlays.ts';
import { useUpdate } from '../state/update.ts';

export function ProfileMenu({ onClose }: { onClose: () => void }) {
  const { api } = useApp();
  const update = useUpdate();
  const go = (action: () => void) => () => {
    onClose();
    action();
  };
  return (
    <Popover align="right" width={286} className="acct" testId="profile-menu">
      <div className="acct-sec acct-hd">
        <Icon name="monitor" />
        <div className="min0">
          <b className="ell">{api.app?.hostname ?? 'This computer'}</b>
          <div className="t3 xs">
            {APP_NAME} {api.app?.version}
          </div>
        </div>
      </div>

      <div className="acct-sec acct-links">
        {SETTINGS_SECTIONS.map(([id, icon, label]) => (
          <button type="button" className="it" key={id} onClick={go(() => overlays.openSettings(id))}>
            <Icon name={icon} size="s" />
            <span className="grow">{label}</span>
            <Icon name="cr" size="s" />
          </button>
        ))}
        <button type="button" className="it" onClick={go(overlays.openPairing)}>
          <Icon name="qr" size="s" />
          Pair device
        </button>
      </div>

      <div className="acct-sec acct-links">
        <button
          type="button"
          className="it"
          onClick={go(() => overlays.openSettings())}
          data-testid="open-settings"
        >
          <Icon name="gear" size="s" />
          <span className="grow">Settings</span>
          <span className="kbd k">{hint(',')}</span>
        </button>
        <button
          type="button"
          className="it"
          onClick={go(() => {
            desktop?.checkForUpdates?.();
            overlays.setUpdate(true);
          })}
        >
          <Icon name="download" size="s" />
          <span className="grow">Check for updates</span>
          {update.state === 'downloaded' && <span className="chip ac">{update.version} ready</span>}
        </button>
        <button
          type="button"
          className="it"
          onClick={go(() => overlays.setQuit(true))}
          data-testid="quit-btn"
          aria-label={`Quit ${APP_NAME}`}
        >
          <Icon name="power" size="s" />
          <span className="grow">Quit {APP_NAME}</span>
          <span className="kbd k">{hint('Q')}</span>
        </button>
      </div>
      <div className="acct-sec">
        <ThemeControl />
      </div>
    </Popover>
  );
}
