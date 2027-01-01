import { StatusNote } from '../../design/StatusNote.tsx';

export function SettingsReadStatus({
  error,
  reload,
}: {
  error: Error | undefined;
  reload: () => Promise<unknown>;
}) {
  return (
    <div className="settings-block">
      {error ? (
        <StatusNote title="Couldn’t load settings" tone="error">
          <div className="row wrap gap-2">
            {error.message}
            <button type="button" className="btn sm" onClick={() => void reload().catch(() => {})}>
              Retry
            </button>
          </div>
        </StatusNote>
      ) : (
        <span className="sm t2" role="status">
          Loading settings…
        </span>
      )}
    </div>
  );
}
