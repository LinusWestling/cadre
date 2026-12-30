import type { SessionTask } from '@aieditor/shared';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useEscape } from '../../../design/hooks/useEscape.ts';
import { Icon } from '../../../design/Icon.tsx';
import { TaskCriterion } from '../../../domains/sessions/components/TaskCriterion.tsx';
import { TaskRing } from '../../../domains/sessions/components/TaskPin.tsx';
import { useTaskArchive } from '../../../domains/sessions/data.ts';
import { taskPinKey, taskStatus } from '../../../domains/sessions/task.ts';
import './taskInspector.css';

export type InspectorPin = { repoId: string; task: SessionTask; chatId?: string };
export type InspectorLevel = 'list' | 'task';
export type InspectorView = { level: InspectorLevel; key?: string; query: string };
export type InspectorAction =
  | { type: 'open'; key: string }
  | { type: 'list' }
  | { type: 'query'; value: string };

/** A pin's identity: repository and task, never its revision (an edit must not redraw the row). */
export const pinKey = (pin: InspectorPin) => taskPinKey(pin.repoId, pin.task);

/** The three moves the inspector makes. A search survives both ways between the list and a task. */
export function inspectorView(state: InspectorView, action: InspectorAction): InspectorView {
  if (action.type === 'open') return { ...state, level: 'task', key: action.key };
  if (action.type === 'query') return { ...state, query: action.value };
  return { ...state, level: 'list' };
}

/** Escape leaves an open task for the list, and the list for the chats. */
export const escapeTarget = (view: InspectorView): 'list' | 'chats' =>
  view.level === 'task' ? 'list' : 'chats';

/** The live pin behind an open task; a newer revision of the same task replaces the one that was opened. */
export function pinAt(pins: readonly InspectorPin[], key: string | undefined) {
  return key === undefined ? undefined : pins.find((pin) => pinKey(pin) === key);
}

export function matchingPins(pins: readonly InspectorPin[], query: string): InspectorPin[] {
  const q = query.trim().toLowerCase();
  return q ? pins.filter((pin) => pin.task.title.toLowerCase().includes(q)) : [...pins];
}

/**
 * Where the inspector goes when the pins change under it: back to the list when the open task is gone,
 * back to the chats when nothing is left. `seen` is false while a snapshot that has not loaded is empty.
 */
export function settleView(
  view: InspectorView,
  pins: readonly InspectorPin[],
  seen: boolean,
): InspectorView | 'close' | undefined {
  if (pins.length === 0) return seen ? 'close' : undefined;
  if (view.level === 'task' && !pinAt(pins, view.key)) return { ...view, level: 'list' };
  return undefined;
}

export function InspectorList({
  repoName,
  pins,
  query,
  onQuery,
  onOpen,
  onClose,
  onBoard,
  backRef,
  rowRef,
}: {
  repoName: string;
  pins: readonly InspectorPin[];
  query: string;
  onQuery: (value: string) => void;
  onOpen: (key: string) => void;
  onClose: () => void;
  onBoard: (repoId: string, taskId?: string) => void;
  backRef?: (el: HTMLButtonElement | null) => void;
  rowRef?: (key: string, el: HTMLButtonElement | null) => void;
}) {
  const rows = matchingPins(pins, query);
  const project = pins[0]?.repoId;
  return (
    <>
      <button
        type="button"
        className="bare ti-back"
        ref={backRef}
        data-testid="inspector-chats"
        onClick={onClose}
      >
        <Icon name="cl" size="s" />
        <span className="grow">Chats</span>
      </button>
      <div className="ti-head">
        <span className="ti-title">Tasks</span>
        <span className="ti-count">{pins.length} open</span>
      </div>
      <div className="ti-repo sm t2 ell" title={repoName}>
        {repoName}
      </div>
      <label className="ti-q">
        <Icon name="search" size="s" />
        <input
          type="search"
          value={query}
          placeholder="Find a task"
          aria-label="Find a task"
          data-testid="inspector-search"
          onChange={(event) => onQuery(event.target.value)}
        />
      </label>
      <div className="ti-rows">
        {rows.length ? (
          rows.map((pin) => {
            const key = pinKey(pin);
            const { count, total } = taskStatus(pin.task);
            return (
              <button
                key={key}
                type="button"
                className="bare ti-row"
                data-testid="inspector-row"
                ref={(el) => {
                  rowRef?.(key, el);
                }}
                onClick={() => onOpen(key)}
              >
                <TaskRing task={pin.task} />
                <span className="grow ell b">{pin.task.title}</span>
                <span className="sm t2">{total ? `${count}/${total}` : <Icon name="cr" size="s" />}</span>
              </button>
            );
          })
        ) : (
          <p className="ti-none sm t2">{pins.length ? 'No matching tasks' : 'No open tasks'}</p>
        )}
      </div>
      <div className="ti-rule" />
      {project && (
        <button
          type="button"
          className="bare ti-back"
          data-testid="inspector-board"
          onClick={() => onBoard(project)}
        >
          <Icon name="board" size="s" />
          <span className="grow">Open Board</span>
          <Icon name="cr" size="s" />
        </button>
      )}
    </>
  );
}

