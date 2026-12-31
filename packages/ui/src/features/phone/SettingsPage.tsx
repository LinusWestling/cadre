import { APP_NAME } from '@aieditor/shared';
import { useState } from 'react';
import { useAction } from '../../api/action.ts';
import { useEvent, useRpc } from '../../api/hooks.ts';
import { Toggle } from '../../design/controls.tsx';
import { Dot } from '../../design/Dot.tsx';
import { Icon } from '../../design/Icon.tsx';
import { ConfirmModal } from '../../design/Modal.tsx';
import { useConnectorList } from '../../domains/connectors/data.ts';
import { useRemoteStatus } from '../../domains/remote/data.ts';
import { approvalHint, pushStatus } from '../../domains/remote/logic.ts';
import { NotificationTriggers } from '../../domains/remote/NotificationTriggers.tsx';
import { KimiAgentApproval } from '../../domains/settings/KimiAgentApproval.tsx';
import { ThemeControl } from '../../domains/settings/ThemeControl.tsx';
import { useApp } from '../../state/app.tsx';
import { SETTINGS_TABS, type SettingsTab } from './logic.ts';
import type { PhoneNav } from './nav.ts';
import { BackButton } from './PhoneHeader.tsx';
import { disablePush, enablePush, pushSupported } from './push.ts';

/** The Settings page's switch: Account or Appearance. */
export function SettingsTabs({
  value,
  onChange,
}: {
  value: SettingsTab;
  onChange: (tab: SettingsTab) => void;
}) {
  return (
    <fieldset className="pswitch" aria-label="Settings">
      {SETTINGS_TABS.map((tab) => (
        <button
          key={tab.id}
          type="button"
          className={tab.id === value ? 'on' : undefined}
          aria-pressed={tab.id === value}
          onClick={() => onChange(tab.id)}
          data-testid={`ph-settings-${tab.id}`}
        >
          <Icon name={tab.id === 'account' ? 'user' : 'sun'} size="s" />
          {tab.title}
        </button>
      ))}
    </fieldset>
  );
}

/**
 * ph-settings: Account (this device, notifications, approvals, connections, unpair) and Appearance, switched in
 * the header. Appearance is the same ThemeControl the computer uses.
 */
