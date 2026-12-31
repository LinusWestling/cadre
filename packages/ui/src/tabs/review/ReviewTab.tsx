import type { GitStatus } from '@aieditor/shared';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { IconButton, Segmented } from '../../design/controls.tsx';
import { Panes } from '../../design/Pane.tsx';
import { PaneGrip, useSplitPane } from '../../design/SplitPane.tsx';
import type { Destination } from '../../domains/git/importDefinition.ts';
import { useApp } from '../../state/app.tsx';
import { type ReviewOpen, takeReviewOpen } from '../../state/reviewLink.ts';
import { useUnsaved } from '../../state/unsaved.ts';
import { BasePicker } from './BasePicker.tsx';
import { CommitBar } from './CommitBar.tsx';
import { CommitRange } from './CommitRange.tsx';
import { ConflictView } from './ConflictView.tsx';
import type { DiscardTarget } from './DiscardModal.tsx';
import { LogView } from './LogView.tsx';
import { FileBar, ReviewBar } from './ReviewBar.tsx';
import { ReviewMain, ReviewNotReady } from './ReviewMain.tsx';
import { type ReviewModal, ReviewModals } from './ReviewModals.tsx';
import { ReviewSidebar } from './ReviewSidebar.tsx';
import { filesStep, keepSelection, openStep, type Selection, type Sidebar } from './selection.ts';
import { useHistory } from './useHistory.ts';
import './workspace.css';
import { reviewWrites } from './reviewWrites.ts';
import { useAskAgent, useGit } from './useGit.ts';
import { useReviewActions, useReviewIndex } from './useReviewActions.ts';
import { useReviewFiles } from './useReviewFiles.ts';
import { useReviewCommands, useReviewKeys } from './useReviewKeys.ts';
import { useReviewPrefs } from './useReviewPrefs.ts';
import { sendReviewCmd } from './util.ts';
import './review.css';

/**
 * Code review tab (W1): changed files with per-file and per-hunk staging, split/unified diff, diff vs a base
 * branch, commit + fetch/pull/push with visible results, history, stash, merge, the 3-way conflict resolver
 * and the light editor.
 */