export function InspectorDetail({
  pin,
  repoName,
  total,
  pending,
  failed,
  onBack,
  onClose,
  onChat,
  onBoard,
  onArchive,
  backRef,
}: {
  pin: InspectorPin;
  repoName: string;
  /** Open tasks in the list behind this one. */
  total: number;
  pending: boolean;
  failed: boolean;
  onBack: () => void;
  onClose: () => void;
  onChat: (chatId: string) => void;
  onBoard: (repoId: string, taskId?: string) => void;
  onArchive: () => void;
  backRef?: (el: HTMLButtonElement | null) => void;
}) {
  const { task } = pin;
  const { label, count, total: criteria, progress } = taskStatus(task);
  const chatId = pin.chatId;
  return (
    <>
      <button
        type="button"
        className="bare ti-back"
        ref={backRef}
        data-testid="inspector-tasks"
        onClick={onBack}
      >
        <Icon name="cl" size="s" />
        <span className="grow">All tasks</span>
        <span className="ti-count">{total}</span>
      </button>
      <div className="ti-detail-body" data-testid="inspector-detail">
        <div className="ti-meta">
          <TaskRing task={task} />
          <span className="sm t2">
            {repoName} · {label} · {progress}
          </span>
        </div>
        <h2 className="ti-heading">{task.title}</h2>
        {task.description && <p className="pre-wrap">{task.description}</p>}
        {criteria > 0 ? (
          <>
            <div className="ti-criteria-head">
              <span className="b">Criteria</span>
              <span className="sm t2">
                {count} of {criteria}
              </span>
            </div>
            {task.criteria.map((criterion, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: stored criteria can share text, matched by index and text
              <TaskCriterion key={`${index}-${criterion.text}`} criterion={criterion} index={index} />
            ))}
          </>
        ) : (
          <p className="sm t2">No criteria added</p>
        )}
        <div className="ti-actions">
          <button
            type="button"
            className="btn"
            data-testid="inspector-show-board"
            onClick={() => onBoard(pin.repoId, task.id)}
          >
            Show on Board
          </button>
          {chatId && (
            <button
              type="button"
              className="btn"
              data-testid="inspector-open-chat"
              onClick={() => onChat(chatId)}
            >
              Open chat
            </button>
          )}
        </div>
        <div className="ti-rule" />
        {pending ? (
          <div className="sm t2" role="status" data-testid="inspector-archiving">
            Archiving…
          </div>
        ) : failed ? (
          <div className="ti-fail">
            <div className="sm bad-t" role="alert">
              Could not confirm the archive.
            </div>
            <button type="button" className="btn" data-testid="inspector-retry" onClick={onArchive}>
              Retry
            </button>
          </div>
        ) : (
          <button type="button" className="btn ghost" data-testid="inspector-archive" onClick={onArchive}>
            Archive task
          </button>
        )}
      </div>
      <button type="button" className="bare ti-back" data-testid="inspector-back-chats" onClick={onClose}>
        <span className="grow">Back to chats</span>
      </button>
    </>
  );
}

export interface TaskInspectorProps {
  cancelBoard?: () => void;
  repoName: string;
  pins: readonly InspectorPin[];
  onClose: () => void;
  onChat: (chatId: string) => void;
  onBoard: (repoId: string, taskId?: string) => void;
}

