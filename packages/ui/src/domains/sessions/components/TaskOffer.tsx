import { APP_NAME, type SessionSummary } from '@aieditor/shared';
import { Dot } from '../../../design/Dot.tsx';
import { useDismissTaskOffer, useSaveTask } from '../data.ts';
import { proposedTask } from '../task.ts';
import './questions.css';

export function TaskOffer({
  sessionId,
  offer,
}: {
  sessionId: string;
  offer: NonNullable<SessionSummary['taskOffer']>;
}) {
  const [save, saving] = useSaveTask(sessionId);
  const [dismiss, dismissing] = useDismissTaskOffer(sessionId);
  const busy = saving || dismissing;
  return (
    <div className="tc ask qcard" data-testid="task-offer">
      <div className="h">
        <Dot tone="wait" />
        <span className="ttl">{APP_NAME} has a question</span>
      </div>
      <div className="bd stack gap-3">
        <div className="qcard-q">Create a task to track this work?</div>
        <div className="stack gap-1h">
          <strong className="qcard-q">{offer.title}</strong>
          {offer.criteria.map((criterion) => (
            <div key={criterion} className="qcard-q t2">
              • {criterion}
            </div>
          ))}
        </div>
        <div className="acts">
          <button
            type="button"
            className="btn pri"
            disabled={busy}
            onClick={() => void save(proposedTask(offer))}
          >
            Create task
          </button>
          <button type="button" className="btn ghost" disabled={busy} onClick={() => void dismiss()}>
            No thanks
          </button>
        </div>
      </div>
    </div>
  );
}
