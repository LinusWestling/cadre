import { type PlanIssue, type PlanTodo, unseenImports } from '@aieditor/shared';
import { useState } from 'react';
import { useAction } from '../../api/action.ts';
import { ChoiceRow } from '../../design/controls.tsx';
import { Modal } from '../../design/Modal.tsx';
import { useApp } from '../../state/app.tsx';
import { overlays } from '../../state/overlays.ts';
import { useIssueSource, useIssues } from '../git/data.ts';
import { useSettings } from '../settings/data.ts';
import { IssueSubscriptions } from './IssueSubscriptions.tsx';
import { pollFrequency } from './logic.ts';
import { RepoPicker } from './RepoPicker.tsx';
export function ImportIssues({
  items,
  close,
  onAdded,
}: {
  onAdded: (id: string) => void;
  items: PlanTodo[];
  close: () => void;
}) {
  const { api, repo, toast } = useApp();
  const [link, setLink] = useState('');
  const { settings } = useSettings();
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
    const result = await api.call('plan.importIssues', { issues: fresh, repoId: link || null });
    if (result.added) onAdded(link);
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
        <div className="plan-label">
          Link imported to-dos to
          <RepoPicker value={link} disabled={busy} onChange={setLink} />
        </div>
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
        <section className="plan-sync" aria-label="Automatic imports">
          <div className="row wrap">
            <b className="grow">Automatic imports</b>
            <button
              type="button"
              className="btn ghost"
              disabled={busy}
              onClick={() => {
                close();
                overlays.openSettings('automations');
              }}
            >
              Setup &amp; schedule
            </button>
          </div>
          <div className="t2 sm">
            All new open issues go to global To-do
            {settings ? ' ' + pollFrequency(settings.githubPollMinutes) : ''} while the desktop app runs.
            Search filters only affect manual imports.
          </div>
          <IssueSubscriptions
            github={request && data && !error && !loading ? request.github.toLowerCase() : undefined}
            locked={busy}
          />
        </section>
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
