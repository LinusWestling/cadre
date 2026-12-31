import {
  type BoardColumn,
  type BoardTask,
  PERSONAL_BOARD,
  type RepoTaskSnapshot,
  type TaskBoard,
} from '@aieditor/shared';
import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useAction } from '../../api/action.ts';
import { IconButton } from '../../design/controls.tsx';
import { Icon } from '../../design/Icon.tsx';
import { Empty } from '../../design/layout.tsx';
import { ConfirmModal, Modal } from '../../design/Modal.tsx';
import { reducedMotion } from '../../design/motion.ts';
import { StatusNote } from '../../design/StatusNote.tsx';
import { CopyButton } from '../../domains/CopyButton.tsx';
import { DeleteArchivedTasks } from '../../domains/sessions/components/DeleteArchivedTasks.tsx';
import { RepoTaskPin } from '../../domains/sessions/components/TaskPin.tsx';
import { useBoard, useSessions, useTaskArchive, useTaskSnapshot } from '../../domains/sessions/data.ts';
import { taskRowText } from '../../domains/sessions/task.ts';
import { useApp } from '../../state/app.tsx';
import { BoardEditor } from './BoardEditor.tsx';
import { cardText, dropBefore, type Move, moveCard, retryMove, stepCard } from './board.ts';
import { ColumnsDialog } from './ColumnsDialog.tsx';
import { checkoutFor, combineBoards } from './combined.ts';
import './board.css';

type Props = {
  scope?: string;
  phone: boolean;
  createRequest: number;
  onRevealAll: (id: string) => void;
  actions: HTMLElement | null;
  request?: { id: string };
};
type Position = { x: number; scroll: Map<string, number>; last?: string; revealed?: { id: string } };
const positions = new Map<string, Position>();

export function BoardView(props: Props) {
  return (
    <div className="plan-board">
      <Project key={props.scope ?? '*'} {...props} />
    </div>
  );
}
export default BoardView;

