import { APP_NAME, type SubscriptionDevice } from '@aieditor/shared';
import { useState } from 'react';
import { useAction } from '../../api/action.ts';
import { useNow } from '../../design/hooks/useNow.ts';
import { SettingsGroup, SettingsRow } from '../../design/layout.tsx';
import { ConfirmModal } from '../../design/Modal.tsx';
import type { SubscriptionHere } from '../../domains/account/data.ts';
import { SubscriptionRows } from '../../domains/account/SubscriptionRows.tsx';
import { accountRows, type DeviceRow, deviceRows } from '../../domains/account/subscriptionLogic.ts';
import { useApp } from '../../state/app.tsx';

/** The subscription of the account and its devices. Nothing while nothing is sold, or nobody is signed in. */
export function AccountSubscription({ here }: { here: SubscriptionHere }) {
  const now = useNow(60_000);
  const { sub } = here;
  if (!sub) return null;
  const rows = accountRows(sub, now, !!here.unopened);
  return (
    <>
      {rows.length > 0 && (
        <SettingsGroup title={`${APP_NAME} Connect`}>
          <SubscriptionRows rows={rows} here={here} />
        </SettingsGroup>
      )}
      {sub.devices.length > 0 && <Devices devices={sub.devices} now={now} />}
    </>
  );
}

function Devices({ devices, now }: { devices: SubscriptionDevice[]; now: number }) {
  const { api } = useApp();
  const [asking, setAsking] = useState<DeviceRow>();
  const [remove, removing] = useAction(async (id: string) => {
    await api.call('account.devices.remove', { id });
    setAsking(undefined);
  });
  const rows = deviceRows(devices, now);
  // Removed meanwhile, on the website or on another computer.
  if (asking && !rows.some(({ id }) => id === asking.id)) setAsking(undefined);
  return (
    <SettingsGroup title="Three devices">
      {rows.map((row) => (
        <SettingsRow key={row.id} label={row.name} hint={row.added} testId="subscription-device">
          {!row.here && (
            <button
              type="button"
              className="btn sm ghost"
              aria-label={`Remove ${row.name}`}
              onClick={() => setAsking(row)}
            >
              Remove
            </button>
          )}
        </SettingsRow>
      ))}
      {asking && (
        <ConfirmModal
          origin={null}
          title={`Remove ${asking.name}?`}
          body={`${asking.added}. It can’t use Connect any more, and you can add another device. It may work for up to three days.`}
          confirmLabel={removing ? 'Removing…' : 'Remove'}
          danger
          busy={removing}
          onConfirm={() => void remove(asking.id)}
          onCancel={() => setAsking(undefined)}
          testId="remove-device"
        />
      )}
    </SettingsGroup>
  );
}
