import { APP_NAME } from '@aieditor/shared';
import { useEffect, useState } from 'react';
import { useAction } from '../../api/action.ts';
import { useRpc } from '../../api/hooks.ts';
import { Toggle } from '../../design/controls.tsx';
import { Icon } from '../../design/Icon.tsx';
import { ConfirmModal } from '../../design/Modal.tsx';
import { useRemoteStatus } from '../../domains/remote/data.ts';
import { NotificationTriggers } from '../../domains/remote/NotificationTriggers.tsx';
import { KimiAgentApproval } from '../../domains/settings/KimiAgentApproval.tsx';
import { ThemeControl } from '../../domains/settings/ThemeControl.tsx';
import { useApp } from '../../state/app.tsx';
import { BackButton } from './PhoneHeader.tsx';
import type { PhoneNav } from './PhoneMain.tsx';
import { disablePush, enablePush, pushSupported } from './push.ts';

/** ph-profile: this device, notifications, theme, approvals and unpair. */
export function ProfilePage({ nav, onUnpaired }: { nav: PhoneNav; onUnpaired: () => void }) {
  const { api, toast } = useApp();
  const remote = useRemoteStatus();
  const pushRpc = useRpc('push.status', {});
  const [push, setPush] = useState(false);
  const [confirm, setConfirm] = useState(false);
  useEffect(() => {
    if (pushRpc.data) setPush(pushRpc.data.subscribed);
  }, [pushRpc.data]);
  const provider =
    remote.provider === 'cloudflare'
      ? 'Cloudflare'
      : remote.provider === 'tailscale'
        ? 'Tailscale'
        : 'Local network';
  const [togglePush, toggling] = useAction(async () => {
    if (push) {
      await disablePush(api);
      setPush(false);
    } else {
      const r = await enablePush(api);
      setPush(r === 'on');
      if (r === 'denied') toast('Notifications are blocked in this phone’s settings.', 'error');
      if (r === 'unsupported') toast('Notifications need the installed app (Add to Home Screen).', 'error');
    }
  });
  const [unpair, unpairing] = useAction(async () => {
    if (push) await disablePush(api);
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
            <Toggle
              on={push}
              onChange={() => void togglePush()}
              label="Notifications"
              disabled={toggling || (!pushSupported() && !push)}
            />
          </div>
          {!pushSupported() && <div className="t3 xs">Notifications need the installed app.</div>}
          <NotificationTriggers />
          <ThemeControl />
          <KimiAgentApproval className="row mt-2" testId="ph-kimi-agent-approval" />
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
