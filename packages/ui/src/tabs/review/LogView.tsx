import type { GitDiffFile } from '@aieditor/shared';
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useAction } from '../../api/action.ts';
import { IconButton, Segmented } from '../../design/controls.tsx';
import { Icon } from '../../design/Icon.tsx';
import { Empty } from '../../design/layout.tsx';
import { reducedMotion, settle } from '../../design/motion.ts';
import { Pane } from '../../design/Pane.tsx';
import { PaneGrip, useSplitPane } from '../../design/SplitPane.tsx';
import { useCommitFiles } from '../../domains/git/data.ts';
import { readDiffSelection } from '../../domains/git/diffSelection.ts';
import { treeOrder } from '../../domains/git/tree.ts';
import { useAskAi } from '../../domains/sessions/components/AskAi.tsx';
import { CommitRail } from './CommitRail.tsx';
import { patchProgress, type Range, reverseEntry, reversePatch } from './comparison.ts';
import { BaseList } from './FileList.tsx';
import { PromptModal } from './PromptModal.tsx';
import { FileBar } from './ReviewBar.tsx';
import { ReviewDiff } from './ReviewDiff.tsx';
import { FILE_VIEWS } from './ReviewSidebar.tsx';
import { useDiffSet } from './useDiffSet.ts';
import type { useGit } from './useGit.ts';
import type { History } from './useHistory.ts';
import type { useReviewPrefs } from './useReviewPrefs.ts';

type Props = {
  history: History;
  run: ReturnType<typeof useGit>;
  prefs: ReturnType<typeof useReviewPrefs>;
  compact: boolean;
  picker: ReactNode;
  divider: ReactNode;
  onKeys: () => void;
  onChooseFile: () => void;
};

