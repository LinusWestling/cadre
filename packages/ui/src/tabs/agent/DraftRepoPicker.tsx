import type { RecentRepo } from '@aieditor/shared';
import { type KeyboardEvent, useCallback, useRef, useState } from 'react';
import { useAction } from '../../api/action.ts';
import { IconButton } from '../../design/controls.tsx';
import { Icon } from '../../design/Icon.tsx';
import { PortalPopover } from '../../design/Popover.tsx';
import { projectOpenParams, useOpenRepository } from '../../domains/git/open.ts';
import { useApp } from '../../state/app.tsx';
import { listedRepos } from '../../state/repoLabel.ts';
import { matchRepos, moveRow } from './draftRepo.ts';

const repoIcon = (r: RecentRepo | undefined) => (r?.kind === 'folder' ? 'folder' : 'branch');

/**
 * The new session's repository, in its composer: the Agent tab spans every repository, so a new chat says
 * (and lets the user change) where it will work. The checkout toggle sits next to it.
 */
export function DraftRepoPicker({
  repoId,
  onPick,
}: {
  repoId: string | undefined;
  onPick: (repoId: string | null) => void;
}) {
  const { repos, labelOf } = useApp();
  const { openFolder, busy, available } = useOpenRepository((repo) => onPick(repo.id));
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const cur = repos.find((r) => r.id === repoId);
  // Removing takes a moment: a project picked meanwhile stays picked.
  const picked = useRef(repoId);
  picked.current = repoId;
  return (
    <>
      <button
        type="button"
        className={`mode ag-wt${cur ? '' : ' need'}`}
        aria-haspopup="dialog"
        aria-expanded={!!anchor}
        title={cur ? `New session in ${cur.path}` : 'Choose the project this session works in'}
        onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}
        data-testid="draft-repo"
      >
        <Icon name={repoIcon(cur)} size="s" />
        <span className="ell ag-draft-repo">{cur ? labelOf(cur) : 'Choose a project'}</span>
        <Icon name="cd" size="s" />
      </button>
      {anchor && (
        <RepoMenu
          anchor={anchor}
          repoId={repoId}
          onAdd={
            available
              ? () => {
                  setAnchor(null);
                  void openFolder();
                }
              : undefined
          }
          adding={busy}
          onPick={onPick}
          onRemoved={(id) => picked.current === id && onPick(null)}
          onClose={() => setAnchor(null)}
        />
      )}
    </>
  );
}

/** The height of a row and of the filter with the frame (agent.css .ag-repo-*). */
const ROW_H = 46;
const FRAME_H = 62;

/** The projects A to Z: type to filter, arrow keys move, and × takes one off the list. */
function RepoMenu({
  anchor,
  repoId,
  onAdd,
  adding,
  onPick,
  onRemoved,
  onClose,
}: {
  anchor: HTMLElement;
  repoId: string | undefined;
  onAdd: (() => void) | undefined;
  adding: boolean;
  onPick: (repoId: string) => void;
  onRemoved: (repoId: string) => void;
  onClose: () => void;
}) {
  const { api, repos, labelOf, toast } = useApp();
  const [query, setQuery] = useState('');
  const filter = useRef<HTMLInputElement>(null);

  // Opens with the current project in view (the popover draws its content a step after this mounts).
  const showCurrent = useCallback((el: HTMLDivElement | null) => {
    el?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' });
  }, []);
  const all = listedRepos(repos);
  const items = matchRepos(all, query, labelOf);
  const pick = (id: string) => {
    onClose();
    onPick(id);
  };
  const [restore] = useAction((r: RecentRepo) => api.call('repo.open', projectOpenParams(r.path)));
  const [remove, removing] = useAction(async (r: RecentRepo) => {
    await api.call('repo.forget', { repoId: r.id });
    onRemoved(r.id);
    filter.current?.focus();
    toast(`${labelOf(r)} is off the list. Its files and chats are untouched.`, 'info', {
      label: 'Undo',
      run: () => void restore(r),
    });
  });
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing) return;
    const inFilter = e.target === filter.current;
    if (e.key === 'Enter' && inFilter) {
      e.preventDefault();
      if (items[0]) pick(items[0].id);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const rows = [
        ...e.currentTarget.querySelectorAll<HTMLButtonElement>('.ag-repo-pick, .ag-repo-add:enabled'),
      ];
      const at = rows.findIndex(
        (r) => r === e.target || r.closest('.ag-repo-row')?.contains(document.activeElement),
      );
      const next = moveRow(at, rows.length, e.key === 'ArrowDown' ? 1 : -1);
      (rows[next] ?? filter.current)?.focus();
    }
  };
  return (
    <PortalPopover
      anchor={anchor}
      width={380}
      fit={FRAME_H + (onAdd ? ROW_H : 0) + Math.max(1, all.length) * ROW_H}
      onClose={onClose}
      className="ag-repo-pop"
      testId="draft-repo-menu"
    >
      <div className="ag-repo-menu" role="dialog" aria-label="Choose a project" onKeyDown={onKeyDown}>
        <label className="in">
          <Icon name="search" size="s" />
          <input
            ref={filter}
            // biome-ignore lint/a11y/noAutofocus: popover opened by an explicit click
            autoFocus
            placeholder="Find a project…"
            aria-label="Find a project"
            spellCheck={false}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            data-testid="draft-repo-filter"
          />
        </label>
        <div ref={showCurrent} className="ag-repo-list">
          {items.length === 0 && (
            <div className="t3 sm ag-repo-none">{all.length ? 'No project matches' : 'No projects yet'}</div>
          )}
          {items.map((r) => (
            <div key={r.id} className={`ag-repo-row${r.id === repoId ? ' on' : ''}`}>
              <button
                type="button"
                className="ag-repo-pick"
                aria-current={r.id === repoId}
                title={r.path}
                onClick={() => pick(r.id)}
                data-testid={`draft-repo-${r.id}`}
              >
                <Icon name={r.id === repoId ? 'check' : repoIcon(r)} size="s" />
                <span className="ag-repo-txt">
                  <span className="ell">{labelOf(r)}</span>
                  {/* The end of a long path says more than its start. */}
                  <span className="ag-repo-path ell">{`\u200e${r.path}\u200e`}</span>
                </span>
              </button>
              {onAdd && (
                <IconButton
                  icon="x"
                  label={`Remove ${labelOf(r)} from the list`}
                  title="Remove from the list (files and chats stay)"
                  size="s"
                  ghost
                  className="ag-repo-x"
                  disabled={removing}
                  onClick={() => void remove(r)}
                  data-testid={`draft-repo-remove-${r.id}`}
                />
              )}
            </div>
          ))}
        </div>
        {onAdd && (
          <button
            type="button"
            className="btn ag-repo-add"
            onClick={onAdd}
            disabled={adding}
            data-testid="draft-repo-add"
          >
            New workspace
            <span className="btn icon sm">
              <Icon name="plus" size="s" />
            </span>
          </button>
        )}
      </div>
    </PortalPopover>
  );
}
