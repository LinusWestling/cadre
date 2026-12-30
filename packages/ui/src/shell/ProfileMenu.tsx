import { APP_NAME, ISSUE_REPORT_URL } from '@aieditor/shared';
import { useState } from 'react';
import { Icon } from '../design/Icon.tsx';
import { Popover } from '../design/Popover.tsx';
import { ThemeControl } from '../domains/settings/ThemeControl.tsx';
import { useApp } from '../state/app.tsx';
import { desktop, hint } from '../state/desktop.ts';
import { overlays } from '../state/overlays.ts';
import { SETTINGS_SECTIONS } from '../state/settingsSections.ts';
import { useUpdate } from '../state/update.ts';

export function ProfileMenu({ onClose }: { onClose: () => void }) {
  const { api } = useApp();
  const update = useUpdate();
  const [quick, setQuick] = useState(false);
  const go = (action: () => void) => () => {
    onClose();
    action();
  };
  return (
    <Popover align="right" width={344} className="acct" testId="profile-menu">
      {quick ? (
        <div className="acct-sec">
          <button type="button" className="it" onClick={() => setQuick(false)}>
            <Icon name="cl" />
            Back to profile
          </button>
          <ThemeControl />
        </div>
      ) : (
        <>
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
            <button type="button" className="it" onClick={() => setQuick(true)}>
              <Icon name="sun" size="s" />
              <span className="grow">Quick appearance</span>
              <Icon name="cr" size="s" />
            </button>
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
          <div className="acct-sec acct-links">
            <a
              className="it"
              href={ISSUE_REPORT_URL}
              target="_blank"
              rel="noopener noreferrer"
              onClick={onClose}
              title="Open a new issue on GitHub"
            >
              <Icon name="warn" size="s" />
              <span className="grow">Report an issue</span>
              <Icon name="ext" size="s" />
            </a>
          </div>
        </>
      )}
    </Popover>
  );
}
