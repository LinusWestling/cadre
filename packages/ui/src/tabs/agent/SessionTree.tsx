import type {
  AgentBackendInfo,
  BackendId,
  PermissionRequest,
  ProviderId,
  SessionSummary,
} from '@aieditor/shared';
import { type KeyboardEvent as ReactKeyEvent, useCallback, useMemo, useState } from 'react';
import { IconButton } from '../../design/controls.tsx';
import { useDragResize } from '../../design/hooks/useDragResize.ts';
import { useNow } from '../../design/hooks/useNow.ts';
import { readPref, writePref } from '../../design/hooks/usePref.ts';
import { Icon } from '../../design/Icon.tsx';
import { Menu, type MenuItem } from '../../design/Popover.tsx';
import { RollingNumber } from '../../design/RollingNumber.tsx';
import { groupArchived, isLive } from '../../domains/sessions/archive.ts';
import { attentionCounts, type SessionVisits } from '../../domains/sessions/attention.ts';
import { RepoTaskPin } from '../../domains/sessions/components/TaskPin.tsx';
import { useAutoResumeLabels } from '../../domains/sessions/data.ts';
import { anchorPermissions, sidebarAnchor, sidebarSessions } from '../../domains/sessions/lanes.ts';
import { buildTree, keeps, sameTitleTags } from '../../domains/sessions/list.ts';
import { useApp } from '../../state/app.tsx';
import { isFolded } from './scope.ts';
import { ArchiveActions } from './sidebar/ArchiveActions.tsx';
import { clampSide, parseSideWidth, SIDE_DEFAULT, SIDE_MAX, SIDE_MIN, WIDTH_KEY } from './sidebar/layout.ts';
import { type RowEnv, SessionRow } from './sidebar/SessionRow.tsx';
import { SidebarHead } from './sidebar/SidebarHead.tsx';
import { useAttentionOrder } from './sidebar/useAttentionOrder.ts';
import { useSidebarState } from './sidebar/useSidebarState.ts';

// Kept importable from here: AgentTab, Chat and the timeline tests use these names from this file.
export { SessionRail } from './sidebar/SessionRail.tsx';
export { sameTitleTags };

export function YoloTag() {
  return (
    <span className="yolo-tag" title="Yolo skips tool approvals">
      <Icon name="bolt" />
      YOLO
    </span>
  );
}

interface MenuState {
  items: MenuItem[];
  at: { x: number; y: number };
  testid: string;
}

/** Up/Down/Home/End move between the tree's rows. */
function listKeys(e: ReactKeyEvent<HTMLDivElement>) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
  const el = e.target as HTMLElement;
  if (el.getAttribute('role') !== 'treeitem') return;
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="treeitem"]')];
  const i = items.indexOf(el);
  const to =
    e.key === 'Home'
      ? 0
      : e.key === 'End'
        ? items.length - 1
        : Math.min(items.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)));
  e.preventDefault();
  items[to]?.focus();
}

