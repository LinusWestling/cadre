import {
  type BoardTask,
  PERSONAL_BOARD,
  type RecentRepo,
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
import { useBoard, useTaskArchive } from '../../domains/sessions/data.ts';
import { taskStatus } from '../../domains/sessions/task.ts';
import { useApp } from '../../state/app.tsx';
import { TextArea } from '../TextArea.tsx';
import { BoardChat } from './BoardChat.tsx';
import { cardText } from './board.ts';
import { RepoPicker } from './RepoPicker.tsx';

export function BoardEditor({
  board,
  phone,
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
  phone: boolean;
  repo?: RepoInfo | RecentRepo;
  sessions: SessionSummary[];
  close: () => void;
  saved: (id: string, destination: string) => void;
}) {
  const { api } = useApp();
  const [operationId] = useState(() => crypto.randomUUID());
  const [title, name] = useState(initial?.title ?? '');
  const [description, describe] = useState(initial?.description ?? '');
  const [criteria, edit] = useState(initial?.criteria ?? []);
  const sourceId = repo?.id ?? board.repoId;
  const [link, setLink] = useState(initial ? sourceId : PERSONAL_BOARD);
  const destination = useBoard(link);
  const targetBoard = link === sourceId ? board : destination.data;
  const transferring = !!initial && !!targetBoard && targetBoard.repoId !== board.repoId;
  const [choice, select] = useState(column);
  const dest = targetBoard?.columns.some((c) => c.id === choice)
    ? choice
    : initial?.completed
      ? 'done'
      : 'backlog';
  const [order] = useState(board.revision);
  const [confirm, ask] = useState(false);
  const [failed, fail] = useState(false);
  const { archive, busy: archiving } = useTaskArchive();
  const task = initial && board.tasks[initial.id];
  const target = targetBoard?.columns.find((c) => c.id === dest);
  const completed = target?.role === 'done';
  const changed = completed !== !!initial?.completed;
  const dirty =
    !initial ||
    title !== initial.title ||
    description !== (initial.description ?? '') ||
    criteria !== initial.criteria ||
    transferring ||
    dest !== column;
  const stale =
    (!!initial && task?.revision !== initial.revision) ||
    ((transferring || dest !== column || (!initial && targetBoard === board)) && order !== board.revision);
  const { open } = taskStatus({ criteria, completed });
  const blocked = completed && !!open.length;
  const [save, saving] = useAction(async () => {
    if (!targetBoard || !target) return false;
    const common = { title, description, criteria };
    const move = {
      boardRevision: targetBoard === board ? order : targetBoard.revision,
      columnId: dest,
      confirm: changed,
    };
    if (initial) {
      await api.call('session.changeBoard', {
        repoId: sourceId,
        change: {
          kind: 'edit',
          taskId: initial.id,
          revision: initial.revision,
          ...common,
          transfer: transferring ? { repoId: link, sourceRevision: order } : undefined,
          move: !transferring && dest === column ? undefined : move,
        },
      });
      saved(initial.id, targetBoard.repoId);
    } else {
      const result = await api.call('session.createBoardTask', {
        repoId: link,
        operationId,
        ...common,
        ...move,
      });
      saved(result.taskId, targetBoard.repoId);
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
            {!phone && (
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
            )}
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
        <div className="plan-stack">
          Repository
          <RepoPicker
            value={link === PERSONAL_BOARD ? '' : link}
            disabled={busy || !!initial?.sessionIds.length}
            onChange={(v) => setLink(v || PERSONAL_BOARD)}
          />
          {initial?.sessionIds.length ? (
            <span className="t2 sm">Linked chats keep this task in its repository.</span>
          ) : null}
          {link !== sourceId && destination.error && (
            <button type="button" className="btn" onClick={() => destination.reload().catch(() => {})}>
              Retry loading columns
            </button>
          )}
        </div>
        <label className="plan-label">
          Column
          <select
            className="plan-input"
            disabled={busy}
            value={dest}
            onChange={(e) => select(e.target.value)}
          >
            {targetBoard?.columns.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label className="plan-label">
          Description
          <TextArea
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
        {task && repo && !phone && (
          <BoardChat
            board={board}
            repo={repo}
            sessions={sessions}
            task={task}
            locked={dirty || busy}
            close={close}
          />
        )}
        {dirty && !!task && !phone && (
          <div className="sm t2">Save changes before linking a chat or archiving.</div>
        )}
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
