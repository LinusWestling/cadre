import type { AccountSubscription, WaitingPhone } from '@aieditor/shared';
import { useState } from 'react';
import { useAction } from '../../api/action.ts';
import { useApiContext } from '../../api/context.ts';
import { ChoiceRow } from '../../design/controls.tsx';
import { useNow } from '../../design/hooks/useNow.ts';
import { Modal } from '../../design/Modal.tsx';
import { isMac } from '../../state/desktop.ts';
import { deviceRows } from './subscriptionLogic.ts';

/** All three places are taken: which device goes for the new one? `phone`: the new one. Without it this computer. */
export function ReplaceDevice({
  sub,
  phone,
  onClose,
  onDone = onClose,
}: {
  sub: AccountSubscription;
  phone?: WaitingPhone | undefined;
  onClose: () => void;
  onDone?: () => void;
}) {
  const { api } = useApiContext();
  const now = useNow(60_000);
  const [chosen, setChosen] = useState<string>();
  const rows = deviceRows(sub.devices, now);
  const [replace, busy] = useAction(async (id: string) => {
    await api.call('account.devices.add', { replace: id, ...(phone && { deviceId: phone.deviceId }) });
    onDone();
  });
  const choice = rows.find(({ id }) => id === chosen)?.id;
  return (
    <Modal
      title="You already have three devices"
      origin={null}
      size="s"
      onClose={() => {
        if (!busy) onClose();
      }}
      testId="replace-device"
      footer={
        <>
          <button type="button" className="btn ghost" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn pri"
            disabled={busy || !choice}
            aria-busy={busy}
            onClick={() => choice && void replace(choice)}
          >
            {busy ? 'Replacing…' : 'Replace'}
          </button>
        </>
      }
    >
      <div className="stack gap-3">
        <span className="t2 sm">
          Which one should {phone?.name ?? (isMac ? 'this Mac' : 'this computer')} replace?
        </span>
        <div className="stack gap-2" role="radiogroup" aria-label="Device to replace">
          {rows.map(({ id, name, added, here }) => (
            <ChoiceRow
              key={id}
              on={id === choice}
              label={name}
              description={here ? undefined : added}
              disabled={busy}
              onClick={() => setChosen(id)}
            />
          ))}
        </div>
        <span className="t3 xs">The old one may work for up to three days.</span>
      </div>
    </Modal>
  );
}