export function ReviewTab({
  status: live,
  error,
  reload,
  picker,
}: {
  status: GitStatus | undefined;
  error?: Error;
  reload: () => void;
  /** Folder workspace: which repository is reviewed, shown at the top of the file column. */
  picker?: ReactNode;
}) {
  const { repo, setTab, labelOf, checkout } = useApp();
  const run = useGit();
  const askAgent = useAskAgent();
  const pane = useSplitPane(320, 246, 468);
  const index = useReviewIndex(live);
  const { status, confirmed } = index;
  const [collapsed, collapse] = useState(false);
  const narrow = pane.available < 700;
  const compact = pane.available - (collapsed || narrow ? 0 : pane.size + 12) < 700;
  const [baseAnchor, anchorBase] = useState<HTMLButtonElement | null>(null);
  const closeBase = useCallback(() => setBaseOpen(false), []);
  const [screen, setScreen] = useState<'review' | 'log'>('review');
  const [sidebar, setSidebar] = useState<Sidebar>('changes');
  const [filter, setFilter] = useState('');
  const [sel, setSel] = useState<Selection | null>(null);
  // A request from another tab to open files on a side (see openInReview).
  const [want, setWant] = useState<ReviewOpen | null>(takeReviewOpen);
  const [browse, setBrowse] = useState<string | Destination | null>(null);
  const openDefinition = useCallback(
    (target: Destination) => {
      collapse(narrow);
      setBrowse(target);
      setSidebar('files');
    },
    [narrow],
  );
  const browsePath = typeof browse === 'string' ? browse : (browse?.path ?? null);
  const [modal, setModal] = useState<ReviewModal>(null);
  const [dirty, setDirty] = useState(false);
  useUnsaved('editor', dirty);
  const [baseOpen, setBaseOpen] = useState(false);

  const head = status?.branch;
  const branchName = head?.branch ?? null;
  const repoId = repo?.id;
  const prefs = useReviewPrefs(repoId, branchName);
  const { baseRef, fileView } = prefs;
  const effView = compact && prefs.view === 'split' ? 'uni' : prefs.view;
  const log = screen === 'log';
  const history = useHistory(log, repoId, head?.oid ?? null);
  const files = useReviewFiles(status, confirmed, {
    sidebar: log ? 'files' : sidebar,
    baseRef,
    fileView,
    filter,
    sel,
    want,
  });
  const { items, changeByPath, bumpFs } = files;
  const actions = useReviewActions(run, index, bumpFs);

  useEffect(() => {
    if (log || (dirty && sidebar === 'changes')) return;
    const next = keepSelection(items, sel, sidebar, changeByPath);
    if (next !== sel) setSel(next);
  }, [items, sel, sidebar, changeByPath, log, dirty]);

  // Open what another tab asked for once the Changes list shows it.
  const setBase = prefs.setBase;
  const ready = !!status && status.repoId === repoId;
  const wtBase = checkout?.info?.id === repoId ? checkout?.base : undefined;
  const baseFiles = files.baseFiles;
  useEffect(() => {
    if (!want) return;
    setScreen('review');
    const step = openStep(want, repoId, branchName);
    if (step === 'wait') return; // still showing the previous repo
    if ('base' in want) {
      // The worktree against the branch it came from; keepSelection opens the first file once listed.
      setBase(want.base);
      setSidebar('base');
      setSel(null);
      setWant(null);
      return;
    }
    const next = filesStep(want, { ready, sidebar, changeByPath, base: wtBase, baseFiles });
    if (next.do === 'wait') return;
    if (next.do === 'list') {
      if (next.sidebar === 'base' && wtBase) setBase(wtBase);
      return setSidebar(next.sidebar);
    }
    if (next.sel) setSel(next.sel);
    setWant(null);
  }, [want, repoId, branchName, setBase, sidebar, changeByPath, ready, wtBase, baseFiles]);

  const chooseBase = (b: string) => {
    prefs.setBase(b);
    setBaseOpen(false);
    setSidebar('base');
    setSel(null);
    setScreen('review');
  };
  const setView = (v: typeof effView) => {
    prefs.setView(v);
    if (sidebar === 'files') setSidebar('changes');
  };

  useReviewKeys({
    active: screen === 'review',
    revealSidebar: () => collapse(false),
    items,
    sel,
    sidebar,
    effView,
    compact,
    changeByPath,
    stageLocked: actions.commitProgress?.phase === 'commit',
    stage: actions.stage,
    unstage: actions.unstage,
    setSel,
    clearFilter: () => setFilter(''),
    toggleWrap: prefs.toggleWrap,
    setView: prefs.setView,
    showKeys: () => setModal('keys'),
  });
  useReviewCommands(
    (cmd) => {
      if (cmd === 'log') setScreen('log');
      else if (cmd === 'changes') {
        setScreen('review');
        setSidebar('changes');
      } else if (cmd === 'keys' || cmd === 'stash' || cmd === 'merge') setModal(cmd);
      else if (cmd === 'base') {
        setScreen('review');
        setSidebar('base');
        setBaseOpen(true);
      } else if (cmd === 'discard-all')
        setModal({ discard: { kind: 'all', count: status?.entries.length ?? 0 } });
    },
    () => setWant((prev) => takeReviewOpen() ?? prev),
  );

  if (!repo || !status) return <ReviewNotReady repo={!!repo} error={error} reload={reload} />;

  /* --- merge in progress: the resolver replaces the diff view --- */
  if (status.operation || status.counts.conflicted > 0) {
    return <ConflictView status={status} run={run} onAskAgent={askAgent} />;
  }

  const modals = (
    <ReviewModals
      modal={modal}
      onClose={() => setModal(null)}
      changedCount={status.entries.length}
      branch={branchName}
      run={run}
      onDiscard={(t) => void actions.discard(t)}
    />
  );

  const commitBar = (
    <CommitBar
      message={index.state.message}
      onMessage={(message) => reviewWrites.edit(repo.id, message)}
      stagedCount={status.counts.staged}
      busy={actions.busy}
      progress={actions.commitProgress}
      onCommit={actions.commit}
    />
  );
  const section = log ? 'log' : sidebar;
  const navigate = (value: Sidebar | 'log') => {
    setScreen(value === 'log' ? 'log' : 'review');
    setBaseOpen(value === 'base' && !baseRef);
    if (value !== 'log') setSidebar(value);
    if (value === 'files' || value === 'log') collapse(false);
  };
  const askDiscard = (discard: DiscardTarget) => setModal({ discard });

  const divider = <PaneGrip pane={pane} label="Resize review sidebar" />;
  return (
    <Panes
      className="cr-workspace grow"
      ref={pane.host}
      data-collapsed={collapsed || undefined}
      data-dragging={pane.dragging || undefined}
      style={
        {
          '--rail-width': `${narrow ? Math.min(320, pane.available - 48) : pane.size}px`,
        } as React.CSSProperties
      }
    >
      <ReviewBar
        narrow={pane.available < 1120}
        status={status}
        busy={actions.busy || actions.writing}
        remote={actions.remote}
        onFetch={actions.fetch}
        onPull={actions.pull}
        onPush={actions.push}
        onCmd={(cmd) => (cmd === 'new-branch' ? setModal('newbranch') : sendReviewCmd(cmd))}
      >
        <IconButton
          icon="panel"
          label={collapsed ? 'Show review sidebar' : 'Hide review sidebar'}
          size="s"
          ghost
          aria-expanded={!collapsed}
          onClick={() => collapse(!collapsed)}
        />
        <Segmented
          value={section}
          options={[
            { value: 'changes', label: `Changes ${status.entries.length}`, testid: 'tab-changes' },
            {
              value: 'base',
              label: `vs ${baseRef ?? 'base'}`,
              disabled: !head?.oid,
              testid: 'tab-base',
              title: 'Changes since the merge base, including local files',
            },
            { value: 'log', label: 'Commits', testid: 'tab-commits' },
            { value: 'files', label: 'Files', testid: 'tab-files' },
          ]}
          onChange={navigate}
          ariaLabel="Review mode"
        />
        {log ? (
          <CommitRange history={history} />
        ) : (
          <div className="cr-context">
            <IconButton
              icon="branch"
              label="Choose base branch"
              size="s"
              ghost
              ref={anchorBase}
              onClick={() => setBaseOpen(!baseOpen)}
              data-testid="base-btn"
            />
            <span className="t3 sm ell">
              {sidebar === 'base'
                ? `Since ${baseRef ?? 'base'} · including local changes`
                : (head?.branch ?? 'Detached HEAD')}
            </span>
            {baseOpen && (
              <BasePicker
                anchor={baseAnchor}
                current={branchName}
                chosen={baseRef}
                upstream={head?.upstream}
                onPick={chooseBase}
                onClose={closeBase}
              />
            )}
          </div>
        )}
      </ReviewBar>
      <Panes className="cr-panels" data-mode={section}>
        {log ? (
          <LogView
            key={repo.id}
            history={history}
            run={run}
            prefs={prefs}
            compact={compact}
            divider={divider}
            picker={picker}
            onKeys={() => setModal('keys')}
            onChooseFile={() => {
              if (narrow) collapse(true);
            }}
          />
        ) : (
          <>
            <ReviewSidebar
              picker={picker}
              status={status}
              error={error}
              sidebar={sidebar}
              baseRef={baseRef}
              fileView={fileView}
              onFileView={prefs.setFileView}
              filter={filter}
              onFilter={setFilter}
              files={files}
              sel={sel}
              onSelect={(s) => {
                setSel(s);
                if (narrow) collapse(true);
              }}
              actions={actions}
              browsePath={browsePath}
              onBrowse={(p) => {
                setBrowse(p);
                if (narrow) collapse(true);
              }}
              commitBar={commitBar}
            />
            {divider}
            <ReviewMain
              repo={repo}
              repoLabel={picker ? labelOf(repo) : undefined}
              status={status}
              narrow={narrow}
              sidebar={sidebar}
              items={items}
              sel={files.displaySel}
              committing={actions.commitProgress?.phase === 'commit'}
              writing={actions.writing}
              onSelect={setSel}
              file={files.file}
              diffError={files.error}
              change={sel && sidebar === 'changes' ? changeByPath.get(sel.path) : undefined}
              baseRef={baseRef}
              view={sidebar === 'files' ? 'edit' : effView}
              wrap={prefs.wrap}
              loading={files.loading}
              dirty={dirty}
              onDirty={setDirty}
              browsePath={browsePath}
              destination={sidebar === 'files' && browse && typeof browse !== 'string' ? browse : undefined}
              onDefinition={openDefinition}
              onFilesChanged={bumpFs}
              hunkHandlers={(path) => actions.hunkHandlers(path, askDiscard)}
              onAskDiscard={askDiscard}
              onHistory={() => setScreen('log')}
              onAgent={() => setTab('agent')}
              onNewBranch={() => setModal('newbranch')}
              bar={(title, extra) => (
                <FileBar
                  title={title}
                  extra={extra}
                  view={sidebar === 'files' ? 'edit' : effView}
                  onView={setView}
                  wrap={prefs.wrap}
                  onWrap={prefs.toggleWrap}
                  narrow={compact}
                />
              )}
            />
          </>
        )}
      </Panes>
      {modals}
    </Panes>
  );
}
