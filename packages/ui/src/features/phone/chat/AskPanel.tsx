import type { PermissionRequest, ProviderId } from '@aieditor/shared';
import {
  PermissionButtons,
  usePermissionAnswer,
} from '../../../domains/sessions/components/PermissionButtons.tsx';
import { QuestionCard } from '../../../domains/sessions/components/QuestionCard.tsx';
import { isQuestionRequest } from '../../../domains/sessions/logic.ts';
import { askParts, askTitle, shortPath } from '../logic.ts';

/** The request the agent waits for, in the composer's place: nothing else can be done until it is answered. */
export function AskPanel({
  req,
  more,
  provider,
  subagent,
  onDeniedWithNote,
}: {
  req: PermissionRequest;
  /** How many requests wait behind this one. */
  more: number;
  provider: ProviderId;
  /** Title of the sub-agent that asks; absent when the session itself does. */
  subagent?: string | undefined;
  onDeniedWithNote: () => void;
}) {
  const behind = more > 0 && <span className="pask-n">{more} more after this</span>;
  if (isQuestionRequest(req))
    return (
      <section className="pask q" aria-label="Question" data-testid="ph-question">
        {behind}
        <QuestionCard req={req} provider={provider} layout="stack" />
      </section>
    );
  return <Permission {...{ req, subagent, onDeniedWithNote }} behind={behind} />;
}

function Permission({
  req,
  subagent,
  behind,
  onDeniedWithNote,
}: {
  req: PermissionRequest;
  subagent: string | undefined;
  behind: React.ReactNode;
  onDeniedWithNote: () => void;
}) {
  const { answer, busy } = usePermissionAnswer(req);
  const { command, cwd } = req.detail;
  const { why, what } = askParts(req);
  const where = [
    subagent ? `Asked by the sub-agent “${subagent}”` : '',
    command && cwd ? `Runs in ${shortPath(cwd)}` : '',
  ].filter(Boolean);
  return (
    <section className="pask" aria-labelledby="pask-title" data-testid="ph-ask">
      <div className="pask-h">
        <h2 id="pask-title">{askTitle(req)}</h2>
        {behind}
      </div>
      {why && <div className="pask-w">{why}</div>}
      {where.map((w) => (
        <div key={w} className="pask-w t3">
          {w}
        </div>
      ))}
      {what && <code className="pcode">{what}</code>}
      <PermissionButtons
        req={req}
        answer={answer}
        busy={busy}
        layout="stack"
        onDenyWithNote={onDeniedWithNote}
      />
    </section>
  );
}
