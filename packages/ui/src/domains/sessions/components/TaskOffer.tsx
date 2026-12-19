import type { SessionSummary, SessionTask } from '@aieditor/shared';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Icon } from '../../../design/Icon.tsx';
import { RollingNumber } from '../../../design/RollingNumber.tsx';
import { useApp } from '../../../state/app.tsx';
import { useDismissTaskOffer, useSaveTask } from '../data.ts';
import { type Offer, offerDrafts, proposedTask, taskStatus, taskUpdate } from '../task.ts';
import { TaskCriterion } from './TaskCriterion.tsx';
import { SuggestedTask } from './TaskEditor.tsx';
import './task.css';

interface ChatTask {
  session: SessionSummary;
  task?: SessionTask;
  phone?: boolean;
}

export function TaskOffer({ session, task, phone }: ChatTask) {
  const { repos, labelOf } = useApp();
  // A concurrent save removes the server offer. Keep the form mounted while it contains user input.
  const edited = useSyncExternalStore(offerDrafts.subscribe, () => offerDrafts.get(session.id));
  const offer = edited?.offer ?? session.taskOffer;
  if (!offer) return null;
  const repo = repos.find((r) => r.id === (session.taskRepoId ?? session.repoId));
  const change = task && !edited;
  return (
    <div className="task-offer stack gap-3" data-testid="task-offer">
      <div className="row t2 sm">
        <Icon name="layers" />
        <span>{change ? 'Proposed change' : 'Suggested task'}</span>
        <span className="sp" />
        {repo && <span className="ell">{labelOf(repo)}</span>}
      </div>
      {change ? (
        <TaskChange session={session} task={task} offer={offer} phone={phone} />
      ) : (
        <SuggestedTask
          key={offer.id}
          session={session}
          task={task}
          offer={offer}
          edited={edited}
          onClose={() => offerDrafts.clear(session.id, edited)}
        />
      )}
    </div>
  );
}

function TaskChange({ session, task, offer, phone }: ChatTask & { task: SessionTask; offer: Offer }) {
  const [save, saving] = useSaveTask(session.id);
  const [dismiss, dismissing] = useDismissTaskOffer(session.id);
  const busy = saving || dismissing || offer.revision !== task.revision;
  const proposal = proposedTask(offer, task);
  const withEvidence = task.criteria.filter((c) => c.evidence).length;
  return (
    <>
      <div>
        <strong>{task.title}</strong>
        <div className="row wrap t2 sm">
          <RollingNumber value={taskStatus(task).progress} /> →{' '}
          <RollingNumber value={taskStatus(proposal).progress} />
        </div>
      </div>
      <div>
        {proposal.criteria.slice(task.criteria.length).map((c) => (
          <TaskCriterion key={c.text} criterion={c} phone={phone} prefix={<Icon name="plus" />} />
        ))}
      </div>
      <details>
        <summary className="t2 sm">
          {task.criteria.length} unchanged {task.criteria.length === 1 ? 'criterion' : 'criteria'} ·{' '}
          {withEvidence} with evidence
        </summary>
        {task.criteria.map((c, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: stored criteria can share text, matched by index and text
          <TaskCriterion key={`${index}-${c.text}`} criterion={c} phone={phone} />
        ))}
      </details>
      <div className="row wrap">
        <span className="sp" />
        <button type="button" className="btn sm ghost" disabled={busy} onClick={() => void dismiss(offer.id)}>
          Keep current task
        </button>
        <button
          type="button"
          className="btn sm pri"
          disabled={busy}
          onClick={() => void save({ ...proposal, offerId: offer.id })}
        >
          {task.completed
            ? 'Reopen and add'
            : offer.criteria.length === 1
              ? 'Add criterion'
              : `Add ${offer.criteria.length} criteria`}
        </button>
      </div>
    </>
  );
}

/** Only announce transitions seen at this point in the chat. The header keeps the lasting status. */
export function TaskUpdates({ task, updateKey }: { task?: SessionTask; updateKey: string }) {
  const [last, setLast] = useState(() => taskUpdate(undefined, task, updateKey));
  const current = taskUpdate(last, task, updateKey);
  if (current !== last) setLast(current);
  const { notice } = current;
  useEffect(() => {
    if (!notice) return;
    const timeout = setTimeout(() => {
      setLast((state) => (state.notice === notice ? { ...state, notice: undefined } : state));
    }, 8000);
    return () => clearTimeout(timeout);
  }, [notice]);
  if (!task || !notice) return null;
  return (
    <div role="status" className="task-update row" data-testid="task-update">
      <Icon name={task.completed || notice.label === 'Verified' ? 'check' : 'layers'} />
      <div className="grow">
        <div className="sm t2">
          {notice.label} · <RollingNumber value={taskStatus(task).progress} />
        </div>
        <span className="pre-wrap">{notice.detail}</span>
      </div>
    </div>
  );
}
