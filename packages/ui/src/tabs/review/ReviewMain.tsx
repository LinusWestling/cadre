import type { GitDiffFile, GitStatus, RepoInfo } from '@aieditor/shared';
import type { ReactNode } from 'react';
import { Segmented } from '../../design/controls.tsx';
import { Icon } from '../../design/Icon.tsx';
import { Empty } from '../../design/layout.tsx';
import { Pane } from '../../design/Pane.tsx';
import type { HunkHandlers } from '../../domains/git/DiffView.tsx';
import { readDiffSelection } from '../../domains/git/diffSelection.ts';
import type { Destination } from '../../domains/git/importDefinition.ts';
import { WorktreeBanner } from '../../domains/git/WorktreeBanner.tsx';
import { useAskAi } from '../../domains/sessions/components/AskAi.tsx';
import { useApp } from '../../state/app.tsx';
import type { ChangedFile } from './changes.ts';
import { DirPanel } from './DirPanel.tsx';
import type { DiscardTarget } from './DiscardModal.tsx';
import { EditorPane } from './EditorPane.tsx';
import { EmptyState } from './EmptyState.tsx';
import { FilePill } from './FilePill.tsx';
import type { View } from './ReviewBar.tsx';
import { ReviewDiff } from './ReviewDiff.tsx';
import type { ReviewItem, Selection, Sidebar } from './selection.ts';
import { sendReviewCmd } from './util.ts';

const SIDES = [
  { value: 'unstaged', label: 'Unstaged' },
  { value: 'staged', label: 'Staged' },
] as const;

/** Before there is anything to review: no repository open, or its status still loading or failed. */
export function ReviewNotReady({
  repo,
  error,
  reload,
}: {
  repo: boolean;
  error?: Error;
  reload: () => void;
}) {
  if (!repo) {
    return (
      <Pane className="grow rel">
        <Empty>Open a repository to review changes.</Empty>
      </Pane>
    );
  }
  const retry = error && (
    <button type="button" className="btn" onClick={reload}>
      Retry
    </button>
  );
  return (
    <Pane className="grow rel" data-testid="review-tab">
      <Empty action={retry}>{error ? error.message : 'Reading the repository…'}</Empty>
    </Pane>
  );
}

