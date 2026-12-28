import type { GitStatus } from '@aieditor/shared';
import { type ReactNode, useCallback, useState } from 'react';
import { IconButton, Segmented } from '../../design/controls.tsx';
import { RollingNumber } from '../../design/RollingNumber.tsx';
import { sendTreeCmd } from '../../domains/git/FileTree.tsx';
import { BasePicker } from './BasePicker.tsx';
import { FileBrowser } from './FileBrowser.tsx';
import { BaseList, ChangesList } from './FileList.tsx';
import type { Selection, Sidebar } from './selection.ts';
import type { useReviewActions } from './useReviewActions.ts';
import type { useReviewFiles } from './useReviewFiles.ts';
import { sendReviewCmd } from './util.ts';

const FILE_VIEWS = [
  { value: 'tree', label: 'Tree', title: 'Folders as a tree', testid: 'view-tree' },
  { value: 'list', label: 'List', title: 'Flat list', testid: 'view-list' },
] as const;

/** The file column: Changes / vs base / all files, the base picker, the lists and the commit box. */
export function ReviewSidebar({
  picker,
  status,
  error,
  sidebar,
  onSidebar,
  baseRef,
  onPickBase,
  baseOpen,
  onBaseOpen,
  fileView,
  onFileView,
  filter,
  onFilter,
  files,
  sel,
  onSelect,
  actions,
  browsePath,
  onBrowse,
  commitBar,
}: {
  picker: ReactNode;
  status: GitStatus;
  error: Error | undefined;
  sidebar: Sidebar;
  onSidebar: (s: Sidebar) => void;
  baseRef: string | null;
  onPickBase: (b: string) => void;
  baseOpen: boolean;
  onBaseOpen: (open: boolean) => void;
  fileView: 'tree' | 'list';
  onFileView: (v: 'tree' | 'list') => void;
  filter: string;
  onFilter: (f: string) => void;
  files: ReturnType<typeof useReviewFiles>;
  sel: Selection | null;
  onSelect: (s: Selection | null) => void;
  actions: ReturnType<typeof useReviewActions>;
  browsePath: string | null;
  onBrowse: (path: string) => void;
  commitBar: ReactNode;
}) {
  const [baseAnchor, setBaseAnchor] = useState<HTMLButtonElement | null>(null);
  const closeBase = useCallback(() => onBaseOpen(false), [onBaseOpen]);
  const head = status.branch;
  const changedCount = status.entries.length;
  const { fq } = files;
  const tabs = [
    {
      value: 'changes',
      label: (
        <span>
          Changes <RollingNumber key={status.repoId} value={changedCount} />
        </span>
      ),
      testid: 'tab-changes',
    },
    {
      value: 'base',
      label: `vs ${baseRef ?? 'base'}`,
      testid: 'tab-base',
      disabled: !head.oid,
      title: !head.oid
        ? 'No commits yet: nothing to compare against'
        : baseRef
          ? `Everything since ${baseRef}`
          : 'Choose a base branch',
    },
  ] as const;
  const pickTab = (v: Sidebar) => {
    if (v !== 'base') return onSidebar(v);
    if (!baseRef) return sendReviewCmd('base');
    onSidebar('base');
    onSelect(null);
  };

  return (
    <aside className="panel side rel review-files" data-testid="review-files">
      {picker}
      <div className="ph wrapbar review-side-h">
        <Segmented value={sidebar} options={tabs} onChange={pickTab} ariaLabel="Files to review" />
        <span className="sp" />
        <IconButton
          icon="folder"
          label="All files"
          size="s"
          ghost
          className={sidebar === 'files' ? 'on' : undefined}
          onClick={() => onSidebar(sidebar === 'files' ? 'changes' : 'files')}
          data-testid="tab-files"
        />
        <IconButton
          icon="branch"
          label="Choose base branch"
          size="s"
          ghost
          ref={setBaseAnchor}
          onClick={() => onBaseOpen(!baseOpen)}
          data-testid="base-btn"
        />
        {baseOpen && (
          <BasePicker
            anchor={baseAnchor}
            current={head.branch}
            chosen={baseRef}
            upstream={head.upstream}
            onPick={onPickBase}
            onClose={closeBase}
          />
        )}
      </div>
      <div className="fill">
        <div className="scroll">
          <div className="list flist">
            {error && <div className="bad-t sm">{error.message}</div>}
            {(sidebar !== 'changes' || changedCount > 0) && (
              <div className="ftoolbar" data-testid="tree-toolbar">
                {sidebar !== 'files' && (
                  <Segmented
                    value={fileView}
                    options={FILE_VIEWS}
                    onChange={onFileView}
                    ariaLabel="File layout"
                  />
                )}
                <span className="sp" />
                {(sidebar === 'files' || fileView === 'tree') && (
                  <>
                    {sidebar !== 'files' && (
                      <IconButton
                        icon="expandall"
                        label="Expand all folders"
                        size="s"
                        ghost
                        onClick={() => sendTreeCmd('expand')}
                        data-testid="expand-all"
                      />
                    )}
                    <IconButton
                      icon="collapseall"
                      label="Collapse all folders"
                      size="s"
                      ghost
                      onClick={() => sendTreeCmd('collapse')}
                      data-testid="collapse-all"
                    />
                  </>
                )}
              </div>
            )}
            {sidebar === 'changes' && (
              <>
                {status.clean && <div className="t3 sm review-note">Working tree clean</div>}
                {(changedCount >= 5 || filter) && (
                  <input
                    className="ffilter"
                    data-testid="file-filter"
                    placeholder="Filter files  /"
                    aria-label="Filter changed files"
                    value={filter}
                    onChange={(e) => onFilter(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'ArrowDown' || e.key === 'Enter') {
                        e.preventDefault();
                        document
                          .querySelector<HTMLElement>('[data-tree-row],[data-testid=file-row]')
                          ?.focus();
                      }
                    }}
                  />
                )}
                {fq && files.items.length === 0 && (
                  <div className="t3 sm review-note">No changed file matches “{filter.trim()}”.</div>
                )}
                <ChangesList
                  tree={fileView === 'tree'}
                  filter={fq}
                  items={files.changes}
                  counts={status.counts}
                  bulk={actions.bulkAction}
                  staged={files.staged}
                  unstaged={files.unstaged}
                  sel={sel}
                  onSelect={onSelect}
                  onStage={(p) => void actions.stage(p)}
                  onUnstage={(p) => void actions.unstage(p)}
                  onBulk={(action) => void actions.stageAll(action)}
                />
              </>
            )}
            {sidebar === 'base' && baseRef && (
              <BaseList
                tree={fileView === 'tree'}
                filter={fq}
                base={baseRef}
                files={files.baseFiles}
                diffs={files.baseDiffs}
                sel={sel}
                onSelect={onSelect}
              />
            )}
            {sidebar === 'files' && <FileBrowser selected={browsePath} onOpen={onBrowse} />}
          </div>
        </div>
      </div>
      {sidebar === 'changes' && commitBar}
    </aside>
  );
}
