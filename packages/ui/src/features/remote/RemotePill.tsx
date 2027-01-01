import { Dot } from '../../design/Dot.tsx';
import { Icon } from '../../design/Icon.tsx';
import { RollingNumber } from '../../design/RollingNumber.tsx';
import { useRemoteStatus } from '../../domains/remote/data.ts';
import { openRemote } from './RemoteOverlay.tsx';

/** Remote-access pill in the top bar: status dot + connected phone count. Opens st-remote. */
export function RemotePill() {
  const s = useRemoteStatus();
  const dot = s.state === 'on' ? 'ok' : s.state === 'starting' ? 'run' : s.state === 'error' ? 'err' : 'idle';
  const name = s.provider === 'cloudflare' ? 'Cloudflare' : s.provider === 'tailscale' ? 'Tailscale' : '';
  const title =
    s.state === 'on'
      ? `Remote access: ${name}, ${s.connectedDevices} device${s.connectedDevices === 1 ? '' : 's'} connected`
      : s.state === 'starting'
        ? `Remote access: starting ${name}…`
        : s.state === 'error'
          ? `Remote access: ${s.error ?? 'error'}`
          : 'Remote access: off';
  return (
    <button
      type="button"
      className="pill ghost desk"
      title={title}
      aria-label={title}
      onClick={() => openRemote()}
      data-testid="remote-pill"
    >
      <Dot tone={dot} />
      <Icon name="phone" size="s" />
      {s.state === 'on' && s.connectedDevices > 0 && (
        <span className="n">
          <RollingNumber value={s.connectedDevices} />
        </span>
      )}
    </button>
  );
}