export function SettingsPage({
  nav,
  tab = 'account',
  onUnpaired,
}: {
  nav: PhoneNav;
  tab?: SettingsTab;
  onUnpaired: () => void;
}) {
  const { api, toast } = useApp();
  const remote = useRemoteStatus();
  const { connectors, error: integrationsError, reload: reloadIntegrations } = useConnectorList();
  const pushRpc = useRpc('push.status', {});
  useEvent('push.permissionChanged', pushRpc.reload);
  const push = pushStatus(!!pushRpc.data?.subscribed, pushRpc.data?.allowed);
  const [confirm, setConfirm] = useState(false);
  const [pane, setPane] = useState<SettingsTab>(tab);
  const provider =
    remote.provider === 'cloudflare'
      ? 'Cloudflare'
      : remote.provider === 'tailscale'
        ? 'Tailscale'
        : 'Local network';
  const [togglePush, toggling] = useAction(async () => {
    if (push !== 'off') {
      await disablePush(api);
      pushRpc.reload();
    } else {
      const r = await enablePush(api);
      pushRpc.reload();
      if (r === 'denied') toast('Notifications are blocked in this phone’s settings.', 'error');
      if (r === 'unsupported') toast('Notifications need the installed app (Add to Home Screen).', 'error');
    }
  });
  const [unpair, unpairing] = useAction(async () => {
    if (push !== 'off') await disablePush(api);
    await api.call('devices.unpairSelf', {});
    api.forgetDevice();
    localStorage.removeItem('pairedHostname');
    onUnpaired();
  });
  return (
    <>
      <div className="phd psettings-h">
        <div className="headrow">
          <BackButton onBack={nav.back} />
          <div className="ttl">Settings</div>
          <button
            type="button"
            className="pround quiet"
            onClick={nav.back}
            aria-label="Done"
            data-testid="ph-settings-done"
          >
            <Icon name="check" size="l" />
          </button>
        </div>
        <SettingsTabs value={pane} onChange={setPane} />
      </div>
      <div className="pbody">
        <div
          className="pscroll pad psettings-body"
          data-testid={pane === 'account' ? 'ph-profile' : 'ph-appearance'}
        >
          {pane === 'appearance' ? (
            <ThemeControl />
          ) : (
            <>
              <div className="row pme">
                <span className="me-btn l">
                  <span className="ring" />
                  <span className="face">
                    <Icon name="user" />
                  </span>
                </span>
                <div>
                  <b>Paired with {api.app?.hostname ?? 'your computer'}</b>
                  <div className="t3 xs">
                    {provider} · connected · {APP_NAME} {api.app?.version}
                  </div>
                </div>
              </div>
              <h3 className="psettings-h3">Device</h3>
              <div className="psettings-box">
                <div className="row">
                  <span className="sm">Notifications</span>
                  <span className="sp" />
                  {push === 'pending' ? (
                    <button
                      type="button"
                      className="btn sm"
                      disabled={toggling}
                      onClick={() => void togglePush()}
                    >
                      Unsubscribe
                    </button>
                  ) : (
                    <Toggle
                      on={push === 'on'}
                      onChange={() => void togglePush()}
                      label="Notifications"
                      disabled={toggling || pushRpc.loading || (!pushSupported() && push === 'off')}
                    />
                  )}
                </div>
                {push === 'pending' && <div className="t3 xs">{approvalHint}</div>}
                {!pushSupported() && <div className="t3 xs">Notifications need the installed app.</div>}
                <NotificationTriggers />
                <button
                  type="button"
                  className="mi psheet psettings-row"
                  onClick={() => setPane('appearance')}
                  data-testid="ph-settings-appearance-row"
                >
                  <Icon name="sun" size="s" />
                  <div className="min0">
                    <b className="sm">Appearance</b>
                  </div>
                  <span className="m">
                    <Icon name="cr" size="s" />
                  </span>
                </button>
              </div>
              <KimiAgentApproval className="row mt-2" testId="ph-kimi-agent-approval" />
              <h3 className="psettings-h3">Connections</h3>
              <div className="psettings-box">
                {integrationsError ? (
                  <button type="button" className="btn sm" onClick={() => void reloadIntegrations()}>
                    Retry loading integrations
                  </button>
                ) : !connectors ? (
                  <span className="sm t2" role="status">
                    Loading integrations…
                  </span>
                ) : connectors.length === 0 ? (
                  <span className="sm t2">No MCP servers configured.</span>
                ) : (
                  <ul className="stack gap-2 p-integrations">
                    {connectors.map((c) => (
                      <li key={c.name} className="row gap-2">
                        <Dot tone="idle" />
                        <span className="grow sm">
                          {c.name}
                          {c.plugin ? ` · ${c.plugin.id} plugin` : ''}
                        </span>
                        <span className="t3 xs">{c.enabled ? 'Configured' : 'Off'}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <p className="t2 sm psettings-note">Manage integrations in {APP_NAME} on your computer.</p>
              <span className="sp pspacer" />
              <button type="button" className="btn lg block danger punpair" onClick={() => setConfirm(true)}>
                Unpair this phone…
              </button>
              {confirm && (
                <ConfirmModal
                  title="Unpair this phone?"
                  glyph="phone"
                  body="You’ll need a new code from the computer to pair again."
                  confirmLabel="Unpair"
                  danger
                  busy={unpairing}
                  onCancel={() => setConfirm(false)}
                  onConfirm={() => void unpair()}
                  confirmTestId="ph-unpair-confirm"
                />
              )}
            </>
          )}
        </div>
      </div>
    </>
  );
}
