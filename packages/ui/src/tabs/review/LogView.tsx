// biome-ignore-all lint/a11y/useSemanticElements: wireframe rows and checkboxes hold nested controls, so they are not native buttons/inputs
import type { GitCommit } from '@aieditor/shared';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { useRpc } from '../../api/hooks.ts';
import { IconButton, Segmented } from '../../design/controls.tsx';
import { Icon } from '../../design/Icon.tsx';
import { Empty } from '../../design/layout.tsx';
import { DiffView } from '../../domains/git/DiffView.tsx';
import { readDiffSelection } from '../../domains/git/diffSelection.ts';
import { baseName } from '../../domains/git/logic.ts';
import { useAskAi } from '../../domains/sessions/components/AskAi.tsx';
import { useApp } from '../../state/app.tsx';
import { PromptModal } from './PromptModal.tsx';
import { useNarrow } from './useDiffSet.ts';
import type { useGit } from './useGit.ts';
import { relTime, stateClass, stateLetter } from './util.ts';

const PAGE = 100;

const SCOPES = [
  { value: 'branch', label: 'This branch' },
  { value: 'all', label: 'All branches', testid: 'log-all' },
] as const;

/** Read-only history plus commit detail (cr-log). No rebase or cherry-pick (D10). */
export function LogView({
  bar,
  headOid,
  run,
  onBack,
}: {
  bar: (title: ReactNode) => ReactNode;
  headOid: string | null | undefined;
  run: ReturnType<typeof useGit>;
  onBack: () => void;
}) {
  const { api, repo } = useApp();
  const compact = useNarrow(1080);
  const [scope, setScope] = useState<'branch' | 'all'>('branch');
  const [commits, setCommits] = useState<GitCommit[]>([]);
  const [more, setMore] = useState(false);
  const [sel, setSel] = useState<string | null>(null);
  const [openFile, setOpenFile] = useState<string | null>(null);
  const [branchFrom, setBranchFrom] = useState<GitCommit | null>(null);
  const [error, setError] = useState<string | undefined>();

  const seq = useRef(0);
  const load = useCallback(
    async (skip: number) => {
      if (!repo) return;
      const mine = skip === 0 ? ++seq.current : seq.current;
      try {
        const page = await api.call('git.log', {
          repoId: repo.id,
          limit: PAGE,
          skip,
          ...(scope === 'all' ? { all: true } : {}),
        });
        if (mine !== seq.current) return; // a newer reload (scope or HEAD change) superseded this one
        setCommits((c) => (skip === 0 ? page : [...c, ...page]));
        setMore(page.length === PAGE);
        setError(undefined);
        if (skip === 0) setSel((s) => (s && page.some((c) => c.oid === s) ? s : (page[0]?.oid ?? null)));
      } catch (e) {
        setError((e as Error).message);
      }
    },
    [api, repo, scope],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: reload on scope change and when HEAD moves
  useEffect(() => {
    void load(0);
  }, [load, headOid]);

  const commit = commits.find((c) => c.oid === sel);
  const diff = useRpc('git.diff', sel && repo ? { repoId: repo.id, commit: sel } : null);
  // Marked text in a commit's diff: right-click → Ask AI.
  const ask = useAskAi(
    commit && openFile ? { path: openFile, version: `as of commit ${commit.short}` } : null,
    readDiffSelection,
  );
  const files = diff.error ? [] : diff.data;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new commit starts with every file folded
  useEffect(() => setOpenFile(null), [sel]);

  const adds = files?.reduce((n, f) => n + f.additions, 0) ?? 0;
  const dels = files?.reduce((n, f) => n + f.deletions, 0) ?? 0;

  return (
    <>
      <section className="panel grow" data-testid="log-view">
        {bar(
          <>
            <button type="button" className="btn sm ghost" onClick={onBack} data-testid="log-back">
              <Icon name="cl" size="s" />
              Changes
            </button>
            <b>History</b>
            <Segmented value={scope} options={SCOPES} onChange={setScope} ariaLabel="History scope" />
          </>,
        )}
        <div className="fill">
          <div className="scroll">
            <div className="list">
              {error && <div className="bad-t sm">{error}</div>}
              {!error && commits.length === 0 && <div className="t3 sm log-note">No commits yet.</div>}
              {commits.map((c) => (
                <div
                  key={c.oid}
                  className={`frow log-row${c.oid === sel ? ' on' : ''}`}
                  onClick={() => setSel(c.oid)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') setSel(c.oid);
                    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                      const rows = [
                        ...(e.currentTarget.parentElement?.querySelectorAll<HTMLElement>(
                          '[data-testid=commit-row]',
                        ) ?? []),
                      ];
                      const n = rows[rows.indexOf(e.currentTarget) + (e.key === 'ArrowDown' ? 1 : -1)];
                      if (n) {
                        e.preventDefault();
                        n.focus();
                        n.click();
                      }
                    }
                  }}
                  role="button"
                  tabIndex={0}
                  data-testid="commit-row"
                >
                  <span className="log-dot">
                    <span className={c.parents.length > 1 ? 'dot idle' : 'dot tip'} />
                  </span>
                  <span className="nm">{c.oid === sel ? <b>{c.subject}</b> : c.subject}</span>
                  {(compact ? c.refs.slice(0, 1) : c.refs).map((r) => (
                    <span key={r} className={`chip mono log-ref${compact ? ' s' : ''}`} title={r}>
                      {r}
                    </span>
                  ))}
                  {compact && c.refs.length > 1 && (
                    <span className="t3 xs" title={c.refs.slice(1).join(', ')}>
                      +{c.refs.length - 1}
                    </span>
                  )}
                  <span
                    className={`t3 xs log-by${compact ? ' s' : ''}`}
                    title={`${c.author} · ${relTime(c.date)}`}
                  >
                    {compact ? relTime(c.date) : `${c.author} · ${relTime(c.date)}`}
                  </span>
                  <span className="mono t3 xs">{c.short}</span>
                </div>
              ))}
              {more && (
                <div className="row log-more">
                  <button type="button" className="btn sm" onClick={() => void load(commits.length)}>
                    Load more
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </section>
      <aside className="panel rail log-rail" data-testid="commit-detail">
        {commit ? (
          <>
            <div className="ph">
              <span className="mono b">{commit.short}</span>
              <span className="sp" />
              <IconButton
                icon="copy"
                label="Copy hash"
                size="s"
                ghost
                onClick={() => void navigator.clipboard?.writeText(commit.oid)}
              />
            </div>
            <div className="fill">
              <div className="scroll">
                <div className="stack gap-3 log-detail">
                  <b className="anywhere">{commit.subject}</b>
                  {commit.body && <div className="t2 sm pre-wrap anywhere">{commit.body}</div>}
                  <div className="t3 xs">
                    {commit.author} · {relTime(commit.date)} ago ·{' '}
                    {files ? `${files.length} file${files.length === 1 ? '' : 's'}` : '…'} ·{' '}
                    <span className="add-t">+{adds}</span> <span className="del-t">−{dels}</span>
                  </div>
                  <div className="stack log-files">
                    {files?.map((f) => (
                      <div key={f.path}>
                        <div
                          className={`frow${openFile === f.path ? ' on' : ''}`}
                          onClick={() => setOpenFile(openFile === f.path ? null : f.path)}
                          onKeyDown={(e) =>
                            e.key === 'Enter' && setOpenFile(openFile === f.path ? null : f.path)
                          }
                          role="button"
                          tabIndex={0}
                          title={f.path}
                        >
                          <span className={`gst ${stateClass(f.status)}`}>{stateLetter(f.status)}</span>
                          <span className="nm mono xs">{baseName(f.path)}</span>
                          <span className="n">
                            <span className="a">+{f.additions}</span>{' '}
                            <span className="d">−{f.deletions}</span>
                          </span>
                        </div>
                        {openFile === f.path && (
                          <div className="log-diff" onContextMenu={ask.onContextMenu}>
                            <DiffView file={f} layout="uni" mode="none" handlers={{}} />
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                  <div className="row">
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() => setBranchFrom(commit)}
                      data-testid="branch-from-here"
                    >
                      <Icon name="branch" size="s" />
                      Branch from here…
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </>
        ) : (
          <Empty>Select a commit</Empty>
        )}
      </aside>
      {ask.layer}
      {branchFrom && (
        <PromptModal
          title="New branch"
          label="Name"
          placeholder="feat/my-branch"
          confirm="Create & switch"
          onClose={() => setBranchFrom(null)}
          onSubmit={async (name) => {
            const c = branchFrom;
            setBranchFrom(null);
            await run('git.branch.create', { name, from: c.oid, checkout: true });
          }}
        />
      )}
    </>
  );
}
