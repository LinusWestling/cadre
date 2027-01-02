import type { PairedDevice } from '@aieditor/shared';
import { useState } from 'react';
import { useAction } from '../../api/action.ts';
import { useSavedSwitch } from '../../api/savedSwitch.ts';
import { IconButton, SwitchFailed, Toggle } from '../../design/controls.tsx';
import { useNow } from '../../design/hooks/useNow.ts';
import { Icon } from '../../design/Icon.tsx';
import { SettingsGroup, SettingsRow } from '../../design/layout.tsx';
import { ConfirmModal, Modal } from '../../design/Modal.tsx';
import { Menu } from '../../design/Popover.tsx';
import { lastSeen, useDevices } from '../../domains/remote/data.ts';
import { useApp } from '../../state/app.tsx';
import { overlays } from '../../state/overlays.ts';
import { ConnectAccessRow } from './ConnectSettings.tsx';

/** The top bar opens a small dialog. Settings also includes each phone's access controls. */
export function Phones({ onPair, onClose }: { onPair: () => void; onClose?: () => void }) {
  const { api, toast } = useApp();
  const { list, loading, error, reload } = useDevices();
  const [selected, setSelected] = useState<string | null>(null);
  const phone = list.find((d) => d.id === selected);
  const [unpair, busy] = useAction(async (device: PairedDevice) => {
    await api.call('devices.revoke', { deviceId: device.id });
    toast(`${device.name} unpaired`);
    setSelected(null);
  });
  const now = useNow(
    60_000,
    list.some((d) => !d.connected && !!d.lastSeenAt),
  );
  const empty = !loading && !error && !list.length;
  const pair = (
    <button
      type="button"
      className={empty ? 'btn pri' : 'btn'}
      disabled={loading}
      onClick={onPair}
      data-testid="pair-btn"
    >
      <Icon name="plus" size="s" /> Pair phone
    </button>
  );
  const rows = loading ? (
    <div className="settings-block t3 sm" role="status">
      Loading phones…
    </div>
  ) : error ? (
    <SettingsRow label={<span className="warn-t">{error.message}</span>}>
      <button type="button" className="btn sm" onClick={reload}>
        Retry
      </button>
    </SettingsRow>
  ) : empty ? (
    <div className="settings-block t2 sm">No phones paired</div>
  ) : (
    list.map((device) => (
      <div className="phone-entry" key={device.id}>
        <PhoneRow device={device} now={now} onUnpair={() => setSelected(device.id)} />
        {!onClose && device.connect && <ConnectAccessRow device={device} />}
      </div>
    ))
  );
  return (
    <>
      {onClose ? (
        <Modal
          title="Phones"
          actions={pair}
          size="s"
          className="rmodal phones"
          closeButton
          onClose={onClose}
          testId="remote-overlay"
        >
          <div className="settings-surface">{rows}</div>
          <button
            type="button"
            className="btn ghost phone-settings"
            onClick={() => {
              onClose();
              overlays.openSettings('remote');
            }}
          >
            Connection settings <Icon name="cr" />
          </button>
        </Modal>
      ) : (
        <SettingsGroup title="Phones" action={pair}>
          {rows}
        </SettingsGroup>
      )}
      {phone && (
        <ConfirmModal
          title={`Unpair “${phone.name}”?`}
          body="This device will lose access and stop receiving notifications. Pairing again requires a new code."
          glyph={phone.kind === 'installed-app' ? 'phone' : 'monitor'}
          glyphTone="bad"
          confirmLabel={busy ? 'Unpairing…' : 'Unpair'}
          danger
          busy={busy}
          onConfirm={() => void unpair(phone)}
          onCancel={() => setSelected(null)}
          testId="revoke-modal"
          confirmTestId="revoke-confirm"
        />
      )}
    </>
  );
}

function PhoneRow({ device, now, onUnpair }: { device: PairedDevice; now: number; onUnpair: () => void }) {
  const { api } = useApp();
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const { on, flip, failed } = useSavedSwitch(
    `device-notifications:${device.id}`,
    !!device.notificationsAllowed,
    (allowed) => api.call('devices.allowNotifications', { deviceId: device.id, allowed }),
  );
  const check = on && !device.push;
  return (
    <>
      <div className="settings-block row phone-identity" data-testid="device-row">
        <Icon name={device.kind === 'installed-app' ? 'phone' : 'monitor'} size="l" />
        <div className="grow">
          <div className="b lg ell" title={device.name}>
            {device.name}
          </div>
          <div className="sm t2">{lastSeen(device, now)}</div>
        </div>
        {device.revokePending ? (
          <button type="button" className="btn sm danger" onClick={onUnpair}>
            Retry unpairing
          </button>
        ) : (
          <>
            <span className="row gap-1 sm phone-paired">
              <Icon name="check" size="s" />
              Paired
            </span>
            <IconButton
              icon="more"
              label={`Options for ${device.name}`}
              ghost
              aria-haspopup="menu"
              aria-expanded={!!anchor}
              onClick={(event) => setAnchor(anchor ? null : event.currentTarget)}
            />
            {anchor && (
              <Menu
                anchor={anchor}
                align="right"
                width={164}
                onClose={() => setAnchor(null)}
                items={[{ label: 'Unpair…', danger: true, run: onUnpair }]}
              />
            )}
          </>
        )}
      </div>
      {!device.revokePending && (
        <div className="settings-block stack">
          <div className="row wrap phone-notifications">
            <Icon name="bell" />
            <span className="grow">Notifications</span>
            <span className={check ? 'warn-t sm' : 'sm'}>{check ? 'Check phone' : on ? 'On' : 'Off'}</span>
            <Toggle on={on} label={`Allow notifications on ${device.name}`} onChange={flip} />
          </div>
          <SwitchFailed failed={failed} />
        </div>
      )}
    </>
  );
}
