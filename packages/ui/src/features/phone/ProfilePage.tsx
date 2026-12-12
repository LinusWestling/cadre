import { APP_NAME, type ThemePref } from '@aieditor/shared';
import { useEffect, useState } from 'react';
import { useRpc } from '../../api/hooks.ts';
import { Segmented, Toggle } from '../../design/controls.tsx';
import { Icon } from '../../design/Icon.tsx';
import { KimiAgentApproval } from '../../domains/settings/KimiAgentApproval.tsx';
import { useUsage } from '../../domains/usage/data.ts';
import { ProviderUsageRows } from '../../domains/usage/ProviderUsageRows.tsx';
import { useApp } from '../../state/app.tsx';
import { BackButton } from './PhoneHeader.tsx';
import type { PhoneNav } from './PhoneMain.tsx';
import { disablePush, enablePush, pushSupported } from './push.ts';

/** ph-profile: providers (read-only), this device, theme, notifications, unpair. */
export function ProfilePage({ nav, onUnpaired }: { nav: PhoneNav; onUnpaired: () => void }) {
  const { api, theme, setTheme, toast } = useApp();
  const { usage, settings } = useUsage();
  const remote = useRpc('remote.status', {});
  const pushRpc = useRpc('push.status', {});
  const [push, setPush] = useState(false);
  const [confirm, setConfirm] = useState(false);
  useEffect(() => {
    if (pushRpc.data) setPush(pushRpc.data.subscribed);
  }, [pushRpc.data]);
  const provider =
    remote.data?.provider === 'cloudflare'
      ? 'Cloudflare'
      : remote.data?.provider === 'tailscale'
        ? 'Tailscale'
        : 'Local network';
  const themes: Array<{ value: ThemePref; label: string }> = [
    { value: 'system', label: 'System' },
    { value: 'dark', label: 'Dark' },
    { value: 'light', label: 'Light' },
  ];
  const togglePush = async () => {
    try {
      if (push) {
        await disablePush(api);
        setPush(false);
      } else {
        const r = await enablePush(api);
        setPush(r === 'on');
        if (r === 'denied') toast('Notifications are blocked in this phone’s settings.', 'error');
        if (r === 'unsupported') toast('Notifications need the installed app (Add to Home Screen).', 'error');
      }
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };
  const unpair = async () => {
    try {
      await disablePush(api).catch(() => {});
      await api.call('devices.unpairSelf', {});
    } catch {
      /* the socket closes as part of unpairing */
    }
    api.forgetDevice();
    localStorage.removeItem('pairedHostname');
    onUnpaired();
  };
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
          <div className="cap">Providers</div>
          <ProviderUsageRows usage={usage} warnAt={settings?.usageWarnPct ?? 90} />
          <KimiAgentApproval className="row mt-2" testId="ph-kimi-agent-approval" />
          <div className="row mt-2">
            <span className="sm">Theme</span>
            <span className="sp" />
            <Segmented value={theme} options={themes} onChange={setTheme} ariaLabel="Theme" />
          </div>
          <div className="row">
            <span className="sm">Notifications</span>
            <span className="sp" />
            <Toggle
              on={push}
              onChange={() => void togglePush()}
              label="Notifications"
              disabled={!pushSupported() && !push}
            />
          </div>
          {!pushSupported() && <div className="t3 xs">Notifications need the installed app.</div>}
          <span className="sp pspacer" />
          {confirm ? (
            <div className="card pad stack">
              <div className="sm">
                Unpair this phone? You’ll need a new code from the computer to pair again.
              </div>
              <div className="row">
                <button type="button" className="btn grow" onClick={() => setConfirm(false)}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn danger fillb grow"
                  onClick={unpair}
                  data-testid="ph-unpair-confirm"
                >
                  Unpair
                </button>
              </div>
            </div>
          ) : (
            <button type="button" className="btn lg block danger punpair" onClick={() => setConfirm(true)}>
              Unpair this phone
            </button>
          )}
        </div>
      </div>
    </>
  );
}
