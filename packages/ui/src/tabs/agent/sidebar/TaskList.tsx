import { type SessionTask, TASK_LIMITS } from '@aieditor/shared';
import { type Ref, useState } from 'react';
import { Dot } from '../../../design/Dot.tsx';
import { Icon } from '../../../design/Icon.tsx';
import { TaskRing } from '../../../domains/sessions/components/TaskPin.tsx';
import type { useTasks } from '../../../domains/sessions/data.ts';
import { taskStatus } from '../../../domains/sessions/task.ts';
import { AddRow } from './TaskParts.tsx';

type Tasks = ReturnType<typeof useTasks>;

export function TaskBack({
  label,
  needs,
  onClick,
  ref,
}: {
  label: string;
  /** Chats that wait for the user, which this list covers. */
  needs: number;
  onClick: () => void;
  ref?: Ref<HTMLButtonElement>;
}) {
  const waiting = `${needs} ${needs === 1 ? 'needs' : 'need'} you`;
  return (
    <button type="button" className="bare tl-back" ref={ref} onClick={onClick} data-testid="task-back">
      <Icon name="cl" size="s" />
      <span className="grow">{label}</span>
      {needs > 0 && (
        <span className="tl-needs row sm" title={waiting}>
          <Dot tone="wait" />
          {waiting}
        </span>
      )}
    </button>
  );
}

export function TaskList({
  name,
  tasks,
  needs,
  onOpen,
  onClose,
  rowRef,
  backRef,
  addRef,
}: {
  name: string;
  tasks: Pick<Tasks, 'open' | 'finished' | 'add'>;
  needs: number;
  onOpen: (task: SessionTask) => void;
  onClose: () => void;
  rowRef: (id: string, el: HTMLButtonElement | null) => void;
  backRef: Ref<HTMLButtonElement>;
  addRef: Ref<HTMLInputElement>;
}) {
  const [showFinished, setShowFinished] = useState(false);
  const row = (task: SessionTask) => {
    const { count, total, next, ready } = taskStatus(task);
    return (
      <button
        type="button"
        key={task.id}
        className={`bare tl-row${task.completed ? ' t2' : ''}`}
        ref={(el) => rowRef(task.id ?? '', el)}
        onClick={() => onOpen(task)}
        data-testid="task-row"
      >
        <TaskRing task={task} />
        <span className="grow">
          <span className={`ell${task.completed ? '' : ' b'}`}>{task.title}</span>
          {!task.completed && (ready || next) && (
            <span className="ell sm t2">{ready ? 'All done' : next?.text}</span>
          )}
        </span>
        {!task.completed && total > 0 && (
          <span className="sm t2">
            {count}/{total}
          </span>
        )}
      </button>
    );
  };
  return (
    <>
      <TaskBack label="Chats" needs={needs} onClick={onClose} ref={backRef} />
      <div className="tl-head">
        <span className="tl-title">Tasks</span>
        <span className="sm t2 ell" title={name}>
          {name}
        </span>
      </div>
      <div className="tl-scroll">
        {tasks.open.map(row)}
        <AddRow
          label="Add a task"
          max={TASK_LIMITS.title}
          inputRef={addRef}
          add={(title) => tasks.add(title).then(...settled)}
        />
        {tasks.finished.length > 0 && (
          <>
            <button
              type="button"
              className="bare tl-fold sm t2"
              aria-expanded={showFinished}
              onClick={() => setShowFinished(!showFinished)}
              data-testid="task-finished"
            >
              <Icon name={showFinished ? 'cd' : 'cr'} size="s" />
              Finished {tasks.finished.length}
            </button>
            {showFinished && tasks.finished.map(row)}
          </>
        )}
      </div>
    </>
  );
}

const settled = [() => true, () => false] as const;
