import { useState } from 'react';
import { SettingsGroup } from '../../design/layout.tsx';
import { ConfirmModal, Modal } from '../../design/Modal.tsx';
import { useAutomations } from '../../domains/automations/data.ts';
import { GitHubIssueSwitch } from '../../domains/automations/GitHubIssueSwitch.tsx';

export function IssueAccess() {
  const { access, setAccess, busy, error, loaded, confirmed, retry } = useAutomations();
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [value, setValue] = useState('');
  const close = () => {
    setValue('');
    setEditing(false);
  };
  // A refresh keeps what is shown and holds writes back until the daemon has confirmed it again.
  const disabled = busy || !confirmed;
  return (
    <SettingsGroup title="Issue polling">
      {error && (
        <div className="settings-block warn-t" role="alert">
          {error}{' '}
          <button type="button" className="btn sm" onClick={retry}>
            Retry
          </button>
        </div>
      )}
      <div className="settings-row">
        <div className="stack grow">
          <b>GitHub</b>
          <span className="t3 xs">Read open issues using the GitHub CLI.</span>
        </div>
        <GitHubIssueSwitch
          granted={loaded ? access.github : error ? null : undefined}
          busy={disabled}
          onChange={(enabled) => void setAccess({ service: 'github', enabled })}
        />
      </div>
      <div className="settings-row">
        <div className="stack grow">
          <b>Sentry</b>
          <span className="t3 xs">{access.sentry ? 'Token saved · ' : ''}Unresolved issues</span>
        </div>
        {access.sentry && (
          <button type="button" className="btn sm" disabled={disabled} onClick={() => setRemoving(true)}>
            Disconnect
          </button>
        )}
        <button type="button" className="btn sm" disabled={disabled} onClick={() => setEditing(true)}>
          {access.sentry ? 'Replace token' : 'Connect'}
        </button>
      </div>
      {editing && (
        <Modal title="Sentry issue access" onClose={close} size="s">
          <form
            className="stack gap-3"
            onSubmit={async (e) => {
              e.preventDefault();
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
            <span className="t2 sm">Stored locally. Scheduled reads use sentry.io.</span>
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
          busy={disabled}
          onCancel={() => setRemoving(false)}
          onConfirm={async () => {
            if (await setAccess({ service: 'sentry', token: null })) setRemoving(false);
          }}
        />
      )}
    </SettingsGroup>
  );
}
