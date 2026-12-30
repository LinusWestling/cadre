import { APP_NAME } from '@aieditor/shared';
import { useState } from 'react';
import { useAction } from '../../api/action.ts';
import { useEvent, useRpc } from '../../api/hooks.ts';
import { Toggle } from '../../design/controls.tsx';
import { Dot } from '../../design/Dot.tsx';
import { Icon } from '../../design/Icon.tsx';
import { SettingsGroup } from '../../design/layout.tsx';
import { ConfirmModal } from '../../design/Modal.tsx';
import { useConnectorList } from '../../domains/connectors/data.ts';
import { useRemoteStatus } from '../../domains/remote/data.ts';
import { approvalHint, pushStatus } from '../../domains/remote/logic.ts';
import { NotificationTriggers } from '../../domains/remote/NotificationTriggers.tsx';
import { KimiAgentApproval } from '../../domains/settings/KimiAgentApproval.tsx';
import { ThemeControl } from '../../domains/settings/ThemeControl.tsx';
import { useApp } from '../../state/app.tsx';
import type { PhoneNav } from './nav.ts';
import { BackButton } from './PhoneHeader.tsx';
import { disablePush, enablePush, pushSupported } from './push.ts';

/** ph-profile: this device, notifications, theme, approvals and unpair. */
export function ProfilePage({ nav, onUnpaired }: { nav: PhoneNav; onUnpaired: () => void }) {
  const { api, toast } = useApp();
  const remote = useRemoteStatus();
  const { connectors, error: integrationsError, reload: reloadIntegrations } = useConnectorList();
  const pushRpc = useRpc('push.status', {});
  useEvent('push.permissionChanged', pushRpc.reload);
  const push = pushStatus(!!pushRpc.data?.subscribed, pushRpc.data?.allowed);
  const [confirm, setConfirm] = useState(false);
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
      <div className="phd">
        <BackButton onBack={nav.back} />
        <div className="ttl grow">Account</div>
      </div>
      <div className="pbody">
        <div className="pscroll pad gap-2" data-testid="ph-profile">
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
          <div className="row">
            <span className="sm">Notifications</span>
            <span className="sp" />
            {push === 'pending' ? (
              <button type="button" className="btn sm" disabled={toggling} onClick={() => void togglePush()}>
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
          <ThemeControl />
          <KimiAgentApproval className="row mt-2" testId="ph-kimi-agent-approval" />
          <SettingsGroup title="Integrations">
            <div className="settings-block stack gap-2">
              <span className="sm t2">Manage integrations in {APP_NAME} on your computer.</span>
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
          </SettingsGroup>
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
        </div>
      </div>
    </>
  );
}
