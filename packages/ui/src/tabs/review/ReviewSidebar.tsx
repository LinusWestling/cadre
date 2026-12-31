import type { GitStatus } from '@aieditor/shared';
import type { ReactNode } from 'react';
import { IconButton, Segmented } from '../../design/controls.tsx';
import { Pane } from '../../design/Pane.tsx';
import { sendTreeCmd } from '../../domains/git/FileTree.tsx';
import { FileBrowser } from './FileBrowser.tsx';
import { BaseList, ChangesList } from './FileList.tsx';
import type { Selection, Sidebar } from './selection.ts';
import type { useReviewActions } from './useReviewActions.ts';
import type { useReviewFiles } from './useReviewFiles.ts';

export const FILE_VIEWS = [
  { value: 'tree', label: 'Tree', title: 'Folders as a tree', testid: 'view-tree' },
  { value: 'list', label: 'List', title: 'Flat list', testid: 'view-list' },
] as const;

/** The file column: Changes / vs base / all files, the base picker, the lists and the commit box. */
export function ReviewSidebar({
  picker,
  status,
  error,
  sidebar,
  baseRef,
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
  baseRef: string | null;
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
  const changedCount = status.entries.length;
  const { fq } = files;
  return (
    <Pane as="aside" className="rel review-files" data-testid="review-files">
      {picker}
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
                {status.clean && (
                  <div className="t3 sm review-note">
                    {actions.commitProgress?.phase === 'commit'
                      ? 'Committing changes…'
                      : 'Working tree clean'}
                  </div>
                )}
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
                  locked={actions.commitProgress?.phase === 'commit'}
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
    </Pane>
  );
}
