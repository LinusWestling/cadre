import {
  type BoardTask,
  type RepoInfo,
  type SessionSummary,
  TASK_LIMITS,
  type TaskBoard,
} from '@aieditor/shared';
import { useState } from 'react';
import { useAction } from '../../api/action.ts';
import { IconButton } from '../../design/controls.tsx';
import { ConfirmModal, Modal } from '../../design/Modal.tsx';
import { StatusNote } from '../../design/StatusNote.tsx';
import { CopyButton } from '../../domains/CopyButton.tsx';
import { CriteriaEditor } from '../../domains/sessions/components/TaskEditor.tsx';
import { useTaskArchive } from '../../domains/sessions/data.ts';
import { taskStatus } from '../../domains/sessions/task.ts';
import { useApp } from '../../state/app.tsx';
import { BoardChat } from './BoardChat.tsx';
import { cardText } from './board.ts';

export function BoardEditor({
  board,
  initial,
  column,
  repo,
  sessions,
  close,
  saved,
}: {
  board: TaskBoard;
  initial?: BoardTask;
  column: string;
  repo: RepoInfo;
  sessions: SessionSummary[];
  close: () => void;
  saved: (id: string) => void;
}) {
  const { api } = useApp();
  const [operationId] = useState(() => crypto.randomUUID());
  const [title, name] = useState(initial?.title ?? '');
  const [description, describe] = useState(initial?.description ?? '');
  const [criteria, edit] = useState(initial?.criteria ?? []);
  const [dest, select] = useState(column);
  const [order] = useState(board.revision);
  const [confirm, ask] = useState(false);
  const [failed, fail] = useState(false);
  const { archive, busy: archiving } = useTaskArchive();
  const task = initial && board.tasks[initial.id];
  const target = board.columns.find((c) => c.id === dest);
  const completed = target?.role === 'done';
  const changed = completed !== !!initial?.completed;
  const dirty =
    !initial ||
    title !== initial.title ||
    description !== (initial.description ?? '') ||
    criteria !== initial.criteria ||
    dest !== column;
  const stale =
    (!!initial && task?.revision !== initial.revision) ||
    ((!initial || dest !== column) && order !== board.revision);
  const { open } = taskStatus({ criteria, completed });
  const blocked = completed && !!open.length;
  const [save, saving] = useAction(async () => {
    const common = { title, description, criteria };
    const move = { boardRevision: order, columnId: dest, confirm: changed };
    if (initial) {
      await api.call('session.changeBoard', {
        repoId: repo.id,
        change: {
          kind: 'edit',
          taskId: initial.id,
          revision: initial.revision,
          ...common,
          move: dest === column ? undefined : move,
        },
      });
      saved(initial.id);
    } else {
      const result = await api.call('session.createBoardTask', {
        repoId: repo.id,
        operationId,
        ...common,
        ...move,
      });
      saved(result.taskId);
    }
    return true;
  });
  const busy = saving || archiving;
  const submit = async () => {
    ask(false);
    fail(!(await save()));
  };
  const action = changed
    ? completed
      ? 'Finish task'
      : 'Reopen task'
    : initial
      ? 'Save changes'
      : 'Create task';
  return (
    <Modal
      title={initial ? 'Task details' : 'New task'}
      size="l"
      onClose={() => {
        if (!busy) close();
      }}
      className="board-editor plan-head"
      actions={
        initial && (
          <>
            {/* Copy takes the draft in the editor, not the version the dialog opened with. */}
            <CopyButton
              label="Copy task"
              text={() => cardText({ ...initial, title, description, criteria })}
            />
            <IconButton
              icon="archive"
              ghost
              size="s"
              label={dirty ? 'Save changes before archiving' : 'Archive task'}
              disabled={busy || dirty || stale}
              onClick={async () => {
                if (await archive(board.repoId, initial.revision, initial.id)) close();
              }}
            />
          </>
        )
      }
      footer={
        <>
          <button type="button" className="btn ghost" disabled={busy} onClick={close}>
            Cancel
          </button>
          <button
            type="button"
            className="btn pri"
            disabled={
              busy ||
              !target ||
              !dirty ||
              stale ||
              !title.trim() ||
              blocked ||
              criteria.some((c) => !c.text.trim())
            }
            onClick={() => (changed ? ask(true) : submit())}
          >
            {saving ? 'Saving…' : failed ? 'Retry' : action}
          </button>
        </>
      }
    >
      <div className="plan-stack">
        <label className="plan-label">
          Title
          <input
            className="plan-input"
            data-autofocus
            value={title}
            maxLength={TASK_LIMITS.title}
            disabled={busy}
            placeholder="What needs doing?"
            onChange={(e) => name(e.target.value)}
          />
        </label>
        <label className="plan-label">
          Column
          <select
            className="plan-input"
            disabled={busy}
            value={dest}
            onChange={(e) => select(e.target.value)}
          >
            {board.columns.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label className="plan-label">
          Description
          <textarea
            className="plan-input"
            rows={3}
            maxLength={20000}
            value={description}
            disabled={busy}
            onChange={(e) => describe(e.target.value)}
          />
        </label>
        {initial?.sourceTodoId && <div className="sm t2">From To-do</div>}
        {initial?.sourceUrl && (
          <a href={initial.sourceUrl} target="_blank" rel="noreferrer">
            {initial.sourceUrl}
          </a>
        )}
        {initial?.mergedTitles?.length && (
          <div className="sm t2">Includes {initial.mergedTitles.join(' · ')}</div>
        )}
        <CriteriaEditor
          checkable
          locked={busy}
          criteria={criteria}
          onChange={edit}
          minimum={initial?.sessionIds.length ? 1 : 0}
        />
        {blocked && <StatusNote title="Resolve open criteria before finishing." />}
        {stale && !saving && (
          <StatusNote
            tone="warn"
            title={
              dirty
                ? 'This task or board changed. Copy your edits before reopening it.'
                : 'Reopen this task to edit the latest version.'
            }
          />
        )}
        {task && (
          <BoardChat
            board={board}
            repo={repo}
            sessions={sessions}
            task={task}
            locked={dirty || busy}
            close={close}
          />
        )}
        {dirty && !!task && <div className="sm t2">Save changes before linking a chat or archiving.</div>}
      </div>
      {confirm && (
        <ConfirmModal
          title={completed ? 'Finish task?' : 'Reopen task?'}
          body={`Move “${title}” to ${target?.name}? Evidence stays with the card.`}
          confirmLabel={action}
          onCancel={() => ask(false)}
          onConfirm={submit}
        />
      )}
    </Modal>
  );
}
