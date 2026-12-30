import { useAction } from '../../api/action.ts';
import { useApp } from '../../state/app.tsx';
import { useIssueSync } from './data.ts';

export function IssueSubscriptions({
  github,
  locked = false,
  settings = false,
}: {
  github?: string;
  locked?: boolean;
  settings?: boolean;
}) {
  const rowClass = settings ? 'settings-row' : 'plan-row wrap';
  const { api } = useApp();
  const { value, error, reload } = useIssueSync();
  const [change, pending] = useAction(async (repo: string, action: 'enable' | 'disable' | 'now') =>
    api.call('plan.syncIssues', { repo, action }),
  );
  if (error)
    return (
      <button type="button" className="btn" onClick={() => void reload()}>
        Retry loading automatic imports
      </button>
    );
  if (!value) return <span role="status">Checking automatic imports…</span>;
  const offer = github && !value.some((f) => f.repo === github);
  if (!offer && !value.length) return null;
  return (
    <>
      {offer && github && (
        <div className={rowClass}>
          <span className="grow">{github}</span>
          <button
            type="button"
            className="btn"
            disabled={locked || pending}
            onClick={() => change(github, 'enable')}
          >
            {settings ? 'Enable imports' : 'Enable'}
          </button>
        </div>
      )}
      {value.map((f) => (
        <div key={f.repo} className={rowClass}>
          <div className="grow">
            <b>{f.repo}</b>
            <div className="sm t2" role="status">
              {f.busy
                ? 'Syncing…'
                : (f.error ??
                  (f.lastSync
                    ? 'Last sync ' + new Date(f.lastSync).toLocaleString() + ' · ' + f.added + ' added'
                    : 'Waiting to sync'))}
            </div>
          </div>
          <button
            type="button"
            className="btn"
            disabled={locked || pending || f.busy}
            aria-label={'Sync ' + f.repo + ' now'}
            onClick={() => change(f.repo, 'now')}
          >
            {f.error ? 'Retry' : 'Sync now'}
          </button>
          <button
            type="button"
            className="btn ghost"
            disabled={locked || pending}
            aria-label={'Disable imports from ' + f.repo}
            onClick={() => change(f.repo, 'disable')}
          >
            Disable
          </button>
        </div>
      ))}
    </>
  );
}
