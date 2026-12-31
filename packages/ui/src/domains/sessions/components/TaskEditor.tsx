import { type SessionSummary, type SessionTask, TASK_LIMITS } from '@aieditor/shared';
import { useState } from 'react';
import { useAction } from '../../../api/action.ts';
import { Checkbox, IconButton } from '../../../design/controls.tsx';
import { Icon } from '../../../design/Icon.tsx';
import { Modal } from '../../../design/Modal.tsx';
import { Sheet } from '../../../design/Sheet.tsx';
import { useApp } from '../../../state/app.tsx';
import { TextArea } from '../../TextArea.tsx';
import { type TaskEdit, useDismissTaskOffer, useRepoTasks, useSaveTask } from '../data.ts';
import {
  type Criterion,
  currentDraft,
  type Offer,
  type OfferDraft,
  offerDrafts,
  proposedTask,
  taskEditorState,
  taskRepo,
  taskRevision,
} from '../task.ts';

const blank = (): Criterion => ({ text: '', evidence: '', met: false });

function Compare({ value }: { value: TaskEdit }) {
  return (
    <div className="stack gap-1 sm task-compare">
      <strong>
        {value.title} {value.completed && '· Completed'}
      </strong>
      {value.criteria.map((c, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: ordered, read-only snapshot
        <div key={index} className="pre-wrap">
          {c.met ? '✓' : '○'} {c.text}
          {c.evidence && <div className="t2">{c.evidence}</div>}
        </div>
      ))}
    </div>
  );
}

interface EditorProps {
  session: SessionSummary;
  task?: SessionTask;
  checks?: string;
  evidenceOnly?: boolean;
  onClose: (saved: boolean) => void;
}

export function TaskEditor({ phone, ...props }: EditorProps & { phone?: boolean }) {
  const [initial] = useState(() => props.task);
  const title = props.evidenceOnly ? 'Attach evidence' : initial ? 'Edit task' : 'Create repository task';
  const [save, busy] = useSaveTask(props.session.id);
  const cancel = () => {
    if (!busy) props.onClose(false);
  };
  const form = (
    <>
      {!initial && !props.task && <LinkTask session={props.session} onLinked={() => props.onClose(true)} />}
      <TaskForm {...props} initial={initial} save={save} busy={busy} />
    </>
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

export function SuggestedTask({
  offer,
  session,
  task,
  onClose,
  edited,
}: EditorProps & { offer: Offer; edited?: OfferDraft }) {
  const [save, saving] = useSaveTask(session.id);
  const [dismiss, dismissing] = useDismissTaskOffer(session.id);
  return (
    <TaskForm
      session={session}
      task={task}
      initial={undefined}
      offer={offer}
      save={save}
      busy={saving || dismissing}
      edited={edited}
      onClose={async (saved) => {
        if (saved || session.taskOffer?.id !== offer.id || (await dismiss(offer.id)) === null) onClose(saved);
      }}
    />
  );
}

function TaskForm({
  session,
  task,
  initial,
  checks,
  evidenceOnly,
  offer,
  save,
  busy,
  edited,
  onClose,
}: EditorProps & {
  initial: SessionTask | undefined;
  offer?: Offer;
  save: ReturnType<typeof useSaveTask>[0];
  busy: boolean;
  edited?: OfferDraft;
}) {
  const [local, setLocal] = useState<TaskEdit>(() =>
    offer
      ? proposedTask(offer)
      : (initial ?? {
          revision: taskRevision(session),
          title: session.title.slice(0, TASK_LIMITS.title),
          criteria: [blank()],
          completed: false,
        }),
  );
  const [localHistory, setLocalHistory] = useState<TaskEdit[]>([]);
  const history = edited?.history ?? localHistory;
  const draft = currentDraft(
    edited?.draft ?? local,
    taskRevision(session, task),
    !offer && !initial && !task && !history.length,
  );
  const setDraft = (next: TaskEdit, previous = history) => {
    if (offer) offerDrafts.save(session.id, { offer, draft: next, history: previous });
    else {
      setLocal(next);
      setLocalHistory(previous);
    }
  };
  const { criteria } = draft;
  const { locked, canSave, showStale } = taskEditorState(draft, taskRevision(session, task), busy);
  const suggestion = history.length ? undefined : offer;
  const expired = suggestion && session.taskOffer?.id !== suggestion.id;
  const editing = !!initial || history.length > 0;
  return (
    <form
      className="stack gap-3 task-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (canSave && !expired && (await save({ ...draft, offerId: suggestion?.id }))) onClose(true);
      }}
    >
      {!editing && <div className="t2 sm">This chat and its child agents will track the task.</div>}
      {showStale && (
        <div className="stack gap-2">
          <div role="alert">
            {task
              ? 'The task changed. Compare the latest version below with your draft before saving.'
              : 'Tracking was removed. Your draft is still here for reference.'}
          </div>
          {task && <Compare value={task} />}
          {task && (
            <button className="btn sm" type="button" onClick={() => setDraft(task, [...history, draft])}>
              Edit latest and keep my draft for reference
            </button>
          )}
        </div>
      )}
      {!showStale && expired && !busy && (
        <div role="alert">This suggestion was dismissed. Your draft is still here for reference.</div>
      )}
      {history.map((previous) => (
        <details open key={previous.revision}>
          <summary>Your draft from revision {previous.revision}</summary>
          <Compare value={previous} />
        </details>
      ))}
      {evidenceOnly ? (
        <strong>{draft.title}</strong>
      ) : (
        <label className="stack gap-1">
          Task name
          <input
            className="in"
            data-autofocus={offer ? undefined : true}
            disabled={locked}
            value={draft.title}
            maxLength={TASK_LIMITS.title}
            required
            onChange={(e) => setDraft({ ...draft, title: e.target.value })}
          />
        </label>
      )}
      <CriteriaEditor
        criteria={criteria}
        evidenceOnly={evidenceOnly}
        checks={checks}
        showEvidence={editing || !offer}
        locked={locked}
        onChange={(criteria) => setDraft({ ...draft, criteria })}
      />
      <div className="row wrap">
        <span className="sp" />
        <button type="button" className="btn sm ghost" disabled={locked} onClick={() => onClose(false)}>
          {suggestion && !expired ? 'Skip' : 'Cancel'}
        </button>
        <button type="submit" className="btn sm pri" disabled={!canSave || expired}>
          {editing ? 'Save changes' : 'Track task'}
        </button>
      </div>
    </form>
  );
}