/** The review tab's main panel: banners, the toolbar with the file title, then the diff, editor or an empty state. */
export function ReviewMain({
  repo,
  repoLabel,
  status,
  narrow,
  sidebar,
  items,
  sel,
  onSelect,
  file,
  change,
  baseRef,
  view,
  wrap,
  loading,
  diffError,
  dirty,
  committing,
  writing,
  destination,
  onDefinition,
  onDirty,
  browsePath,
  onFilesChanged,
  hunkHandlers,
  onAskDiscard,
  onHistory,
  onAgent,
  onNewBranch,
  bar,
}: {
  repo: RepoInfo;
  /** Shown before the path in a folder workspace, where several repositories share the tab. */
  repoLabel: string | undefined;
  status: GitStatus;
  narrow: boolean;
  sidebar: Sidebar;
  items: readonly ReviewItem[];
  sel: Selection | null;
  onSelect: (s: Selection) => void;
  /** The selected file's diff on the selected side. */
  file: GitDiffFile | undefined;
  /** The selected change (Changes list only). */
  change: ChangedFile | undefined;
  baseRef: string | null;
  view: View;
  wrap: boolean;
  loading: boolean;
  diffError?: Error;
  dirty: boolean;
  committing: boolean;
  writing: boolean;
  destination?: Destination;
  onDefinition: (target: Destination) => void;
  onDirty: (dirty: boolean) => void;
  browsePath: string | null;
  onFilesChanged: () => void;
  hunkHandlers: (path: string) => HunkHandlers;
  onAskDiscard: (t: DiscardTarget) => void;
  onHistory: () => void;
  onAgent: () => void;
  onNewBranch: () => void;
  bar: (title: ReactNode, extra: ReactNode) => ReactNode;
}) {
  const { checkout } = useApp();
  const branch = status.branch.branch;
  const editing = view === 'edit' || sidebar === 'files';
  const editPath = sidebar === 'files' ? browsePath : sel?.path;
  const editable = editPath && !(file?.status === 'deleted' && sidebar !== 'files');
  // Marked text in the diff: right-click → Ask AI (the editor has its own, in EditorPane).
  const ask = useAskAi(
    file
      ? {
          path: file.path,
          version:
            sidebar === 'base' && baseRef
              ? `diff against ${baseRef}`
              : sel?.side === 'staged'
                ? 'staged changes'
                : undefined,
        }
      : null,
    readDiffSelection,
  );

  const title = (
    <>
      {narrow && sidebar !== 'files' && items.length > 0 ? (
        <FilePill items={items} sel={sel} onSelect={onSelect} />
      ) : (
        <span className="mono b ell" data-testid="file-title">
          {repoLabel && (editPath ?? sel?.path) ? `${repoLabel} · ` : ''}
          {editPath ?? sel?.path ?? (sidebar === 'files' ? 'Pick a file to edit' : 'No file selected')}
        </span>
      )}
      {sel && sel.side !== 'base' && !editing && change?.staged && change.unstaged && (
        <Segmented
          className="review-sides"
          value={sel.side}
          options={SIDES}
          onChange={(side) => onSelect({ path: sel.path, side })}
          ariaLabel="Diff side"
        />
      )}
      {sidebar === 'base' && baseRef && branch && <span className="chip mono">{baseRef} → working tree</span>}
      {editing && dirty && (
        <span className="chip warn" data-testid="unsaved-chip">
          ● unsaved
        </span>
      )}
    </>
  );

  const discard =
    sel?.side === 'unstaged' && file && !editing && !writing ? (
      <button
        type="button"
        className="btn sm ghost danger"
        data-testid="discard-file"
        onClick={() =>
          onAskDiscard({ kind: 'file', path: file.path, untracked: file.status === 'untracked' })
        }
      >
        <Icon name="trash" size="s" />
        Discard…
      </button>
    ) : null;

  const body = (() => {
    if (editing) {
      if (!editable)
        return (
          <Empty>
            {sidebar === 'files'
              ? 'Choose a file in the tree to edit it.'
              : 'This file was deleted: nothing to edit.'}
          </Empty>
        );
      return (
        <EditorPane
          key={`${repo.id}:${editPath}`}
          path={editPath}
          destination={destination}
          onDefinition={onDefinition}
          onDirty={onDirty}
          onSaved={onFilesChanged}
        />
      );
    }
    if (status.clean && sidebar === 'changes') {
      if (committing)
        return (
          <div className="fill">
            <Empty>Committing changes…</Empty>
          </div>
        );
      return (
        <div className="fill">
          <EmptyState
            status={status}
            onCompare={() => sendReviewCmd('base')}
            onHistory={onHistory}
            onAgent={onAgent}
          />
        </div>
      );
    }
    if (sel?.path.endsWith('/') && sel.side !== 'base') {
      return (
        <div className="fill">
          <DirPanel
            key={sel.path}
            path={sel.path}
            nestedRepo={!!status.entries.find((e) => e.path === sel.path)?.nestedRepo}
            onChanged={onFilesChanged}
          />
        </div>
      );
    }
    if (diffError)
      return (
        <div className="fill">
          <Empty
            icon="warn"
            iconTone="bad"
            action={
              <button type="button" className="btn" onClick={onFilesChanged}>
                Retry
              </button>
            }
          >
            {diffError.message}
          </Empty>
        </div>
      );
    if (!sel || !file) {
      return (
        // The empty state is absolutely placed: keep it inside the body so it can't cover the
        // worktree banner or the review bar above it.
        <div className="fill">
          <Empty>
            {sidebar === 'base' && !baseRef
              ? 'Pick a base branch.'
              : loading
                ? 'Loading…'
                : items.length === 0
                  ? sidebar === 'base'
                    ? `No changes since ${baseRef}.`
                    : 'Nothing to show.'
                  : 'Select a file to see its diff.'}
          </Empty>
        </div>
      );
    }
    return (
      <div className="fill review-diff" onContextMenu={ask.onContextMenu}>
        <div className="scroll">
          <ReviewDiff
            comparison={
              sel.side === 'staged'
                ? { head: status.branch.oid }
                : sel.side === 'base' && baseRef
                  ? { base: baseRef }
                  : 'unstaged'
            }
            review
            key={file.path}
            onDefinition={onDefinition}
            file={file}
            layout={view === 'split' ? 'split' : 'uni'}
            mode={
              writing
                ? 'none'
                : sel.side === 'unstaged'
                  ? 'unstaged'
                  : sel.side === 'staged'
                    ? 'staged'
                    : 'none'
            }
            handlers={hunkHandlers(file.path)}
            wrap={wrap}
            leftLabel={sidebar === 'base' ? `${baseRef} · base` : sel.side === 'staged' ? 'HEAD' : 'index'}
            rightLabel={sel.side === 'staged' ? 'staged' : 'working tree'}
          />
        </div>
      </div>
    );
  })();

  return (
    <Pane className="grow rel" data-testid="review-tab">
      {repo.isWorktree && <WorktreeBanner repo={repo} />}
      {checkout?.gone && (
        <div className="banner" role="status" data-testid="checkout-gone">
          <Icon name="warn" />
          <span>This chat’s worktree is gone, so this is the main checkout.</span>
        </div>
      )}
      {branch === null && (
        <div className="banner warn" data-testid="detached-banner">
          <Icon name="warn" size="s" />
          <span className="ell">
            Detached HEAD{status.branch.oid ? ` at ${status.branch.oid.slice(0, 7)}` : ''}: commits made here
            belong to no branch.
          </span>
          <span className="sp" />
          <button type="button" className="btn sm" onClick={onNewBranch}>
            Create branch…
          </button>
        </div>
      )}
      {bar(title, discard)}
      {body}
      {ask.layer}
    </Pane>
  );
}
