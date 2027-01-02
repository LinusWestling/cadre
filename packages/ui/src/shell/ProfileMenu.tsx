import { APP_NAME, ISSUE_REPORT_URL } from '@aieditor/shared';
import { Icon } from '../design/Icon.tsx';
import { Popover } from '../design/Popover.tsx';
import { useAccount } from '../domains/account/data.ts';
import { accountMenu } from '../domains/account/logic.ts';
import { useDevices } from '../domains/remote/data.ts';
import { QuickAppearance } from '../domains/settings/QuickAppearance.tsx';
import { useApp } from '../state/app.tsx';
import { desktop, hint } from '../state/desktop.ts';
import { overlays } from '../state/overlays.ts';
import { useUpdate } from '../state/update.ts';

/** What people reach for often. Every settings section is one click further, in Settings. */
export function ProfileMenu({ onClose }: { onClose: () => void }) {
  const { api } = useApp();
  const update = useUpdate();
  const devices = useDevices();
  // Offer pairing only once the list is known to be empty.
  const unpaired = !devices.loading && !devices.error && devices.list.length === 0;
  const { flow, shown } = useAccount();
  const account = shown && accountMenu(shown.row, shown.status);
  const ready = update.state === 'downloaded';
  const go = (action: () => void) => () => {
    onClose();
    action();
  };
  return (
    <Popover align="right" width={344} className="acct" testId="profile-menu">
      <div className="acct-sec acct-hd">
        <Icon name="monitor" />
        <div className="min0">
          <b className="ell">{api.app?.hostname ?? 'This computer'}</b>
          <div className="t3 xs acct-ver">
            {APP_NAME} {api.app?.version}
            <button
              type="button"
              className={ready ? 'chip ac' : 'btn ghost sm'}
              onClick={go(() => {
                desktop?.checkForUpdates?.();
                overlays.setUpdate(true);
              })}
            >
              {ready ? `${update.version} ready` : 'Check for updates'}
            </button>
          </div>
        </div>
      </div>

      <div className="acct-sec">
        <QuickAppearance onMore={go(() => overlays.openSettings('appearance'))} />
      </div>

      <div className="acct-sec acct-links">
        {account && (
          <button
            type="button"
            className="it"
            onClick={go(() => {
              overlays.openSettings('account');
              if (account.starts) void flow.signIn();
            })}
            data-testid="account-item"
          >
            <Icon name="user" size="s" />
            {account.address ? (
              <bdi className="ell grow">{account.label}</bdi>
            ) : (
              <span className="grow">{account.label}</span>
            )}
          </button>
        )}
        <button
          type="button"
          className="it"
          onClick={go(() => (unpaired ? overlays.openPairing() : overlays.openSettings('remote')))}
        >
          <Icon name="phone" size="s" />
          <span className="grow">{unpaired ? 'Pair phone' : 'Devices'}</span>
        </button>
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
          onClick={go(() => overlays.setQuit(true))}
          data-testid="quit-btn"
          aria-label={`Quit ${APP_NAME}`}
        >
          <Icon name="power" size="s" />
          <span className="grow">Quit {APP_NAME}</span>
          <span className="kbd k">{hint('Q')}</span>
        </button>
      </div>

      <div className="acct-sec acct-ft">
        <a
          className="btn ghost sm"
          href={ISSUE_REPORT_URL}
          target="_blank"
          rel="noopener noreferrer"
          onClick={onClose}
          title="Open a new issue on GitHub"
        >
          Report an issue
        </a>
      </div>
    </Popover>
  );
}
