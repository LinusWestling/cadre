import { PROVIDERS, type SessionSummary, type SessionTask, TASK_LIMITS } from '@aieditor/shared';
import { useState } from 'react';
import { useAction } from '../../../api/action.ts';
import { ChoiceRow, IconButton } from '../../../design/controls.tsx';
import { Icon } from '../../../design/Icon.tsx';
import { ConfirmModal, Modal } from '../../../design/Modal.tsx';
import { RollingNumber } from '../../../design/RollingNumber.tsx';
import { Sheet } from '../../../design/Sheet.tsx';
import { useApp } from '../../../state/app.tsx';
import { type TaskEdit, useSaveTask } from '../data.ts';
import { laneSessions } from '../lanes.ts';
import { lastHandoff, taskEditorState, taskParents, taskProgress, taskRevision } from '../task.ts';
import './task.css';

interface TaskProps {
  session: SessionSummary;
  task?: SessionTask;
  phone?: boolean;
  checks?: string;
}

export function TaskHeader({
  session,
  sessions,
  task,
  phone,
  checks,
  checkout,
  creating,
  onCancel,
  onOpen,
  onContinue,
  onReview,
}: TaskProps & {
  sessions: SessionSummary[];
  checkout?: string;
  creating: boolean;
  onCancel: () => void;
  onOpen: (id: string) => void;
  onContinue?: () => void;
  onReview?: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState<SessionTask>();
  const { api } = useApp();
  const [remove, removing] = useAction(async (revision: number) => {
    await api.call('session.deleteTask', { sessionId: session.id, revision, confirm: true });
    setDeleting(undefined);
  });
  const [save, busy] = useSaveTask(session.id);
  const close = () => setExpanded(false);
  const editor = (creating || editing) && (
    <TaskEditor
      session={session}
      task={task}
      phone={phone}
      checks={checks}
      onClose={(saved) => {
        onCancel();
        setEditing(false);
        if (saved) setExpanded(true);
      }}
    />
  );
  if (!task) return editor;
  const details = () => {
    const { parents, current } = taskParents(task, new Map(sessions.map((s) => [s.id, s])));
    const resume = current && !current.archived ? current : session;
    const handoff = lastHandoff(parents);
    const chats = parents.flatMap((p) => [p, ...laneSessions(sessions, p.id).map((lane) => lane.s)]);
    const showLinks = chats.some((s) => s.id !== session.id);
    const open = (id: string) => {
      close();
      if (id !== session.id) onOpen(id);
      else onContinue?.();
    };
    return (
      <div className="stack task-content">
        <div className="stack gap-2 task-body">
          {phone && (
            <div>
              <div className="t2 sm">
                {task.completed ? 'Completed' : 'Task'} · {taskProgress(task)}
              </div>
              <strong className="lg">{task.title}</strong>
            </div>
          )}
          <div className="t2 sm">
            Shared across this repository and its worktrees. Send <code>/task</code> in chat to update it.
          </div>
          {task.mergedTitles?.length ? (
            <div className="t2 sm">Includes earlier tasks · {task.mergedTitles.join(' · ')}</div>
          ) : null}
          <div className="stack gap-1">
            {task.criteria.map((criterion, index) => (
              <ChoiceRow
                // biome-ignore lint/suspicious/noArrayIndexKey: duplicate names are allowed and the order is fixed while viewing
                key={index}
                multi
                on={criterion.met}
                label={criterion.text}
                description={criterion.evidence || (!criterion.met && 'Awaiting verification')}
                disabled={busy}
                onClick={() =>
                  void save({
                    ...task,
                    criteria: task.criteria.map((c, i) => (i === index ? { ...c, met: !c.met } : c)),
                  })
                }
              />
            ))}
          </div>
          {(handoff || showLinks || checkout) && (
            <div className="stack gap-1 sm">
              {handoff && <div>Last handoff · {handoff}</div>}
              {checkout && <div className="t2">{checkout}</div>}
              {showLinks && <div className="t2">Linked sessions</div>}
              {showLinks &&
                chats.map((s) => (
                  <button
                    type="button"
                    className="bare task-chat"
                    key={s.id}
                    onClick={() => open(s.id)}
                    title={s.title}
                    aria-current={s.id === session.id}
                  >
                    <span className="ell">
                      {PROVIDERS[s.provider].label} · {s.title}
                    </span>
                    {s.archived ? <span>Archived</span> : current?.id === s.id ? <span>Current</span> : null}
                    <Icon name="cr" size="s" />
                  </button>
                ))}
            </div>
          )}
        </div>
        <div className="row wrap task-actions">
          {!resume.archived && !task.completed && (
            <button type="button" className="btn sm pri" onClick={() => open(resume.id)}>
              Continue task
            </button>
          )}
          {onReview && (
            <button type="button" className="btn sm" onClick={onReview}>
              Review changes
            </button>
          )}
          <button type="button" className="btn sm ghost" disabled={busy} onClick={() => setEditing(true)}>
            Edit criteria
          </button>
          <button
            type="button"
            className="btn sm ghost"
            disabled={busy}
            onClick={() => void save({ ...task, completed: !task.completed })}
          >
            {task.completed ? 'Reopen task' : 'Mark complete'}
          </button>
          <IconButton
            icon="trash"
            ghost
            label="Delete task"
            disabled={busy}
            onClick={() => setDeleting(task)}
          />
        </div>
      </div>
    );
  };

  return (
    <>
      <button
        type="button"
        className="bare task-line"
        data-testid="task-header"
        aria-expanded={expanded}
        aria-haspopup={phone ? 'dialog' : undefined}
        onClick={() => setExpanded(!expanded)}
        title={task.title}
      >
        <Icon name={expanded ? 'cu' : 'cd'} size="s" />
        <span className="t2">{task.completed ? 'Completed' : 'Task'}</span>
        <span className="ell b">{task.title}</span>
        <RollingNumber className="t2 sm" value={taskProgress(task, phone)} />
      </button>
      {expanded &&
        !editing &&
        !deleting &&
        (phone ? (
          <Sheet title="Task details" onClose={close} testId="ph-task">
            {details()}
          </Sheet>
        ) : (
          <div className="task-details">{details()}</div>
        ))}
      {editor}
      {deleting && (
        <ConfirmModal
          title="Delete task?"
          body={
            <>
              This removes “{deleting.title}” and its criteria and evidence from every chat and worktree in
              this repository. Chats and files stay.
            </>
          }
          glyph="trash"
          glyphTone="bad"
          confirmLabel="Delete task"
          danger
          busy={removing}
          onCancel={() => setDeleting(undefined)}
          onConfirm={() => void remove(deleting.revision)}
          testId="task-delete"
          confirmTestId="confirm-task-delete"
        />
      )}
    </>
  );
}

const blank = () => ({ text: '', evidence: '', met: false });

function TaskEditor({
  session,
  task,
  phone,
  checks,
  onClose,
}: TaskProps & { onClose: (saved: boolean) => void }) {
  // The revision belongs to the draft, even if another device updates the live task mid-edit.
  const [draft, setDraft] = useState<TaskEdit>(
    () =>
      task ?? {
        revision: taskRevision(session),
        title: session.title.slice(0, TASK_LIMITS.title),
        criteria: [blank()],
        completed: false,
      },
  );
  const [save, busy] = useSaveTask(session.id);
  const { criteria } = draft;
  const update = (index: number, patch: Partial<(typeof criteria)[number]>) =>
    setDraft({ ...draft, criteria: criteria.map((c, i) => (i === index ? { ...c, ...patch } : c)) });
  const title = task ? 'Edit task' : 'Create repository task';
  const { locked, canSave, showStale } = taskEditorState(draft, taskRevision(session, task), busy);
  const cancel = () => {
    if (!locked) onClose(false);
  };
  const form = (
    <form
      className="stack gap-3 task-form"
      onSubmit={async (event) => {
        event.preventDefault();
        if (canSave && (await save(draft))) onClose(true);
      }}
    >
      {!task && (
        <div className="t2 sm">
          This task is shared across the repository and its worktrees. You can also send <code>/task</code> in
          chat to have your agent create it.
        </div>
      )}
      <label className="stack gap-1">
        Task name
        <input
          className="in"
          data-autofocus
          disabled={locked}
          value={draft.title}
          maxLength={TASK_LIMITS.title}
          required
          onChange={(e) => setDraft({ ...draft, title: e.target.value })}
        />
      </label>
      <div className="t2">What counts as done?</div>
      {criteria.map((criterion, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: controlled fields in a fixed order
        <div key={index} className="stack gap-1">
          <div className="row">
            <input
              className="in grow"
              aria-label={`Criterion ${index + 1}`}
              placeholder="Describe a criterion"
              disabled={locked}
              value={criterion.text}
              maxLength={TASK_LIMITS.text}
              required
              onChange={(e) => update(index, { text: e.target.value })}
            />
            {criteria.length > 1 && (
              <IconButton
                icon="trash"
                ghost
                disabled={locked}
                label={`Remove criterion ${index + 1}`}
                onClick={() => setDraft({ ...draft, criteria: criteria.filter((_, i) => i !== index) })}
              />
            )}
          </div>
          <input
            className="in"
            aria-label={`Evidence for criterion ${index + 1}`}
            placeholder="Evidence or notes (optional)"
            disabled={locked}
            value={criterion.evidence}
            maxLength={TASK_LIMITS.evidence}
            onChange={(e) => update(index, { evidence: e.target.value })}
          />
          {checks && !criterion.evidence && (
            <div className="row">
              <button
                type="button"
                className="btn sm ghost"
                disabled={locked}
                title={checks}
                onClick={() => update(index, { evidence: checks })}
              >
                <Icon name="check" size="s" /> Use passed checks
              </button>
            </div>
          )}
        </div>
      ))}
      <div className="row wrap">
        {criteria.length < TASK_LIMITS.criteria && (
          <button
            type="button"
            className="btn sm"
            disabled={locked}
            onClick={() => setDraft({ ...draft, criteria: [...criteria, blank()] })}
          >
            <Icon name="plus" size="s" /> Add criterion
          </button>
        )}
        <span className="sp" />
        <button type="button" className="btn sm ghost" disabled={locked} onClick={cancel}>
          Cancel
        </button>
        <button type="submit" className="btn sm pri" disabled={!canSave}>
          {task ? 'Save changes' : 'Create task'}
        </button>
      </div>
      {showStale && <div role="alert">This task changed. Reopen it to see the latest criteria.</div>}
    </form>
  );
  return phone ? (
    <Sheet title={title} onClose={cancel} testId="ph-task-edit">
      {form}
    </Sheet>
  ) : (
    <Modal title={title} onClose={cancel} testId="task-edit">
      {form}
    </Modal>
  );
}
