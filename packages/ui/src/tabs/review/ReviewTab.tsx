import type { GitStatus } from '@aieditor/shared';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import type { Destination } from '../../domains/git/importDefinition.ts';
import { useApp } from '../../state/app.tsx';
import { type ReviewOpen, takeReviewOpen } from '../../state/reviewLink.ts';
import { useUnsaved } from '../../state/unsaved.ts';
import { CommitBar } from './CommitBar.tsx';
import { ConflictView } from './ConflictView.tsx';
import type { DiscardTarget } from './DiscardModal.tsx';
import { LogView } from './LogView.tsx';
import { ReviewBar } from './ReviewBar.tsx';
import { ReviewMain, ReviewNotReady } from './ReviewMain.tsx';
import { type ReviewModal, ReviewModals } from './ReviewModals.tsx';
import { ReviewSidebar } from './ReviewSidebar.tsx';
import { filesStep, keepSelection, openStep, type Selection, type Sidebar } from './selection.ts';
import { useNarrow } from './useDiffSet.ts';
import { useAskAgent, useGit } from './useGit.ts';
import { useReviewActions } from './useReviewActions.ts';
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
  status,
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
  // phone: the file tree collapses into a pill; compact: split view is replaced by unified (the tree stays).
  const narrow = useNarrow(700);
  const compact = useNarrow(1080);
  const [screen, setScreen] = useState<'review' | 'log'>('review');
  const [sidebar, setSidebar] = useState<Sidebar>('changes');
  const [filter, setFilter] = useState('');
  const [sel, setSel] = useState<Selection | null>(null);
  // A request from another tab to open files on a side (see openInReview).
  const [want, setWant] = useState<ReviewOpen | null>(takeReviewOpen);
  const [browse, setBrowse] = useState<string | Destination | null>(null);
  const openDefinition = useCallback((target: Destination) => {
    setBrowse(target);
    setSidebar('files');
  }, []);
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
  const files = useReviewFiles(status, { sidebar, baseRef, fileView, filter, sel, want });
  const { items, changeByPath, bumpFs } = files;
  const actions = useReviewActions(run, head, bumpFs);

  useEffect(() => {
    const next = keepSelection(items, sel, sidebar, changeByPath);
    if (next !== sel) setSel(next);
  }, [items, sel, sidebar, changeByPath]);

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
    items,
    sel,
    sidebar,
    effView,
    compact,
    changeByPath,
    bulkAction: actions.bulkAction,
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

  const bar = (title: ReactNode, o: { view?: typeof effView; extra?: ReactNode; wrapBar?: boolean } = {}) => (
    <ReviewBar
      title={title}
      view={o.view}
      onView={setView}
      wrap={prefs.wrap}
      onWrap={prefs.toggleWrap}
      narrow={compact}
      status={status}
      busy={actions.busy}
      remote={actions.remote}
      onFetch={actions.fetch}
      onPull={actions.pull}
      onPush={actions.push}
      onCmd={sendReviewCmd}
      extra={o.extra}
      wrapBar={o.wrapBar ?? false}
    />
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

  if (screen === 'log') {
    return (
      <>
        <LogView
          bar={(t) => bar(t, { wrapBar: true })}
          headOid={head?.oid}
          run={run}
          onBack={() => setScreen('review')}
        />
        {modals}
      </>
    );
  }

  const commitBar = (
    <CommitBar
      stagedCount={status.counts.staged}
      busy={actions.busy || !!actions.bulkAction}
      progress={actions.commitProgress}
      onCommit={actions.commit}
    />
  );
  const askDiscard = (discard: DiscardTarget) => setModal({ discard });

  return (
    <>
      {!narrow && (
        <ReviewSidebar
          picker={picker}
          status={status}
          error={error}
          sidebar={sidebar}
          onSidebar={setSidebar}
          baseRef={baseRef}
          onPickBase={chooseBase}
          baseOpen={baseOpen}
          onBaseOpen={setBaseOpen}
          fileView={fileView}
          onFileView={prefs.setFileView}
          filter={filter}
          onFilter={setFilter}
          files={files}
          sel={sel}
          onSelect={setSel}
          actions={actions}
          browsePath={browsePath}
          onBrowse={setBrowse}
          commitBar={commitBar}
        />
      )}
      <ReviewMain
        repo={repo}
        repoLabel={picker ? labelOf(repo) : undefined}
        status={status}
        narrow={narrow}
        sidebar={sidebar}
        items={items}
        sel={sel}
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
        bar={(title, extra) => bar(title, { view: sidebar === 'files' ? 'edit' : effView, extra })}
        commitBar={narrow && sidebar === 'changes' && (!status.clean || actions.commitProgress) && commitBar}
      />
      {modals}
    </>
  );
}