/**
 * The sidebar's task inspector: the repository's open tasks, and one task's progress, criteria and
 * evidence. It fills the sidebar column and hands every crossing (chat, Board, back to chats) to its host.
 */
export function TaskInspector({ repoName, pins, onClose, onChat, onBoard, cancelBoard }: TaskInspectorProps) {
  const [view, setView] = useState<InspectorView>({ level: 'list', query: '' });
  const [pending, setPending] = useState<string>();
  const [failed, setFailed] = useState<string>();
  const { archive } = useTaskArchive();
  const pin = view.level === 'task' ? pinAt(pins, view.key) : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a lookup belongs to one list or detail view.
  useLayoutEffect(() => cancelBoard, [cancelBoard, view.level, view.key]);
  const close = useRef(onClose);
  close.current = onClose;
  const seen = useRef(pins.length > 0);
  const listRef = useRef<HTMLDivElement>(null);
  const detailBack = useRef<HTMLButtonElement | null>(null);
  const listBack = useRef<HTMLButtonElement | null>(null);
  const rows = useRef(new Map<string, HTMLButtonElement>());
  const scrollTop = useRef(0);
  const wantFocus = useRef<'detail' | { row: string } | undefined>(undefined);

  useLayoutEffect(() => {
    (detailBack.current ?? listBack.current)?.focus({ preventScroll: true });
  }, []);

  // The pins are live: an archived or removed task cannot stay open, and an emptied repository closes.
  useEffect(() => {
    seen.current = seen.current || pins.length > 0;
    const next = settleView(view, pins, seen.current);
    if (next === 'close') close.current();
    else if (next) {
      wantFocus.current = { row: view.key ?? '' };
      setView(next);
    }
  }, [pins, view]);

  const leave = () => {
    wantFocus.current = { row: view.key ?? '' };
    setFailed(undefined);
    setView((state) => inspectorView(state, { type: 'list' }));
  };

  useEscape(() => {
    if (escapeTarget(view) === 'list') leave();
    else close.current();
  });

  // A criterion menu opened inside the inspector closes first: its layer is newer than this one.
  useLayoutEffect(() => {
    const want = wantFocus.current;
    wantFocus.current = undefined;
    if (want === 'detail') detailBack.current?.focus({ preventScroll: true });
    else if (want) (rows.current.get(want.row) ?? listBack.current)?.focus({ preventScroll: true });
  });

  // The list stays mounted behind a task; give it back the place it was left at.
  useLayoutEffect(() => {
    if (view.level === 'list' && listRef.current) listRef.current.scrollTop = scrollTop.current;
  }, [view.level]);

  const open = (key: string) => {
    wantFocus.current = 'detail';
    setFailed(undefined);
    setView((state) => inspectorView(state, { type: 'open', key }));
  };

  const run = async (target: InspectorPin) => {
    if (pending) return;
    const key = pinKey(target);
    setPending(key);
    setFailed(undefined);
    const ok = await archive(target.repoId, target.task.revision, target.task.id);
    setPending(undefined);
    if (!ok) setFailed(key);
  };

  return (
    <section className="ti" aria-label="Tasks" data-testid="sidebar-task-inspector">
      <div
        className="ti-pane ti-list"
        hidden={view.level !== 'list'}
        ref={listRef}
        onScroll={(event) => {
          scrollTop.current = event.currentTarget.scrollTop;
        }}
      >
        <InspectorList
          repoName={repoName}
          pins={pins}
          query={view.query}
          onQuery={(value) => setView((state) => inspectorView(state, { type: 'query', value }))}
          onOpen={open}
          onClose={onClose}
          onBoard={onBoard}
          backRef={(el) => {
            listBack.current = el;
          }}
          rowRef={(key, el) => {
            if (el) rows.current.set(key, el);
            else rows.current.delete(key);
          }}
        />
      </div>
      {pin && (
        <div className="ti-pane ti-detail">
          <InspectorDetail
            pin={pin}
            repoName={repoName}
            total={pins.length}
            pending={pending === pinKey(pin)}
            failed={failed === pinKey(pin)}
            onBack={leave}
            onClose={onClose}
            onChat={onChat}
            onBoard={onBoard}
            onArchive={() => void run(pin)}
            backRef={(el) => {
              detailBack.current = el;
            }}
          />
        </div>
      )}
    </section>
  );
}
