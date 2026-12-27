import { type PermissionRequest, PROVIDERS, type SessionSummary, type SpawnRequest } from '@aieditor/shared';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Sheet } from '../../design/Sheet.tsx';
import {
  type PermissionAnswer,
  PermissionButtons,
  usePermissionAnswer,
} from '../../domains/sessions/components/PermissionButtons.tsx';
import { formatAgo } from '../../domains/sessions/list.ts';
import { isQuestionRequest, permissionActions, phoneAnswers } from '../../domains/sessions/logic.ts';
import { askParts, askTitle, type HomeSections } from './logic.ts';
import type { PhoneNav } from './nav.ts';

/** The requests at the top of the sessions page: answered here, or opened when they need more than a yes or no. */
export function NeedsYou({
  asks,
  asking,
  sessions,
  now,
  nav,
}: {
  asks: HomeSections['asks'];
  asking: SpawnRequest[];
  sessions: SessionSummary[];
  now: number;
  nav: PhoneNav;
}) {
  const of = (id: string) => sessions.find((s) => s.id === id);
  return (
    <div className="pneeds" data-stacked={asks.length + asking.length > 1}>
      {asks.map(({ req, session }) => {
        const s = of(session);
        if (!s) return null;
        // Without a plain deny / allow once there is nothing to answer here: a lasting "always" needs the chat.
        const here = phoneAnswers(permissionActions(req).actions).pair.length > 0;
        const plan = req.detail.tool === 'switch_mode';
        return isQuestionRequest(req) || plan || !here ? (
          <OpenCard
            key={req.id}
            title={s.title}
            at={formatAgo(req.createdAt, now)}
            text={
              req.questions?.[0]?.question ??
              (plan ? 'Has a plan for you to read' : req.title || askTitle(req))
            }
            action={plan ? 'Read the plan' : 'Answer'}
            onOpen={() => nav.chat(session)}
          />
        ) : (
          <AskCard key={req.id} req={req} s={s} now={now} onOpen={() => nav.chat(session)} />
        );
      })}
      {asking.map((r) => (
        <OpenCard
          key={r.id}
          title={of(r.parentSessionId)?.title ?? 'Session'}
          at={formatAgo(r.createdAt, now)}
          text={`Wants to start a ${PROVIDERS[r.provider].label} session: ${r.title}`}
          action="Look at it"
          onOpen={() => nav.chat(r.parentSessionId)}
        />
      ))}
    </div>
  );
}

function AskCard({
  req,
  s,
  now,
  onOpen,
}: {
  req: PermissionRequest;
  s: SessionSummary;
  now: number;
  onOpen: () => void;
}) {
  const [review, show] = useState<HTMLElement | null>(null);
  const state = usePermissionAnswer(req, true);
  const { why, what } = askParts(req);
  return (
    <div className="pneed" data-testid="ph-need">
      <button type="button" className="pneed-h" onClick={onOpen}>
        <span className="pneed-t">
          <b className="ell">{s.title}</b>
          <span>{formatAgo(req.createdAt, now)}</span>
        </span>
        <span className="pneed-l">{why || askTitle(req)}</span>
      </button>
      {what && <code className="pcode">{what}</code>}
      <button
        type="button"
        className="btn lg block"
        onClick={(e) => show(e.currentTarget.closest<HTMLElement>('.ppage') ?? e.currentTarget.parentElement)}
      >
        Review request
      </button>
      {review &&
        createPortal(
          <Sheet title={s.title} onClose={() => show(null)} testId="ph-review">
            <b>{why || askTitle(req)}</b>
            {what && <code className="pcode">{what}</code>}
            <Answer state={state} req={req} />
          </Sheet>,
          review,
        )}
    </div>
  );
}

function Answer({ req, state }: { req: PermissionRequest; state: PermissionAnswer }) {
  const [armed, arm] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => arm(true), 600);
    return () => clearTimeout(timer);
  }, []);
  return <PermissionButtons req={req} state={state} locked={!armed} layout="stack" short />;
}

function OpenCard({
  title,
  at,
  text,
  action,
  onOpen,
}: {
  title: string;
  at: string;
  text: string;
  action: string;
  onOpen: () => void;
}) {
  return (
    <div className="pneed" data-testid="ph-need">
      <button type="button" className="pneed-h" onClick={onOpen}>
        <span className="pneed-t">
          <b className="ell">{title}</b>
          <span>{at}</span>
        </span>
        <span className="pneed-l">{text}</span>
      </button>
      <button type="button" className="btn lg block pri" onClick={onOpen}>
        {action}
      </button>
    </div>
  );
}
