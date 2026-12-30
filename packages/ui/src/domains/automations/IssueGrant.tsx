import { useState } from 'react';
import { Toggle } from '../../design/controls.tsx';
import { ConfirmModal, Modal } from '../../design/Modal.tsx';
import type { useAutomations } from './data.ts';

export type SaveGrant = ReturnType<typeof useAutomations>['setAccess'];

/** Both surfaces use the same permission controls. Credentials stay in the token form, never the schedule draft. */
export function IssueGrant({
  service,
  granted,
  disabled,
  setAccess,
  manage = false,
  busy = false,
}: {
  service: Parameters<SaveGrant>[0]['service'];
  granted: boolean | null | undefined;
  disabled: boolean;
  setAccess: SaveGrant;
  manage?: boolean;
  busy?: boolean;
}) {
  if (granted == null)
    return <span className="t2 sm">{granted === null ? 'Unavailable' : 'Checking access…'}</span>;
  if (service === 'github')
    return (
      <Toggle
        label="Allow GitHub issue reads for all automations"
        on={granted}
        disabled={disabled}
        onChange={(enabled) => void setAccess({ service, enabled })}
      />
    );
  if (granted && !manage) return <span className="sm t2">Token saved</span>;
  return <SentryToken busy={busy} granted={granted} disabled={disabled} setAccess={setAccess} />;
}

function SentryToken({
  busy,
  granted,
  disabled,
  setAccess,
}: {
  busy: boolean;
  granted: boolean;
  disabled: boolean;
  setAccess: SaveGrant;
}) {
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [value, setValue] = useState('');
  const close = () => {
    setValue('');
    setEditing(false);
  };
  return (
    <>
      {granted && (
        <button type="button" className="btn sm" disabled={disabled} onClick={() => setRemoving(true)}>
          Disconnect
        </button>
      )}
      <button type="button" className="btn sm" disabled={disabled} onClick={() => setEditing(true)}>
        {granted ? 'Replace token' : 'Connect'}
      </button>
      {editing && (
        <Modal origin={null} title="Sentry issue access" onClose={close} size="s">
          <form
            className="stack gap-3"
            onSubmit={async (e) => {
              e.preventDefault();
              e.stopPropagation();
              if (disabled || !value.trim()) return;
              if (await setAccess({ service: 'sentry', token: value.trim() })) close();
            }}
          >
            <label className="stack gap-2">
              Read-only token
              <input
                className="in"
                type="password"
                autoComplete="off"
                maxLength={4096}
                required
                value={value}
                onChange={(e) => setValue(e.target.value)}
              />
            </label>
            <span className="t2 sm">
              Stored locally for all schedules that read issues from sentry.io. This token is separate from
              MCP access.
            </span>
            <div className="row gap-2">
              <span className="sp" />
              <button type="button" className="btn" onClick={close}>
                Cancel
              </button>
              <button type="submit" className="btn pri" disabled={disabled || !value.trim()}>
                Save token
              </button>
            </div>
          </form>
        </Modal>
      )}
      {removing && (
        <ConfirmModal
          title="Disconnect Sentry?"
          body="Scheduled issue reads will stop until you reconnect."
          danger
          confirmLabel="Disconnect"
          busy={busy}
          confirmDisabled={disabled}
          onCancel={() => setRemoving(false)}
          onConfirm={async () => {
            if (await setAccess({ service: 'sentry', token: null })) setRemoving(false);
          }}
        />
      )}
    </>
  );
}
