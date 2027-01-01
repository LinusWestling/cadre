import type { RepoTaskSnapshot } from '@aieditor/shared';
import { type MouseEvent, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { IconButton } from '../../../design/controls.tsx';
import { Icon } from '../../../design/Icon.tsx';
import { reducedMotion, settle } from '../../../design/motion.ts';
import { useTasks } from '../../../domains/sessions/data.ts';
import type { RepoGroup } from '../../../domains/sessions/repoGroups.ts';
import { taskRepo, tasksIn } from '../../../domains/sessions/task.ts';
import { useApp } from '../../../state/app.tsx';
import { onTaskShow } from '../../../state/reviewLink.ts';
import { TaskDetail } from './TaskDetail.tsx';
import { TaskList } from './TaskList.tsx';
import './tasks.css';

type Group = Pick<RepoGroup, 'repoId' | 'name' | 'sessions' | 'needs'>;

/** Whose list a sidebar group shows. A linked worktree opened as a project has its main checkout's. */
const listOf = (group: Pick<Group, 'repoId' | 'sessions'>) =>
  group.sessions[0] ? taskRepo(group.sessions[0]) : group.repoId;

export const openTasks = (group: Pick<Group, 'repoId' | 'sessions'>, active: RepoTaskSnapshot['active']) =>
  tasksIn(listOf(group), active).open;

/** In a group's header, or (`rail`) among the collapsed sidebar's buttons. Accent while there is something to do. */
export function TaskGroupButton({
  group,
  active,
  open,
  rail = false,
}: {
  group: Group;
  active: RepoTaskSnapshot['active'];
  open: (group: Group, button: HTMLButtonElement) => void;
  rail?: boolean;
}) {
  const count = openTasks(group, active).length;
  const label = `${group.name} · ${count ? `${count} ${count === 1 ? 'task' : 'tasks'}` : 'Tasks'}`;
  const onClick = (e: MouseEvent<HTMLButtonElement>) => open(group, e.currentTarget);
  const tone = count ? ' sx-tasks-on' : '';
  return rail ? (
    <button
      type="button"
      className={`ib${tone}`}
      aria-label={label}
      title={label}
      onClick={onClick}
      data-testid="tasks-open"
    >
      <Icon name="layers" />
    </button>
  ) : (
    <IconButton
      icon="layers"
      label={label}
      size="s"
      ghost
      className={`sx-rg-tasks${tone}`}
      onClick={onClick}
      data-testid="tasks-open"
    />
  );
}

/** What stands in the pane moves, the pane does not. `from`: 1 deeper, -1 back. */
function slide(pane: Element | null | undefined, from: 1 | -1) {
  if (!pane || reducedMotion()) return;
  for (const part of pane.children)
    part.animate?.(
      [
        { opacity: 0, transform: `translateX(${from * 14}px)` },
        { opacity: 1, transform: 'none' },
      ],
      { duration: 150, easing: settle },
    );
}

interface Place {
  repoId: string;
  name: string;
  task?: string;
}

/** The list takes the sidebar's place. The chats stay mounted for their scroll position and the way back. */
export function useTaskNavigation(groups: readonly { g: Group }[]) {
  const { repos, labelOf } = useApp();
  const [place, setPlace] = useState<Place>();
  const trigger = useRef<HTMLElement | null>(null);
  const chats = useRef<HTMLElement | null>(null);
  const closed = useRef(false);

  const name = (repoId: string) => {
    const repo = repos.find((r) => r.id === repoId);
    return groups.find(({ g }) => listOf(g) === repoId)?.g.name ?? (repo ? labelOf(repo) : 'Tasks');
  };
  const nameOf = useRef(name);
  nameOf.current = name;
  useEffect(
    () =>
      onTaskShow(({ repoId, taskId }) => {
        trigger.current = null;
        setPlace({ repoId, name: nameOf.current(repoId), task: taskId });
      }),
    [],
  );

  useLayoutEffect(() => {
    if (place || !closed.current) return;
    closed.current = false;
    slide(chats.current, -1);
    const back = trigger.current?.isConnected
      ? trigger.current
      : chats.current?.querySelector<HTMLElement>('[data-testid=tasks-open]');
    back?.focus({ preventScroll: true });
  }, [place]);

  return {
    /** For the pane with the chats. */
    chats,
    open: (group: Group, button: HTMLButtonElement) => {
      trigger.current = button;
      setPlace({ repoId: listOf(group), name: group.name });
    },
    pane: place && (
      <TaskPane
        key={place.repoId}
        place={place}
        needs={groups.reduce((sum, { g }) => sum + g.needs, 0)}
        onOpen={(task) => setPlace((at) => at && { ...at, task })}
        // Saving can finish after the user went elsewhere.
        onLeave={(task) => setPlace((at) => (at?.task === task ? { ...at, task: undefined } : at))}
        onClose={() => {
          closed.current = true;
          setPlace(undefined);
        }}
      />
    ),
  };
}

function TaskPane({
  place: { repoId, name, task: at },
  needs,
  onOpen,
  onLeave,
  onClose,
}: {
  place: Place;
  needs: number;
  onOpen: (id: string) => void;
  onLeave: (id: string) => void;
  onClose: () => void;
}) {
  const tasks = useTasks(repoId);
  const task = at ? [...tasks.open, ...tasks.finished].find((t) => t.id === at) : undefined;
  const root = useRef<HTMLElement>(null);
  const listBack = useRef<HTMLButtonElement>(null);
  const detailBack = useRef<HTMLButtonElement>(null);
  const add = useRef<HTMLInputElement>(null);
  const rows = useRef(new Map<string, HTMLButtonElement>());
  const shown = useRef<string | null | undefined>(undefined);
  const level = task?.id ?? null;
  const empty = !tasks.open.length;

  // Runs when another level is shown, also when the open task is removed on another device.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a list that empties later must not take the focus
  useLayoutEffect(() => {
    const before = shown.current;
    if (before === level) return;
    shown.current = level;
    slide(root.current?.querySelector(level ? '.tl-detail' : '.tl-list'), level || !before ? 1 : -1);
    const target = level
      ? detailBack.current
      : before
        ? (rows.current.get(before) ?? listBack.current)
        : empty
          ? add.current
          : listBack.current;
    target?.focus({ preventScroll: true });
  }, [level]);

  return (
    <section
      className="tl"
      aria-label="Tasks"
      ref={root}
      tabIndex={-1}
      data-testid="sidebar-tasks"
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.nativeEvent.isComposing) return;
        e.stopPropagation();
        if (at && task) onLeave(at);
        else onClose();
      }}
    >
      {/* Mounted behind an open task: its place and an unfinished name survive. */}
      <div className="tl-list" hidden={!!task}>
        <TaskList
          name={name}
          tasks={tasks}
          needs={needs}
          onOpen={(t) => t.id && onOpen(t.id)}
          onClose={onClose}
          backRef={listBack}
          addRef={add}
          rowRef={(id, el) => {
            if (el) rows.current.set(id, el);
            else rows.current.delete(id);
          }}
        />
      </div>
      {at && task && (
        <div className="tl-detail" key={task.id}>
          <TaskDetail
            repoId={repoId}
            task={task}
            tasks={tasks}
            needs={needs}
            onBack={() => onLeave(at)}
            backRef={detailBack}
          />
        </div>
      )}
    </section>
  );
}