function Project({ scope, phone, createRequest, onRevealAll, actions, request }: Props) {
  const { repos = [], labelOf, repo } = useApp();
  const label = (id: string) => {
    const r = checkoutFor(id, repos, scope);
    return id === PERSONAL_BOARD ? 'No repository' : r ? labelOf(r) : 'Unknown repository';
  };
  const source = useBoard(scope || PERSONAL_BOARD);
  const all = useTaskSnapshot();
  const aggregate = scope === undefined;
  const view =
    source.data && (!aggregate || all.value)
      ? combineBoards(source.data, aggregate ? all.value : undefined, aggregate ? label : undefined)
      : undefined;
  const board = view?.board;
  const error = source.error ?? (aggregate ? all.error : undefined);
  const reload = () => Promise.all([source.reload(), all.reload()]);
  const key = scope ?? '*';
  const prev = useRef(createRequest);
  const [editing, edit] = useState<{ task?: BoardTask; column: string }>();
  useLayoutEffect(() => {
    if (createRequest !== prev.current) {
      prev.current = createRequest;
      edit({ column: 'backlog' });
    }
  }, [createRequest]);
  const current = editing?.task ? view?.owner(editing.task.id) : view?.primary;
  const checkout = (id: string) => checkoutFor(id, repos, scope)?.id ?? id;
  const project =
    current && (checkout(current.repoId) === repo?.id ? repo : checkoutFor(current.repoId, repos, scope));
  const [dialog, show] = useState<'columns' | 'archive'>();
  const [jump, setJump] = useState(false);
  const [position] = useState(() => {
    const view = positions.get(key) ?? { x: 0, scroll: new Map<string, number>() };
    positions.set(key, view);
    return view as Position;
  });
  const root = useRef<HTMLDivElement>(null);
  const [selected, select] = useState(position.last);
  const [reveal, setReveal] = useState<string>();
  const { list } = useSessions();
  useLayoutEffect(() => {
    const el = root.current;
    if (!el || !board?.columns.length) return;
    el.scrollLeft = position.x;
    for (const lane of el.querySelectorAll<HTMLElement>('[data-lane]'))
      lane.scrollTop = position.scroll.get(lane.dataset.lane ?? '') ?? 0;
    const observer = new ResizeObserver(() => setJump(el.scrollWidth > el.clientWidth + 1));
    observer.observe(el);
    return () => observer.disconnect();
  }, [position, board?.columns.length]);
  useLayoutEffect(() => {
    const id = reveal ?? (position.revealed !== request ? request?.id : undefined);
    if (!id || !board?.tasks[id]) return;
    const el = root.current?.querySelector<HTMLButtonElement>(`[data-card="${CSS.escape(id)}"] .board-face`);
    if (!el) return;
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    el.focus({ preventScroll: true });
    position.last = id;
    select(id);
    if (reveal) setReveal(undefined);
    else position.revealed = request;
  }, [board, reveal, request, position]);
  return (
    <>
      {actions &&
        board &&
        createPortal(
          <div className="board-actions row wrap">
            {scope && project?.kind === 'folder' && <span className="t2 sm">Folder</span>}
            {jump && (
              <select
                className="in"
                aria-label="Jump to column"
                value=""
                onChange={(e) =>
                  root.current
                    ?.querySelector<HTMLElement>(`[data-lane="${CSS.escape(e.target.value)}"]`)
                    ?.focus()
                }
              >
                <option value="" disabled>
                  Jump to…
                </option>
                {board.columns.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            )}
            <button type="button" className="btn ghost" onClick={() => show('columns')}>
              {aggregate ? 'Personal columns' : 'Columns'}
            </button>
            <button type="button" className="btn ghost" onClick={() => show('archive')}>
              <Icon name="archive" size="s" /> Archive ({board.archived.length})
            </button>
            <button type="button" className="btn pri" onClick={() => edit({ column: 'backlog' })}>
              <Icon name="plus" size="s" />
              New task
            </button>
          </div>,
          actions,
        )}
      {error && (
        <StatusNote tone="error" title={error.message}>
          <button type="button" className="btn" onClick={() => reload().catch(() => {})}>
            Retry
          </button>
        </StatusNote>
      )}
      {!board && !error && <StatusNote title="Loading board…" tone="busy" />}
      {board && view && (
        <>
          <div
            className="board-lanes"
            ref={root}
            onScroll={(e) => {
              position.x = e.currentTarget.scrollLeft;
            }}
          >
            <Lanes
              board={board}
              owner={view.owner}
              checkout={checkout}
              phone={phone}
              label={aggregate ? label : undefined}
              selected={selected}
              position={position}
              reveal={setReveal}
              edit={(column, task) => {
                position.last = task?.id;
                select(task?.id);
                edit({ column, task });
              }}
              chatStatus={new Map(list.filter((s) => !s.archived).map((s) => [s.id, s.state]))}
            />
          </div>
          {editing && current && (
            <BoardEditor
              board={current}
              phone={phone}
              initial={editing.task}
              column={editing.column}
              repo={project ?? undefined}
              sessions={list}
              close={() => edit(undefined)}
              saved={(id, destination) => {
                if (scope !== undefined && view.primary.repoId !== destination) onRevealAll(id);
                edit(undefined);
                setReveal(id);
              }}
            />
          )}
          {dialog === 'columns' && (
            <ColumnsDialog
              board={view.primary}
              project={checkout(view.primary.repoId)}
              close={() => show(undefined)}
            />
          )}
          {dialog === 'archive' && <Archive owner={view.owner} board={board} close={() => show(undefined)} />}
        </>
      )}
    </>
  );
}

function Archive({
  board,
  close,
  owner,
}: {
  owner: (id: string) => TaskBoard;
  board: TaskBoard;
  close: () => void;
}) {
  const [selection, set] = useState<RepoTaskSnapshot['archived']>();
  return (
    <Modal
      title={`Archived tasks (${board.archived.length})`}
      onClose={close}
      footer={
        <button
          className="btn bad"
          type="button"
          disabled={!board.archived.length}
          onClick={() => set(board.archived.map((task) => ({ repoId: owner(task.id).repoId, task })))}
        >
          Delete all…
        </button>
      }
    >
      {!board.archived.length && <Empty>No archived tasks in this repository</Empty>}
      {board.archived.map((task) => (
        <RepoTaskPin key={task.id} repoId={owner(task.id).repoId} task={task} archived />
      ))}
      {selection && <DeleteArchivedTasks tasks={selection} onClose={() => set(undefined)} />}
    </Modal>
  );
}

function Lanes({
  board,
  owner,
  checkout,
  phone,
  label,
  selected,
  position,
  reveal,
  edit,
  chatStatus,
}: {
  board: TaskBoard;
  owner: (id: string) => TaskBoard;
  checkout: (id: string) => string;
  phone: boolean;
  label?: (id: string) => string;
  selected?: string;
  position: Position;
  reveal: (id: string) => void;
  edit: (column: string, task?: BoardTask) => void;
  chatStatus: Map<string, string>;
}) {
  const { api, toast } = useApp();
  const dragRevision = useRef(0);
  const [drag, lift] = useState<BoardTask>();
  const [over, hover] = useState<{ column: string; beforeId?: string }>();
  const [confirmation, confirm] = useState<{ task: BoardTask; move: Move; name: string }>();
  const [moves, set] = useState<Record<string, { move: Move; failed: boolean }>>({});
  const { archive, busy: archiving } = useTaskArchive();
  const nodes = useRef(new Map<string, HTMLElement>());
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const [commit] = useAction(async (task: BoardTask, move: Move) => {
    const id = task.id;
    const el = nodes.current.get(id);
    const bounds = el?.getBoundingClientRect();
    const focused = el?.contains(document.activeElement);
    set((prev) => ({ ...prev, [id]: { move, failed: false } }));
    let ok = false;
    try {
      await api.call('session.changeBoard', { repoId: checkout(owner(id).repoId), change: move });
      ok = true;
      requestAnimationFrame(() => {
        const node = nodes.current.get(id);
        if (!node || !active.current) return;
        const rect = node.getBoundingClientRect();
        const viewport = node.closest('.board-lanes')?.getBoundingClientRect();
        const lane = node.closest('.board-lane')?.getBoundingClientRect();
        const visible =
          viewport &&
          lane &&
          rect.left >= viewport.left &&
          rect.right <= viewport.right &&
          rect.top >= lane.top &&
          rect.bottom <= lane.bottom;
        if (focused && document.activeElement === document.body)
          node.querySelector('button')?.focus({ preventScroll: true });
        if (visible && bounds && !reducedMotion())
          node.animate(
            [
              { transform: `translate(${bounds.left - rect.left}px,${bounds.top - rect.top}px)` },
              { transform: 'none' },
            ],
            { duration: 180, easing: 'ease-out' },
          );
        toast(
          `${task.title} moved to ${board.columns.find((c) => c.id === move.columnId)?.name}`,
          'info',
          visible ? undefined : { label: 'Show', run: () => reveal(id) },
        );
      });
    } finally {
      set((prev) => {
        const next = { ...prev };
        if (ok) delete next[id];
        else next[id] = { move, failed: true };
        return next;
      });
    }
  });
  const request = (task: BoardTask, move?: Move) => {
    if (!move || moves[task.id]?.failed === false) return;
    const dest = owner(task.id).columns.find((c) => c.id === move.columnId);
    if (!dest) return;
    if (task.completed !== (dest.role === 'done')) confirm({ task, move, name: dest.name });
    else void commit(task, move);
  };
  const clear = () => {
    lift(undefined);
    hover(undefined);
  };
  const destination = (column: BoardColumn, e: React.DragEvent) => {
    const node = (e.target as Element).closest<HTMLElement>('[data-card]');
    const rect = node?.getBoundingClientRect();
    const ids = column.taskIds.filter((id) => drag && owner(id) === owner(drag.id));
    if (node?.dataset.card && !ids.includes(node.dataset.card)) return;
    return dropBefore(
      ids,
      drag?.id ?? '',
      node?.dataset.card,
      !!rect && e.clientY > rect.top + rect.height / 2,
    );
  };
  return (
    <>
      {board.columns.map((column) => {
        const pending = Object.values(moves).filter((m) => !m.failed && m.move.columnId === column.id);
        return (
          <section
            key={column.id}
            tabIndex={-1}
            aria-label={column.name}
            data-lane={column.id}
            className={`board-lane${over?.column === column.id ? ' over' : ''}`}
            onScroll={(e) => position.scroll.set(column.id, e.currentTarget.scrollTop)}
            onDragOver={(e) => {
              if (!drag || !owner(drag.id).columns.some((c) => c.id === column.id)) return;
              e.preventDefault();
              hover({ column: column.id, beforeId: destination(column, e) });
            }}
            onDrop={(e) => {
              if (!drag || !owner(drag.id).columns.some((c) => c.id === column.id)) return;
              e.preventDefault();
              request(drag, moveCard(drag, column, dragRevision.current, destination(column, e)));
              clear();
            }}
          >
            <header className="row">
              <span className={`board-symbol ${column.role}`} aria-hidden="true" />
              <strong className="grow">{column.name}</strong>
              <span className="sm t2">{column.taskIds.length}</span>
              {!phone && (
                <IconButton
                  label={`Add task to ${column.name}`}
                  icon="plus"
                  ghost
                  onClick={() => edit(column.id)}
                />
              )}
            </header>
            {!!pending.length && <div className="board-cue">Moving here…</div>}
            {!column.taskIds.length && <div className="board-blank t2 sm">No tasks</div>}
            {column.taskIds.map((id, i) => {
              const task = board.tasks[id];
              if (!task) return null;
              const local = owner(id);
              const lane = local.columns.find((c) => c.id === column.id);
              if (!lane) return null;
              const index = lane.taskIds.indexOf(id);
              const state = moves[id];
              const retry = state?.failed ? retryMove(task, local, state.move) : undefined;
              const moving = state && !state.failed;
              const status = task.sessionIds.findLast((s) => local.bindings[s] === id && chatStatus.has(s));
              return (
                <article
                  key={id}
                  ref={(node) => {
                    if (node) nodes.current.set(id, node);
                    else nodes.current.delete(id);
                  }}
                  data-card={id}
                  className={`board-card${selected === id ? ' selected' : ''}${drag?.id === id ? ' lifted' : ''}${over?.beforeId === id ? ' before' : ''}`}
                  draggable={!phone && !moving}
                  onDragStart={(e) => {
                    dragRevision.current = local.revision;
                    lift(task);
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('text/plain', task.title);
                  }}
                  onDragEnd={clear}
                >
                  <div className="board-top row">
                    <button
                      className="bare board-face grow"
                      disabled={moving}
                      type="button"
                      onClick={() => edit(column.id, task)}
                    >
                      <strong>{task.title}</strong>
                      <span className="sm t2">
                        {label && label(local.repoId) + ' · '}
                        {taskRowText(task)}
                        {status && ` · Chat ${chatStatus.get(status)}`}
                      </span>
                    </button>
                    {/* Copy and Archive own the top right; the footer below keeps movement only. */}
                    {!phone && (
                      <span className="board-card-actions">
                        <CopyButton label="Copy card" text={() => cardText(task)} />
                        <IconButton
                          icon="archive"
                          ghost
                          size="s"
                          label={`Archive ${task.title}`}
                          disabled={archiving || !!moving}
                          onClick={async () => {
                            const next = column.taskIds[i + 1] ?? column.taskIds[i - 1];
                            const lane = nodes.current.get(id)?.closest('section');
                            if (await archive(local.repoId, task.revision, id))
                              requestAnimationFrame(() => {
                                if (document.activeElement === document.body)
                                  (nodes.current.get(next ?? '') ?? lane)?.querySelector('button')?.focus();
                              });
                          }}
                        />
                      </span>
                    )}
                  </div>
                  {moving ? (
                    <StatusNote
                      tone="busy"
                      title={`Moving to ${local.columns.find((c) => c.id === state.move.columnId)?.name}…`}
                    />
                  ) : (
                    <div className="board-controls row">
                      <select
                        aria-label={`Move ${task.title} to column`}
                        value={column.id}
                        onChange={(e) => {
                          const dest = local.columns.find((c) => c.id === e.target.value);
                          if (dest) request(task, moveCard(task, dest, local.revision));
                        }}
                      >
                        {local.columns.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        className="btn sm ghost"
                        aria-label={`Move ${task.title} up`}
                        disabled={!index}
                        onClick={() => request(task, stepCard(task, lane, local.revision, -1))}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="btn sm ghost"
                        aria-label={`Move ${task.title} down`}
                        disabled={index === lane.taskIds.length - 1}
                        onClick={() => request(task, stepCard(task, lane, local.revision, 1))}
                      >
                        ↓
                      </button>
                    </div>
                  )}
                  {state?.failed &&
                    (retry ? (
                      <button type="button" className="btn" onClick={() => request(task, retry)}>
                        Retry move
                      </button>
                    ) : (
                      <span role="alert">Destination changed. Choose a new position.</span>
                    ))}
                </article>
              );
            })}
            {!phone && (
              <button className="btn ghost sm" type="button" onClick={() => edit(column.id)}>
                <Icon name="plus" size="s" />
                Add task
              </button>
            )}
          </section>
        );
      })}
      {confirmation && (
        <ConfirmModal
          title={confirmation.task.completed ? 'Reopen task?' : 'Finish task?'}
          body={`Move “${confirmation.task.title}” to ${confirmation.name}? Evidence stays with the card.`}
          confirmLabel={confirmation.task.completed ? 'Reopen task' : 'Finish task'}
          onCancel={() => confirm(undefined)}
          onConfirm={() => {
            void commit(confirmation.task, { ...confirmation.move, confirm: true });
            confirm(undefined);
          }}
        />
      )}
    </>
  );
}
