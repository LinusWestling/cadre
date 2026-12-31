import { SettingsGroup } from '../../design/layout.tsx';
import { useAutomations } from '../../domains/automations/data.ts';
import { IssueGrant } from '../../domains/automations/IssueGrant.tsx';

export function IssueAccess() {
  const { access, setAccess, busy, error, loaded, confirmed, retry } = useAutomations();
  // A refresh keeps what is shown and holds writes back until the daemon has confirmed it again.
  const disabled = busy || !confirmed;
  return (
    <SettingsGroup title="Issue polling">
      <div className="settings-block t2 sm">
        Schedules use read access separate from MCP tools in chats and automation drafts.
      </div>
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
        <IssueGrant
          service="github"
          granted={loaded ? access.github : error ? null : undefined}
          disabled={disabled}
          setAccess={setAccess}
        />
      </div>
      <div className="settings-row">
        <div className="stack grow">
          <b>Sentry</b>
          <span className="t3 xs">
            {loaded
              ? access.sentry
                ? 'Token saved · Read only'
                : 'Disconnected · No issue reads'
              : 'Unresolved issues'}
          </span>
        </div>
        <IssueGrant
          service="sentry"
          manage
          busy={busy}
          granted={loaded ? access.sentry : error ? null : undefined}
          disabled={disabled}
          setAccess={setAccess}
        />
      </div>
    </SettingsGroup>
  );
}