/** Session tree (ag-chat left panel): quiet rows, sub-sessions nested on one guide line, resizable. */
export function SessionTree({
  sessions: every,
  visits,
  byBackend,
  selected: open,
  perms: requests,
  draft,
  onSelect,
  onTask,
  onNew,
  onNewIn,
  onResume,
  onSelectDraft,
  onArchive,
  onUnarchive,
  onArchiveFinished,
  onDelete,
}: {
  sessions: SessionSummary[];
  visits: SessionVisits;
  byBackend: ReadonlyMap<BackendId, AgentBackendInfo>;
  selected: string | null;
  perms: PermissionRequest[];
  /** A new-session draft (no session exists until the user sends). */
  draft?: { provider: ProviderId; repoId?: string | undefined; selected: boolean } | undefined;
  onSelect: (id: string) => void;
  onTask: (id: string) => void;
  onNew: () => void;
  /** The + on a repository heading (All repositories): a new session in that repository. */
  onNewIn: (repoId: string) => void;
  /** "Resume a CLI session": opens the resume list. */
  onResume: () => void;
  onSelectDraft: () => void;
  /** Archive one session (the caller confirms when it is running). */
  onArchive: (s: SessionSummary) => void;
  onUnarchive: (s: SessionSummary) => void;
  /** Archive these finished children of `parent` in one go. */
  onArchiveFinished: (parent: SessionSummary, children: SessionSummary[]) => void;
  /** Delete these archived sessions for good (the caller confirms). */
  onDelete: (ids: string[]) => void;
}) {
  const { repos, repo, labelOf } = useApp();
  /* Sub-agents are lanes in their session's chat, not rows here: the row they run in carries their state and
     their requests, and stays the selected one while a sub-agent's transcript is open. */
  const everyById = useMemo(() => new Map(every.map((s) => [s.id, s])), [every]);
  const sessions = useMemo(() => sidebarSessions(every), [every]);
  const selected = open && sidebarAnchor(open, everyById);
  const perms = useMemo(() => anchorPermissions(requests, everyById), [requests, everyById]);
  const everyTree = useMemo(() => buildTree(every), [every]);
  const now = useNow(every.some(isLive) ? 5000 : 30_000);
  const { active, archived } = useMemo(() => groupArchived(sessions), [sessions]);
  const archTree = useMemo(() => buildTree(archived), [archived]);
  const tags = useMemo(
    () => sameTitleTags([...sessions].sort((a, b) => a.createdAt.localeCompare(b.createdAt))),
    [sessions],
  );
  const byId = useMemo(() => new Map(sessions.map((s) => [s.id, s])), [sessions]);
  const autoResumes = useAutoResumeLabels(sessions);
  const permSet = useMemo(() => new Set(perms.map((p) => p.sessionId)), [perms]);
  const { groups, pins, archivedTasks, ranks, pointer } = useAttentionOrder(every, requests, visits);
  const repoName = useMemo(() => new Map(repos.map((r) => [r.id, labelOf(r)])), [repos, labelOf]);
  const ui = useSidebarState(selected, everyById);
  const { q } = ui;
  /* The user's choice alone: a selected archived session reveals the group once (useSidebarState) but
     never keeps it open, so the heading collapses it even while that chat is the selected one. */
  const archivedShown = ui.archivedOpen;

  const [menu, setMenu] = useState<MenuState | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const openMenu = (s: SessionSummary, finished: SessionSummary[], x: number, y: number) =>
    setMenu({
      items: [
        s.archived
          ? { label: 'Unarchive', icon: 'undo', run: () => onUnarchive(s), testid: 'menu-unarchive' }
          : { label: 'Archive', icon: 'archive', run: () => onArchive(s), testid: 'menu-archive' },
        ...(s.archived
          ? [
              {
                label: 'Delete permanently',
                icon: 'trash',
                danger: true,
                run: () => onDelete([s.id]),
                testid: 'menu-delete',
              },
            ]
          : []),
        ...(finished.length > 0
          ? [
              {
                label: `Archive finished (${finished.length})`,
                icon: 'archive',
                run: () => onArchiveFinished(s, finished),
                testid: 'menu-archive-finished',
              },
            ]
          : []),
      ],
      at: { x, y },
      testid: 'session-menu',
    });
  const plusMenu = (x: number, y: number) =>
    setMenu({
      items: [
        { label: 'New session', icon: 'plus', run: onNew, testid: 'menu-new' },
        { label: 'Resume a CLI session…', icon: 'history', run: onResume, testid: 'menu-resume' },
      ],
      at: { x, y },
      testid: 'new-menu',
    });

  /* width: dragged by the grip, arrow keys step it, Home or a double click resets it */
  const side = useDragResize({
    initial: () => readPref(WIDTH_KEY, SIDE_DEFAULT, parseSideWidth),
    clamp: clampSide,
    onCommit: (w) => writePref(WIDTH_KEY, w),
  });
  const setWidth = (w: number) => {
    side.setSize(w);
    writePref(WIDTH_KEY, w);
  };
  const gripKey = (e: ReactKeyEvent<HTMLDivElement>) => {
    const d = e.key === 'ArrowLeft' ? -16 : e.key === 'ArrowRight' ? 16 : 0;
    if (!d && e.key !== 'Home') return;
    e.preventDefault();
    setWidth(d ? clampSide(side.size + d) : SIDE_DEFAULT);
  };

  const handoffs = useMemo(
    () => new Set(every.flatMap((s) => (s.handoffFromId ? [s.handoffFromId] : []))),
    [every],
  );
  const env: RowEnv = {
    handoffs,
    every,
    everyTree,
    ranks,
    byBackend,
    selected,
    perms,
    permSet,
    byId,
    autoResumes,
    tags,
    now,
    q,
    repoName,
    kidsOpen: ui.kidsOpen,
    finOpen: ui.finOpen,
    toggleKids: ui.toggleKids,
    toggleFinished: ui.toggleFinished,
    onSelect,
    onArchive,
    onUnarchive,
    onArchiveFinished,
    onDelete,
    picked: ui.picked,
    togglePick: ui.togglePick,
    openMenu,
  };
  const row = (t: typeof archTree, s: SessionSummary, inArchive = false) => (
    <SessionRow key={s.id} env={env} tree={t} s={s} depth={0} inArchive={inArchive} matchedAbove={false} />
  );

  const [tasksOpen, setTasksOpen] = useState(false);
  const matches = (title: string) => title.toLowerCase().includes(q);
  const pastTasks = archivedTasks.filter(
    ({ task, repoId }) => matches(task.title) || matches(repoName.get(repoId) ?? ''),
  );
  const archRoots = archTree.roots.filter((s) => !q || keeps(archTree, s, q));

  /* The unsent new-session row. It belongs to the repository it will start in: inside that group when it has one. */
  const draftRepo = draft?.repoId ?? repo?.id;
  const draftGroup = groups.some(({ g }) => g.repoId === draftRepo);
  const draftRow = draft && (
    <div className={`sx-row${draft.selected ? ' on' : ''}`} role="none">
      <button
        type="button"
        role="treeitem"
        aria-level={1}
        aria-selected={draft.selected}
        className="sx"
        onClick={onSelectDraft}
        data-testid="draft-row"
      >
        <span className="sx-l1">
          <i className="sx-dot idle" />
          <span className="sx-t dim">New session</span>
        </span>
        <span className="sx-l2">
          <span className="sx-st">Draft</span>
        </span>
      </button>
    </div>
  );

  const none = active.length === 0 && archived.length === 0 && !pins.size && !archivedTasks.length && !draft;
  return (
    <div className={`sx-wrap${side.dragging ? ' drag' : ''}`} style={{ width: side.size }}>
      <aside className="panel side sx" data-testid="session-tree">
        <SidebarHead filter={ui.filter} onNew={onNew} onPlusMenu={plusMenu} />
        <div className="sx-list" role="tree" aria-label="Sessions" onKeyDown={listKeys} {...pointer}>
          {draft && !draftGroup && draftRow}
          {none ? (
            <div className="sx-none">No sessions yet</div>
          ) : (
            <>
              {groups.length === 0 && !q && !draft && <div className="sx-none">No active sessions</div>}
              {q &&
                groups.every(({ tree: t }) => !t.roots.some((r) => keeps(t, r, q))) &&
                archRoots.length === 0 &&
                !pastTasks.length &&
                ![...pins.values()].some((p) => matches(p.task.title)) && (
                  <div className="sx-none">Nothing matches</div>
                )}
              {groups.map(({ g, tree: t, foldRank }) => {
                const shown = t.roots.filter((r) => !q || keeps(t, r, q));
                const pin = pins.get(g.repoId);
                const chatId = pin?.chatId;
                const showPin = pin && (matches(pin.task.title) || shown.some((s) => s.id === chatId));
                if (q && shown.length === 0 && !showPin) return null;
                const folded =
                  q === '' &&
                  isFolded(g, ui.repoFolds, {
                    current: repo?.id,
                    defaultOpen: foldRank < 3 || g.total === 0,
                  });
                const sum = g.total ? attentionCounts(g) : '1 task';
                return (
                  <div
                    className={`sx-rg${g.needs > 0 ? ' need' : ''}`}
                    key={g.repoId}
                    data-testid="repo-group"
                  >
                    <div className="sx-rgr">
                      <button
                        type="button"
                        className="sx-rgh"
                        aria-expanded={!folded}
                        title={`${g.name} · ${sum}`}
                        data-testid="repo-group-toggle"
                        onClick={() => ui.toggleGroup(g.repoId, !folded)}
                      >
                        <Icon name={folded ? 'cr' : 'cd'} size="s" />
                        <span className="n">{g.name}</span>
                        <span className="sp" />
                        <span className="c" data-testid="repo-group-count">
                          {sum}
                        </span>
                      </button>
                      <IconButton
                        icon="plus"
                        label={`New session in ${g.name}`}
                        size="s"
                        ghost
                        className="sx-rg-new"
                        data-testid="repo-group-new"
                        onClick={() => onNewIn(g.repoId)}
                      />
                    </div>
                    {!folded && showPin && (
                      <RepoTaskPin
                        repoId={pin.repoId}
                        task={pin.task}
                        archived={false}
                        onOpen={chatId ? () => onTask(chatId) : undefined}
                      />
                    )}
                    {g.repoId === draftRepo && draft && draftRow}
                    {!folded && shown.map((s) => row(t, s))}
                  </div>
                );
              })}
              {pastTasks.length > 0 && (
                <div className="sx-archived" data-testid="archived-tasks">
                  <button
                    type="button"
                    className="sx-archived-h"
                    aria-expanded={tasksOpen || !!q}
                    onClick={() => setTasksOpen(!tasksOpen)}
                  >
                    <span>
                      Archived tasks · <RollingNumber value={pastTasks.length} />
                    </span>
                    <Icon name={tasksOpen || q ? 'cd' : 'cr'} size="s" />
                  </button>
                  {(tasksOpen || q) &&
                    pastTasks.map(({ repoId, task }) => (
                      <RepoTaskPin key={`${repoId}:${task.revision}`} repoId={repoId} task={task} archived />
                    ))}
                </div>
              )}
              {archived.length > 0 && (!q || archRoots.length > 0) && (
                <div className="sx-archived" data-testid="archived-group">
                  <div className="sx-archived-r">
                    <button
                      type="button"
                      className="sx-archived-h"
                      aria-expanded={archivedShown || q !== ''}
                      aria-controls="archived-list"
                      onClick={() => {
                        if (archivedShown) ui.setPicked(null);
                        ui.toggleArchived();
                      }}
                      data-testid="archived-toggle"
                    >
                      <span>
                        Archived chats · <RollingNumber value={archived.length} />
                      </span>
                      <Icon name={archivedShown || q ? 'cd' : 'cr'} size="s" />
                    </button>
                    {(archivedShown || q !== '') && (
                      <ArchiveActions
                        picked={ui.picked}
                        shownIds={archived.map((s) => s.id)}
                        onPick={ui.setPicked}
                        onDelete={(ids) => onDelete(ids)}
                      />
                    )}
                  </div>
                  {(archivedShown || q !== '') && (
                    // biome-ignore lint/a11y/useSemanticElements: tree group, not a form fieldset
                    <div id="archived-list" role="group">
                      {archRoots.map((s) => row(archTree, s, true))}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
        {menu && <Menu items={menu.items} at={menu.at} onClose={closeMenu} testId={menu.testid} />}
      </aside>
      {/* biome-ignore lint/a11y/useSemanticElements: a draggable splitter, <hr> cannot take focus or the pointer */}
      <div
        className="sx-grip"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize sessions panel"
        aria-valuemin={SIDE_MIN}
        aria-valuemax={SIDE_MAX}
        aria-valuenow={side.size}
        tabIndex={0}
        {...side.handleProps}
        onKeyDown={gripKey}
        onDoubleClick={() => setWidth(SIDE_DEFAULT)}
        data-testid="session-grip"
      />
    </div>
  );
}
