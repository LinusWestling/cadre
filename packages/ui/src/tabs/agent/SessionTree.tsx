import type {
  AgentBackendInfo,
  BackendId,
  PermissionRequest,
  ProviderId,
  SessionSummary,
} from '@aieditor/shared';
import { type KeyboardEvent as ReactKeyEvent, useCallback, useMemo, useState } from 'react';
import { useDragResize } from '../../design/hooks/useDragResize.ts';
import { useNow } from '../../design/hooks/useNow.ts';
import { readPref, writePref } from '../../design/hooks/usePref.ts';
import { Icon } from '../../design/Icon.tsx';
import { Menu, type MenuItem } from '../../design/Popover.tsx';
import { groupArchived, isLive } from '../../domains/sessions/archive.ts';
import { attentionCounts, type SessionVisits } from '../../domains/sessions/attention.ts';
import { RepoTaskPin } from '../../domains/sessions/components/TaskPin.tsx';
import { useAutoResumeLabels } from '../../domains/sessions/data.ts';
import { anchorPermissions, sidebarAnchor, sidebarSessions } from '../../domains/sessions/lanes.ts';
import { buildTree, keeps, matchesFilter, sameTitleTags } from '../../domains/sessions/list.ts';
import { isQuestionRequest } from '../../domains/sessions/logic.ts';
import { useApp } from '../../state/app.tsx';
import { isFolded } from './scope.ts';
import { ArchiveDock, ArchivedTask } from './sidebar/ArchiveDock.tsx';
import { type ArchivedTasks, archiveRows, taskKey } from './sidebar/archiveList.ts';
import { clampSide, parseSideWidth, SIDE_DEFAULT, SIDE_MAX, SIDE_MIN, WIDTH_KEY } from './sidebar/layout.ts';
import { RepositoryGroup } from './sidebar/RepositoryGroup.tsx';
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

