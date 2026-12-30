import type { PlanIssue, PlanTodo } from '@aieditor/shared';
import { useState } from 'react';
import { useAction } from '../../api/action.ts';
import { ChoiceRow } from '../../design/controls.tsx';
import { Modal } from '../../design/Modal.tsx';
import { useIssueSource, useIssues } from '../../domains/git/data.ts';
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
  const fresh = selected.filter((x) => !existing.has(x.key));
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
