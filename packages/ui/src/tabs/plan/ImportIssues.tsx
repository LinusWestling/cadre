import { type PlanIssue, type PlanTodo, unseenImports } from '@aieditor/shared';
import { useState } from 'react';
import { useAction } from '../../api/action.ts';
import { ChoiceRow } from '../../design/controls.tsx';
import { Modal } from '../../design/Modal.tsx';
import { useIssueSource, useIssues } from '../../domains/git/data.ts';
import { useIssueSync } from '../../domains/plan/data.ts';
import { useApp } from '../../state/app.tsx';
export function ImportIssues({ items, close }: { items: PlanTodo[]; close: () => void }) {
  const { api, repo, toast } = useApp();
  const source = useIssueSource(repo?.kind === 'repo' ? repo.id : undefined);
  const [override, change] = useState<string>();
  const [query, search] = useState('');
  const github = override ?? source.data ?? '';
  const [params, submit] = useState<{ github: string; query: string; limit: number }>();
  const request = params ?? (override === undefined && github ? { github, query: '', limit: 30 } : null);
  const { data, loading, error, reload } = useIssues(request);
  const [selected, select] = useState<PlanIssue[]>([]);
  const existing = new Set(items.map((x) => x.source?.key));
  const fresh = unseenImports(selected, existing);
  const [save, busy] = useAction(async () => {
    const result = await api.call('plan.importIssues', { issues: fresh });
    toast(result.added + ' added · ' + result.skipped + ' skipped');
    close();
  });
  return (
    <Modal
      title="Import from GitHub"
      onClose={() => {
        if (!busy) close();
      }}
      footer={
        <>
          <button type="button" className="btn ghost" onClick={close} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="btn pri" onClick={() => save()} disabled={!fresh.length || busy}>
            {busy ? 'Importing…' : 'Import selected (' + fresh.length + ')'}
          </button>
        </>
      }
    >
      <div className="plan-stack">
        <form
          className="plan-stack"
          onSubmit={(e) => {
            e.preventDefault();
            if (request?.github === github && request.query === query && request.limit === 30) reload();
            else submit({ github, query, limit: 30 });
          }}
        >
          <label className="plan-label">
            github.com
            <input
              className="plan-input"
              value={github}
              placeholder="owner/repository"
              disabled={busy}
              onChange={(e) => {
                change(e.target.value);
                submit(undefined);
                select([]);
              }}
            />
          </label>
          <div className="plan-row">
            <input
              className="plan-input"
              value={query}
              aria-label="Search open issues"
              placeholder="Search open issues"
              onChange={(e) => search(e.target.value)}
              maxLength={200}
            />
            <button type="submit" className="btn" disabled={busy || !/^[\w-]+\/[\w.-]+$/.test(github)}>
              Search
            </button>
          </div>
        </form>
        <AutomaticImports
          github={request && data && !error && !loading ? request.github.toLowerCase() : undefined}
          locked={busy}
        />
        {!request ? (
          <span className="t2">Enter a GitHub repository to see open issues.</span>
        ) : error ? (
          <div role="alert">
            {error.message}{' '}
            <button type="button" className="btn" onClick={reload}>
              Retry
            </button>
          </div>
        ) : loading ? (
          <span role="status">Loading issues…</span>
        ) : !data?.issues.length ? (
          <span>No open issues found.</span>
        ) : (
          <div className="plan-issues">
            {data.issues.map((issue) => {
              const imported = existing.has(issue.key);
              const chosen = fresh.some((x) => x.key === issue.key);
              return (
                <ChoiceRow
                  key={issue.key}
                  label={issue.title}
                  multi
                  on={chosen || imported}
                  disabled={busy || imported}
                  description={'#' + issue.number + (imported ? ' · Already imported' : '')}
                  onClick={() =>
                    select(chosen ? fresh.filter((x) => x.key !== issue.key) : [...fresh, issue])
                  }
                />
              );
            })}
            {data.more && request.limit < 200 && (
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => submit({ ...request, limit: Math.min(200, request.limit + 30) })}
              >
                Load more
              </button>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}

function AutomaticImports({ github, locked }: { github?: string; locked: boolean }) {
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
    <section className="plan-sync" aria-label="Automatic imports">
      <b>Automatic imports</b>
      <div className="t2 sm">
        All new open issues go to global To-do every 15 minutes while the desktop app runs. Search filters
        only affect manual imports.
      </div>
      {offer && github && (
        <div className="plan-row wrap">
          <span className="grow">{github}</span>
          <button
            type="button"
            className="btn"
            disabled={locked || pending}
            onClick={() => change(github, 'enable')}
          >
            Enable
          </button>
        </div>
      )}
      {value.map((f) => (
        <div key={f.repo} className="plan-row wrap">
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
    </section>
  );
}