export function LogView({ history: h, run, prefs, compact, picker, divider, onKeys, onChooseFile }: Props) {
  const { range, pair } = h;
  const { fileView, view, wrap, toggleWrap } = prefs;
  const layout = compact || view === 'uni' ? 'uni' : 'split';
  const query = range?.query ?? null;
  const list = useCommitFiles(query);
  const [revision, retry] = useState(0);
  const [wanted, pick] = useState<string>();
  const [filter, search] = useState('');
  const [branch, create] = useState<string>();
  const [folded, fold] = useState(false);
  const [hideFiles, hide] = useState(false);
  const pane = useSplitPane(258, 109, 150, 'up');
  const targets = useMemo(
    () => (list.data ?? []).map(({ path, oldPath }) => ({ path, oldPath, side: 'base' as const })),
    [list.data],
  );
  const entries = useMemo(
    () => (list.data ?? []).map((f) => ({ ...(range?.reversed ? reverseEntry(f) : f), source: f.path })),
    [list.data, range?.reversed],
  );
  const visible = useMemo(() => {
    const filtered = entries.filter((f) => f.path.toLowerCase().includes(filter.trim().toLowerCase()));
    return fileView === 'tree' ? treeOrder(filtered) : filtered.sort((a, b) => a.path.localeCompare(b.path));
  }, [entries, fileView, filter]);
  const selected = visible.find((f) => f.source === wanted) ?? visible[0];
  const diff = useDiffSet(
    targets,
    selected ? { side: 'base', path: selected.source } : null,
    query,
    'history',
    revision,
  );
  const result = selected && diff.base.get(selected.source);
  const patch = useMemo(
    () => (!result || result instanceof Error ? null : range?.reversed ? reversePatch(result) : result),
    [result, range?.reversed],
  );
  const summary = useMemo(() => {
    const counts = new Map<string, GitDiffFile>();
    let added = 0,
      removed = 0;
    for (const f of entries) {
      const file = diff.base.get(f.source);
      if (!file || file instanceof Error) continue;
      const shown = range?.reversed
        ? { ...file, additions: file.deletions, deletions: file.additions }
        : file;
      counts.set(f.path, shown);
      added += shown.additions;
      removed += shown.deletions;
    }
    return { counts, added, removed };
  }, [diff.base, entries, range?.reversed]);
  const previous = useRef<Range | null>(null);
  const back = previous.current;
  useEffect(() => {
    if (!range || list.loading || !list.data || list.error) return;
    if (!patch && list.data.length) return;
    previous.current = range;
  }, [range, list.data, list.loading, list.error, patch]);

  const from = pair?.from?.slice(0, 7) ?? 'Empty tree';
  const to = pair?.to.slice(0, 7);
  const commit = pair && h.byId.get(pair.to);
  const firstParent = commit && commit.parents.length > 1 && pair?.from === commit.parents[0];
  const ask = useAskAi(
    patch ? { path: patch.path, version: `commit diff ${from} to ${to}` } : null,
    readDiffSelection,
  );
  const [copied, mark] = useState<string>();
  const [copy] = useAction(async (oid: string) => {
    await navigator.clipboard.writeText(oid);
    mark(oid);
  });
  useEffect(() => {
    if (copied) {
      const id = setTimeout(() => mark(undefined), 1250);
      return () => clearTimeout(id);
    }
  }, [copied]);
  const body = useRef<HTMLDivElement>(null);
  const last = useRef<{ query: typeof query; path: string | undefined; flipped: boolean } | undefined>(
    undefined,
  );
  const flipped = !!range?.reversed;
  const path = selected?.source;
  useLayoutEffect(() => {
    const before = last.current;
    last.current = { query, path, flipped };
    const el = body.current;
    if (!el) return;
    const swapped = before?.query === query && before.path === path && before.flipped !== flipped;
    if (!swapped) el.scrollTop = 0;
    if (!before || reducedMotion() || !el.animate) return;
    // Keep the swap aligned with the two commit labels. Avoid animating large diffs row by row.
    const rows = swapped ? el.querySelectorAll<HTMLElement>('.split > .ln, .diff-sides > div') : [];
    if (rows.length && rows.length <= 160) {
      const moves = Array.from(rows, (line, i) =>
        line.animate(
          [
            { transform: `translateX(${i % 2 ? -100 : 100}%)`, opacity: 0.74 },
            { opacity: 0.18, offset: 0.46 },
            { transform: 'none', opacity: 1 },
          ],
          { duration: 285, easing: settle },
        ),
      );
      return () => {
        for (const move of moves) move.cancel();
      };
    }
    const anim = el.animate(
      [
        { opacity: 0.55, transform: swapped ? `translateX(${flipped ? 10 : -10}px)` : 'translateY(4px)' },
        { opacity: 1, transform: 'none' },
      ],
      { duration: swapped ? 225 : 155, easing: settle },
    );
    return () => anim.cancel();
  }, [query, path, flipped]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        e.metaKey ||
        e.altKey ||
        e.ctrlKey ||
        document.querySelector('.veil,.pop') ||
        (e.target as HTMLElement)?.closest(
          'input,textarea,select,[contenteditable=true],.xterm,[role=dialog]',
        )
      )
        return;
      if (e.key === 'x') h.swap();
      else if (e.key === 'w') toggleWrap();
      else if (e.key === 'v' && !compact) prefs.setView(layout === 'split' ? 'uni' : 'split');
      else if (e.key === '?') onKeys();
      else if (e.key === 'j' || e.key === 'k') {
        const index = selected ? visible.indexOf(selected) : 0;
        const next = visible[index + (e.key === 'j' ? 1 : -1)];
        if (next) pick(next.source);
      } else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });
  useEffect(() => {
    if (path)
      document
        .querySelector('.cr-history [data-testid=file-row][aria-current=true]')
        ?.scrollIntoView({ block: 'nearest' });
  }, [path]);
  const error = list.error ?? (result instanceof Error ? result : null);
  const progress = patchProgress(entries.length, diff.base.size, summary.counts.size);
  const pathMissing = selected && diff.base.has(selected.source) && !result;
  return (
    <>
      <Pane as="aside" className="cr-history" data-testid="log-view">
        {picker}
        <div className="cr-stack" ref={pane.host} data-dragging={pane.dragging || undefined}>
          <CommitRail
            history={h}
            folded={folded}
            toggle={() => {
              fold(!folded);
              hide(false);
            }}
          />
          {!folded && !hideFiles && <PaneGrip pane={pane} label="Resize commit list" />}
          <div className="cr-file-list" style={{ height: hideFiles ? 42 : folded ? '100%' : pane.size }}>
            <div className="cr-subbar">
              <span className="sm ell" aria-live="polite">
                {list.data ? `${entries.length} files` : list.error ? 'Unavailable' : 'Files'}
              </span>
              {progress.failed > 0 && (
                <span className="bad-t xs" role="status" title={progress.label} aria-label={progress.label}>
                  <Icon name="warn" size="s" /> {progress.failed}
                </span>
              )}
              {summary.counts.size > 0 && (
                <span className="mono xs cr-totals" title={progress.label}>
                  <span className="add-t">+{summary.added}</span>{' '}
                  <span className="del-t">−{summary.removed}</span>
                  {progress.incomplete ? ' …' : ''}
                </span>
              )}
              <span className="sp" />
              <Segmented
                value={fileView}
                options={FILE_VIEWS}
                onChange={prefs.setFileView}
                ariaLabel="File layout"
              />
              <IconButton
                size="s"
                ghost
                icon={hideFiles ? 'cu' : 'cd'}
                label={hideFiles ? 'Show files' : 'Collapse files'}
                aria-expanded={!hideFiles}
                onClick={() => {
                  hide(!hideFiles);
                  fold(false);
                }}
              />
            </div>
            {!hideFiles && (
              <div className="cr-tree flist list">
                {(entries.length > 6 || filter) && (
                  <input
                    type="search"
                    className="ffilter"
                    placeholder="Filter files"
                    aria-label="Filter commit files"
                    value={filter}
                    onChange={(e) => search(e.target.value)}
                  />
                )}
                <BaseList
                  base={null}
                  tree={fileView === 'tree'}
                  filter={filter.trim().toLowerCase()}
                  files={entries}
                  diffs={summary.counts}
                  sel={selected ? { side: 'base', path: selected.path } : null}
                  onSelect={(s) => {
                    pick(entries.find((f) => f.path === s.path)?.source);
                    onChooseFile();
                  }}
                />
              </div>
            )}
          </div>
        </div>
      </Pane>
      {divider}
      <Pane className="grow rel" data-testid="commit-detail">
        <FileBar
          title={
            <span className="mono b ell" title={selected?.path}>
              {selected?.path ?? 'No file selected'}
            </span>
          }
          view={layout}
          onView={prefs.setView}
          wrap={wrap}
          onWrap={toggleWrap}
          narrow={compact}
          readOnly
        />
        {pair && (
          <div className="cr-detail row">
            <span className="t2 sm ell" title={commit?.body ?? commit?.subject}>
              {firstParent ? 'First parent · ' : ''}
              {from} → {to}
              {commit && ` · ${commit.subject} · ${commit.author}`}
            </span>
            <span className="sp" />
            <span className="t3 xs">Read only</span>
            <IconButton
              size="s"
              ghost
              icon={copied === pair.to ? 'check' : 'copy'}
              label="Copy destination commit hash"
              onClick={() => void copy(pair.to)}
            />
            <button
              className="btn sm ghost"
              type="button"
              title="Create branch from destination"
              data-testid="branch-from-here"
              onClick={() => create(pair.to)}
            >
              <Icon name="branch" size="s" />
              Branch…
            </button>
          </div>
        )}
        <div className="fill review-diff" onContextMenu={ask.onContextMenu}>
          <div className="scroll" ref={body}>
            {error || pathMissing ? (
              <Empty
                icon="warn"
                title={list.error ? 'Could not compare commits' : 'Could not read this patch'}
                action={
                  <div className="row gap-2">
                    <button
                      className="btn"
                      type="button"
                      onClick={() => (list.error ? list.reload() : retry((r) => r + 1))}
                    >
                      Try again
                    </button>
                    {back && back.query !== query && (
                      <button type="button" className="btn ghost" onClick={() => h.select(back)}>
                        Back to previous comparison
                      </button>
                    )}
                  </div>
                }
              >
                {error?.message ?? 'Git returned no patch for this file.'}
              </Empty>
            ) : patch && pair ? (
              <ReviewDiff
                comparison={pair}
                key={path}
                review
                file={patch}
                mode="none"
                handlers={{}}
                layout={layout}
                leftLabel={from}
                rightLabel={to}
                wrap={wrap}
              />
            ) : (
              <Empty>
                {!query
                  ? h.error
                    ? 'History unavailable'
                    : h.loading
                      ? 'Reading history…'
                      : 'No commits yet'
                  : list.loading
                    ? 'Comparing commits…'
                    : !entries.length
                      ? 'No differences between these snapshots'
                      : !selected
                        ? 'No files match your filter.'
                        : 'Reading patch…'}
              </Empty>
            )}
          </div>
        </div>
      </Pane>
      {ask.layer}
      {branch && (
        <PromptModal
          title="New branch"
          label="Name"
          placeholder="feat/my-branch"
          confirm="Create & switch"
          onClose={() => create(undefined)}
          onSubmit={async (name) => {
            create(undefined);
            await run('git.branch.create', { name, from: branch, checkout: true });
          }}
        />
      )}
    </>
  );
}
