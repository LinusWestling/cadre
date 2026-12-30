import { APP_NAME } from '@aieditor/shared';
import { useState } from 'react';
import { useAction } from '../../api/action.ts';
import { SettingsGroup } from '../../design/layout.tsx';
import { ConfirmModal } from '../../design/Modal.tsx';
import type { useConnectEnrollment } from '../../domains/remote/data.ts';
import { useApp } from '../../state/app.tsx';
import { PairPanel } from './PairPanel.tsx';

export function ConnectSetup({ data, reload }: ReturnType<typeof useConnectEnrollment>) {
  const { api } = useApp();
  const [invitation, setInvitation] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [run, busy] = useAction(async (action: 'link' | 'remove' | 'restart') => {
    await api.call(
      'connect.enrollment',
      action === 'link' ? { action, invitation: invitation.trim() } : { action },
    );
    setInvitation('');
    setConfirm(false);
    reload();
  });
  if (!data) return null;
  return (
    <SettingsGroup title={`${APP_NAME} Connect · private beta`}>
      <div className="settings-block stack gap-3">
        <span className="t3 sm">
          The complimentary managed relay works while this computer is awake and online.
        </span>
        {data.state === 'off' ? (
          <>
            <label className="stack gap-2 sm">
              Copy the invitation from Connect on your iPhone. Check that it matches before linking.
              <span className="in mono">
                <input
                  autoComplete="off"
                  spellCheck={false}
                  value={invitation}
                  maxLength={89}
                  placeholder="Phone invitation"
                  onChange={(e) => setInvitation(e.target.value)}
                />
              </span>
            </label>
            {invitation && <div className="sm mono connect-pin">{invitation.trim()}</div>}
            <div className="row">
              <button
                type="button"
                className="btn sm pri"
                disabled={busy || invitation.trim().length !== 89}
                onClick={() => void run('link')}
              >
                Link this phone
              </button>
            </div>
          </>
        ) : (
          <>
            {data.state === 'waiting' && data.desktopId && (
              <PairPanel key={data.desktopId} desktopId={data.desktopId} onPaired={reload} />
            )}
            {data.state === 'paired' && <b>Phone paired</b>}
            {data.needsAccess && <span className="warn-t">Check your beta access, then reconnect.</span>}
            {data.state === 'unavailable' && (
              <span className="warn-t">Check beta access and secure storage before pairing again.</span>
            )}
            <div className="row">
              {(data.state === 'paired' || data.needsAccess) && (
                <button type="button" className="btn sm" disabled={busy} onClick={() => void run('restart')}>
                  Reconnect
                </button>
              )}
              <button
                type="button"
                className="btn sm ghost danger"
                disabled={busy}
                onClick={() => setConfirm(true)}
              >
                Remove Connect pairing
              </button>
            </div>
            {confirm && (
              <ConfirmModal
                title="Remove Connect pairing?"
                body="This stops Connect and retires its keys. To replace the phone, start again with a new invitation. Other connections stay saved."
                glyph="phone"
                danger
                confirmLabel="Remove"
                busy={busy}
                onConfirm={() => void run('remove')}
                onCancel={() => setConfirm(false)}
              />
            )}
          </>
        )}
      </div>
    </SettingsGroup>
  );
}
