import { type SessionTask, TASK_LIMITS } from '@aieditor/shared';
import { type Ref, useCallback, useRef, useState } from 'react';
import { Checkbox, IconButton } from '../../../design/controls.tsx';
import { Menu, type MenuItem } from '../../../design/Popover.tsx';
import type { useTasks } from '../../../domains/sessions/data.ts';
import { change, type TaskChange, taskStatus } from '../../../domains/sessions/task.ts';
import { useApp } from '../../../state/app.tsx';
import { TaskBack } from './TaskList.tsx';
import { AddRow, EditText, SaveError } from './TaskParts.tsx';

type Tasks = ReturnType<typeof useTasks>;

export function TaskDetail({
  repoId,
  task,
  tasks,
  needs,
  onBack,
  backRef,
}: {
  repoId: string;
  task: SessionTask;
  tasks: Pick<Tasks, 'edits' | 'undo' | 'remove'>;
  needs: number;
  onBack: () => void;
  backRef: Ref<HTMLButtonElement>;
}) {
  const { toast } = useApp();
  const { edits, undo } = tasks;
  const id = task.id ?? '';
  const done = task.completed;
  const { ready } = taskStatus(task);
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const more = useRef<HTMLButtonElement>(null);
  const closeMenu = useCallback(() => {
    setMenu(null);
    more.current?.focus({ preventScroll: true });
  }, []);
  const list = useRef<HTMLDivElement>(null);

  const edit = (at: string, run: TaskChange, wait?: boolean) => edits.edit(repoId, task, at, run, wait);
  const failure = (at: string) =>
    edits.failed(id, at) && <SaveError onRetry={() => void edits.retry(repoId, task, at)} />;
  // An undo outlives this view, so it must not use the version of the task shown now.
  const undoing = (run: TaskChange) => () =>
    edits.edit(repoId, task, 'undo', run).then((saved) => {
      if (!saved) throw new Error('not saved');
    });

  const finishing = edits.waiting(id, 'finish');
  const unfinished = edits.failed(id, 'finish');
  const finish = async () => {
    if (await edit('finish', change.completed(true), true)) {
      onBack();
      undo('Finished', undoing(change.completed(false)));
    } else if (!ready) toast('Couldn’t save. Try again.', 'error');
  };
  const [removing, setRemoving] = useState(false);
  const remove = async () => {
    setRemoving(true);
    try {
      await tasks.remove(task);
      onBack();
    } catch {
      setRemoving(false);
      toast('Couldn’t save. Try again.', 'error');
    }
  };
  const removeItem = async (index: number) => {
    const item = task.criteria[index];
    if (!item) return;
    // The row takes the focus with it.
    list.current?.querySelector<HTMLElement>('input')?.focus({ preventScroll: true });
    if (await edit(`item:${item.text}`, change.remove(index, item.text)))
      undo('Removed', undoing(change.insert(index, item)));
  };
  const items: MenuItem[] = [
    ...(done || ready
      ? []
      : [{ label: 'Finish', icon: 'check', run: () => void finish(), testid: 'task-menu-finish' }]),
    { label: 'Remove', icon: 'trash', danger: true, run: () => void remove(), testid: 'task-remove' },
  ];

  return (
    <>
      <TaskBack label="Tasks" needs={needs} onClick={onBack} ref={backRef} />
      <div className="tl-head tl-name">
        <EditText
          className="tl-title grow"
          text={task.title}
          label="Task name"
          max={TASK_LIMITS.title}
          disabled={done || removing}
          onSave={(title) => void edit('title', change.title(title))}
        />
        <IconButton
          ghost
          size="s"
          icon="more"
          ref={more}
          label="More"
          aria-haspopup="menu"
          aria-expanded={!!menu}
          disabled={removing || finishing}
          onClick={(e) => setMenu(menu ? null : e.currentTarget)}
          data-testid="task-more"
        />
      </div>
      {failure('title')}
      {menu && (
        <Menu items={items} anchor={menu} align="right" width={160} label="Task" onClose={closeMenu} />
      )}
      <div className="tl-scroll" ref={list} data-testid="task-detail">
        {task.description && <p className="tl-note sm t2 pre-wrap">{task.description}</p>}
        {task.criteria.map(({ text, met }, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: items have no id and may share their text
          <div key={index}>
            <div className={`tl-item${met ? ' done' : ''}`}>
              <Checkbox
                on={met}
                label={text}
                disabled={done || removing}
                onChange={(on) => void edit(`item:${text}`, change.tick(index, text, on))}
                testId="task-tick"
              />
              <EditText
                key={text}
                className="grow"
                text={text}
                label="Edit item"
                disabled={done || removing}
                onSave={(next) => void edit(`item:${text}`, change.text(index, text, next))}
              />
              {!done && (
                <IconButton
                  ghost
                  size="s"
                  icon="x"
                  label={`Remove ${text}`}
                  title="Remove"
                  disabled={removing}
                  onClick={() => void removeItem(index)}
                />
              )}
            </div>
            {failure(`item:${text}`)}
          </div>
        ))}
        {!done && task.criteria.length < TASK_LIMITS.criteria && (
          <AddRow label="Add" max={TASK_LIMITS.text} add={(text) => edit('add', change.add(text))} />
        )}
      </div>
      {(done || ready) && (
        <div className="tl-foot">
          {done ? (
            <button
              type="button"
              className="btn block"
              onClick={() => void edit('reopen', change.completed(false))}
              data-testid="task-reopen"
            >
              Reopen
            </button>
          ) : (
            <button
              type="button"
              className="btn pri block"
              disabled={finishing || removing}
              onClick={() => void finish()}
              data-testid="task-finish"
            >
              {finishing ? 'Finishing…' : unfinished ? 'Retry finishing' : 'Finish'}
            </button>
          )}
        </div>
      )}
      {failure('reopen')}
    </>
  );
}