function LinkTask({ session, onLinked }: { session: SessionSummary; onLinked: () => void }) {
  const { api } = useApp();
  const { active } = useRepoTasks();
  const repoId = taskRepo(session);
  const tasks = active.filter((e) => e.repoId === repoId && e.task.id);
  const [link, busy] = useAction(async (task: SessionTask) => {
    if (!task.id) return;
    await api.call('session.bindTask', {
      sessionId: session.id,
      repoId,
      taskId: task.id,
      revision: task.revision,
      previousId: null,
    });
    onLinked();
  });
  if (!tasks.length) return null;
  return (
    <div className="stack gap-2">
      <strong>Link an existing task</strong>
      {tasks.map(({ task }) => (
        <button
          type="button"
          className="btn"
          key={task.id}
          disabled={busy || !task.criteria.length}
          onClick={() => void link(task)}
        >
          {task.title}
          {!task.criteria.length && ' · Add criteria on Board first'}
        </button>
      ))}
      <strong>Or create a task</strong>
    </div>
  );
}

export function CriteriaEditor({
  criteria,
  evidenceOnly,
  checks,
  checkable,
  minimum = 1,
  showEvidence = true,
  locked,
  onChange,
}: {
  criteria: Criterion[];
  evidenceOnly?: boolean;
  checks?: string;
  checkable?: boolean;
  minimum?: number;
  showEvidence?: boolean;
  locked: boolean;
  onChange: (next: Criterion[]) => void;
}) {
  const update = (index: number, patch: Partial<Criterion>) =>
    onChange(criteria.map((c, i) => (i === index ? { ...c, ...patch } : c)));
  return (
    <>
      <div className="stack gap-2">
        <div className="t2 sm">
          {evidenceOnly
            ? 'Attaching evidence leaves verification and completion unchanged.'
            : 'What counts as done?'}
        </div>
        {criteria.map((criterion, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: controlled fields in list order
          <div key={index} className="stack gap-1">
            <div className="row">
              {checkable ? (
                <Checkbox
                  label={`Verify criterion ${index + 1}`}
                  on={criterion.met}
                  disabled={locked}
                  onChange={(met) => update(index, { met })}
                />
              ) : (
                <span className="t3 mono sm">{String(index + 1).padStart(2, '0')}</span>
              )}
              {evidenceOnly ? (
                <span className="pre-wrap">{criterion.text}</span>
              ) : (
                <TextArea
                  className="in grow"
                  rows={1}
                  aria-label={`Criterion ${index + 1}`}
                  placeholder="Describe an outcome"
                  disabled={locked}
                  value={criterion.text}
                  maxLength={TASK_LIMITS.text}
                  required
                  onChange={(e) => update(index, { text: e.target.value })}
                />
              )}
              {!evidenceOnly && criteria.length > minimum && (
                <IconButton
                  icon="trash"
                  ghost
                  disabled={locked}
                  label={`Remove criterion ${index + 1}`}
                  onClick={() => onChange(criteria.filter((_, i) => i !== index))}
                />
              )}
            </div>
            {showEvidence && (
              <TextArea
                className="in"
                rows={1}
                aria-label={`Evidence for criterion ${index + 1}`}
                placeholder="Evidence or notes (optional)"
                disabled={locked}
                value={criterion.evidence}
                maxLength={TASK_LIMITS.evidence}
                onChange={(e) => update(index, { evidence: e.target.value })}
              />
            )}
            {showEvidence && checks && !criterion.evidence.includes(checks) && (
              <button
                type="button"
                className="btn sm ghost"
                disabled={
                  locked ||
                  criterion.evidence.length + checks.length + (criterion.evidence ? 1 : 0) >
                    TASK_LIMITS.evidence
                }
                title={checks}
                onClick={() =>
                  update(index, { evidence: [criterion.evidence, checks].filter(Boolean).join('\n') })
                }
              >
                <Icon name="clip" size="s" /> Attach passed checks
              </button>
            )}
          </div>
        ))}
      </div>
      <div className="row wrap">
        {!evidenceOnly && criteria.length < TASK_LIMITS.criteria && (
          <button
            type="button"
            className="btn sm ghost"
            disabled={locked}
            onClick={() => onChange([...criteria, blank()])}
          >
            <Icon name="plus" size="s" /> Add criterion
          </button>
        )}
      </div>
    </>
  );
}