/** Resizable desktop sidebar with cards grouped by repository. */
export function SessionTree({
  loaded,
  sessions: every,
  visits,
  byBackend,
  selected: open,
  perms: requests,
  draft,
  onSelect,
  onPress,
  onCancelPress,
  onTask,
  automation,
  onNew,
  onNewIn,
  onResume,
  onSelectDraft,
  onArchive,
  onUnarchive,
  onArchiveFinished,
  leaving,
  onDelete,
}: {
  loaded: boolean;
  sessions: SessionSummary[];
  visits: SessionVisits;
  byBackend: ReadonlyMap<BackendId, AgentBackendInfo>;
  selected: string | null;
  perms: PermissionRequest[];
  /** A new-session draft (no session exists until the user sends). */
  draft?: { provider: ProviderId; repoId?: string | undefined; selected: boolean } | undefined;
  onSelect: (id: string) => void;
  onPress: (id: string) => void;
  onCancelPress: () => void;
  onTask: (id: string) => void;
  automation: { active: boolean; open: () => void };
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
  /** Sessions being archived now. */
  leaving: ReadonlySet<string>;
  /** Delete these archived sessions for good (the caller confirms). */
  onDelete: (ids: string[], tasks?: ArchivedTasks) => void;
}) {
  const { repos, repo, labelOf } = useApp();
  /* Sub-agents are lanes in their session's chat, not rows here: the row they run in carries their state and
     their requests, and stays the selected one while a sub-agent's transcript is open. */
  const everyById = useMemo(() => new Map(every.map((s) => [s.id, s])), [every]);
  const sessions = useMemo(() => sidebarSessions(every), [every]);
  const selected = open && sidebarAnchor(open, everyById);
  const selectedSession = selected ? everyById.get(selected) : undefined;
  const perms = useMemo(() => anchorPermissions(requests, everyById), [requests, everyById]);
  const requestById = useMemo(() => new Map(requests.map((p) => [p.id, p])), [requests]);
  const everyTree = useMemo(() => buildTree(every), [every]);
  const now = useNow(every.some(isLive) ? 5000 : 30_000);
  const { active, archived } = useMemo(() => groupArchived(sessions), [sessions]);
  const tags = useMemo(
    () => sameTitleTags([...sessions].sort((a, b) => a.createdAt.localeCompare(b.createdAt))),
    [sessions],
  );
  const byId = useMemo(() => new Map(sessions.map((s) => [s.id, s])), [sessions]);
  const autoResumes = useAutoResumeLabels(sessions);
  const { groups, pins, archivedTasks, ranks, pointer, spawnApprovals } = useAttentionOrder(
    every,
    requests,
    visits,
  );
  const approvals = useMemo(
    () =>
      [...perms.filter((p) => !isQuestionRequest(p)), ...spawnApprovals].sort((a, b) =>
        a.createdAt.localeCompare(b.createdAt),
      ),
    [perms, spawnApprovals],
  );
  const permSet = useMemo(
    () => new Set([...perms, ...spawnApprovals].map((p) => p.sessionId)),
    [perms, spawnApprovals],
  );
  const repoName = useMemo(() => new Map(repos.map((r) => [r.id, labelOf(r)])), [repos, labelOf]);
  const ui = useSidebarState(selected, everyById, loaded);
  const { q } = ui;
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
        ...repos.map((r) => ({ label: labelOf(r), icon: 'folder', run: () => onNewIn(r.id) })),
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
  const reviewApproval = (id: string) => {
    ui.revealApproval(id);
    onSelect(id);
  };
  const env: RowEnv = {
    reviewApproval,
    handoffs,
    every,
    everyTree,
    ranks,
    byBackend,
    selected,
    perms,
    requests: requestById,
    permSet,
    approvals,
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
    onPress,
    onCancelPress,
    onArchive,
    onUnarchive,
    onArchiveFinished,
    leaving,
    onDelete,
    picked: ui.picked,
    togglePick: ui.togglePick,
    openMenu,
  };
  const archiveMatches = useMemo(
    () => archived.filter((s) => matchesFilter(s, q) || repoName.get(s.repoId)?.toLowerCase().includes(q)),
    [archived, q, repoName],
  );
  const archTree = useMemo(() => buildTree(archiveMatches), [archiveMatches]);
  const row = (t: typeof archTree, s: SessionSummary, inArchive = false) => (
    <SessionRow
      key={s.id}
      env={env}
      tree={t}
      s={s}
      depth={0}
      inArchive={inArchive}
      matchedAbove={inArchive || (!!q && !!repoName.get(s.repoId)?.toLowerCase().includes(q))}
    />
  );

  const matches = (title: string) => title.toLowerCase().includes(q);
  const pastTasks = archivedTasks.filter(
    ({ task, repoId }) => matches(task.title) || matches(repoName.get(repoId) ?? ''),
  );
  const visible = groups.flatMap(({ g, tree, foldRank }) => {
    const repoMatch = matches(g.name);
    const shown = tree.roots.filter((r) => repoMatch || keeps(tree, r, q));
    const shownPins = (pins.get(g.repoId) ?? []).filter(
      (pin) => repoMatch || matches(pin.task.title) || shown.some((s) => s.id === pin.chatId),
    );
    if (q && !shown.length && !shownPins.length) return [];
    const folded = isFolded(g, ui.repoFolds, {
      current: repo?.id,
      defaultOpen: !!q || foldRank < 3 || g.total === 0,
    });
    return [{ g, tree, shown, folded, shownPins }];
  });

  /* The unsent new-session row. It belongs to the repository it will start in: inside that group when it has one. */
  const draftRepo = draft?.repoId ?? repo?.id;
  const draftGroup = groups.some(({ g }) => g.repoId === draftRepo);
  const draftRow = !q && draft && (
    <div className={`sx-row t-idle${draft.selected ? ' on' : ''}`} role="none">
      <div className="sx-l1">
        <button
          type="button"
          role="treeitem"
          aria-level={1}
          aria-selected={draft.selected}
          className="sx-pick"
          onClick={onSelectDraft}
          data-testid="draft-row"
        >
          New session
        </button>
      </div>
      <span className="sx-state">
        <Icon name="edit" size="s" />
        Draft
      </span>
    </div>
  );

  const none = active.length === 0 && archived.length === 0 && !pins.size && !archivedTasks.length && !draft;
  return (
    <div className={`sx-wrap${side.dragging ? ' drag' : ''}`} style={{ width: side.size }}>
      <aside className="panel side sx" data-testid="session-tree">
        <SidebarHead
          filter={ui.filter}
          onNew={onNew}
          onPlusMenu={plusMenu}
          menuOpen={menu?.testid === 'new-menu'}
        />
        <button
          type="button"
          className="btn ghost sx-automations"
          aria-pressed={automation.active}
          onClick={automation.open}
        >
          <Icon name="clock" />
          Automations
        </button>
        <div className="sx-list" role="tree" aria-label="Sessions" onKeyDown={listKeys} {...pointer}>
          {draft && !draftGroup && draftRow}
          {none ? (
            <div className="sx-none">No sessions yet</div>
          ) : (
            <>
              {groups.length === 0 && !q && !draft && <div className="sx-none">No active sessions</div>}
              {q && !visible.length && (
                <div className="sx-none">
                  {archiveMatches.length || pastTasks.length
                    ? 'Matches in the archive below'
                    : 'Nothing matches'}
                </div>
              )}
              {visible.map(({ g, tree: t, folded, shown, shownPins }) => {
                const sum = g.total
                  ? attentionCounts(g)
                  : shownPins.length === 1
                    ? '1 task'
                    : `${shownPins.length} tasks`;
                const approval = approvals.find((p) => {
                  const owner = byId.get(p.sessionId);
                  return owner?.repoId === g.repoId && !owner.archived;
                });
                const hasDraft = g.repoId === draftRepo && !!draft;
                return (
                  <RepositoryGroup
                    key={g.repoId}
                    name={g.name}
                    folder={g.folder}
                    folded={folded}
                    draft={hasDraft && draftRow}
                    current={
                      (hasDraft && !!draft?.selected) ||
                      (selectedSession?.repoId === g.repoId && !selectedSession.archived)
                    }
                    needs={g.needs > 0}
                    running={g.running > g.paused && !g.ready}
                    summary={sum}
                    onToggle={() => ui.foldGroup(g.repoId, !folded)}
                    onNew={() => onNewIn(g.repoId)}
                    onReview={approval && (() => reviewApproval(approval.sessionId))}
                  >
                    {shownPins.map(({ chatId, ...pin }) => (
                      <RepoTaskPin
                        key={pin.task.id ?? pin.task.revision}
                        repoId={pin.repoId}
                        task={pin.task}
                        archived={false}
                        onOpen={chatId ? () => onTask(chatId) : undefined}
                      />
                    ))}
                    {shown.map((s) => row(t, s))}
                  </RepositoryGroup>
                );
              })}
            </>
          )}
        </div>
        <ArchiveDock ui={ui} tasks={pastTasks} chatIds={archiveMatches.map((s) => s.id)} onDelete={onDelete}>
          <div
            role="tree"
            aria-multiselectable={!!ui.picked}
            aria-label="Archived chats and tasks"
            onKeyDown={listKeys}
          >
            {ui.archive &&
              archiveRows(archTree.roots, pastTasks).map((entry) =>
                !('id' in entry) ? (
                  <ArchivedTask key={taskKey(entry)} entry={entry} ui={ui} />
                ) : (
                  row(archTree, entry, true)
                ),
              )}
          </div>
        </ArchiveDock>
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
