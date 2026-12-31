import type { PermissionRequest } from '@aieditor/shared';
import { useRef, useState } from 'react';
import { PausedError } from '../../../api/client.ts';
import { useApp } from '../../../state/app.tsx';
import { hint } from '../../../state/desktop.ts';
import { permissionActions, phoneAnswers } from '../logic.ts';
import { ANSWER_FAILED, answeringLabel, createAnswerGuard, type SentAnswer } from '../permissionAnswer.ts';

const guard = createAnswerGuard();

export interface PermissionAnswer {
  answer: (optionId: string | undefined, note?: boolean) => Promise<boolean>;
  /** The answer on its way, or taken and waiting for the request to leave. */
  sent: SentAnswer | null;
  failed: boolean;
}

/**
 * Answer a permission request (permission.respond). `sent` stays set after a successful answer: the request
 * leaves the list and its card unmounts, so a second click can't send another answer meanwhile. `answer`
 * resolves true once the daemon took it. A failure is said on the request itself (PermissionButtons).
 */
export function usePermissionAnswer(req: PermissionRequest, receipt = false): PermissionAnswer {
  const { api, toast } = useApp();
  const [sent, setSent] = useState<SentAnswer | null>(null);
  const [failed, setFailed] = useState(false);
  const inFlight = useRef(false);
  const answer = async (optionId: string | undefined, note = false) => {
    if (!optionId || inFlight.current || !guard.allows(req.id)) return false;
    inFlight.current = true;
    setSent({ optionId, note });
    setFailed(false);
    try {
      await api.call('permission.respond', { requestId: req.id, optionId, ...(note ? { note } : {}) });
      guard.answered(req.id);
      if (receipt) toast('Response sent');
      return true;
    } catch (e) {
      inFlight.current = false;
      setSent(null);
      setFailed(!(e instanceof PausedError));
      return false;
    }
  };
  return { answer, sent, failed };
}

/** Said where the request is, so it is clear which one still waits. */
export function AnswerFailed({ failed }: { failed: boolean }) {
  return failed ? (
    <div className="warn-t sm" role="alert" data-testid="answer-failed">
      {ANSWER_FAILED}
    </div>
  ) : null;
}

/**
 * The answer buttons of a permission request, from `permissionActions` (one wording on desktop and phone,
 * including plan approval). `inline`: the desktop card's row, allow choices left and deny right, with key
 * hints (`hints={false}` where the keys are not bound). `stack`: the phone's deny and allow side by side, the
 * rest full width below.
 */
export function PermissionButtons({
  req,
  state,
  locked = false,
  layout,
  hints = true,
  short = false,
  onDenyWithNote,
}: {
  req: PermissionRequest;
  state: PermissionAnswer;
  /** The buttons are shown but do not answer yet. */
  locked?: boolean;
  layout: 'inline' | 'stack';
  /** Show the ⌘⏎ / ⌘⌫ key hints (inline layout). */
  hints?: boolean;
  /** Only deny and allow once, where the request offers both (stack layout). */
  short?: boolean;
  /** Deny, then let the user tell the agent why. */
  onDenyWithNote?: (() => void) | undefined;
}) {
  const { actions, plan } = permissionActions(req);
  const { answer, sent, failed } = state;
  const busy = locked || !!sent;
  const chosen = (optionId: string, note = false) => sent?.optionId === optionId && sent.note === note;
  // Only a denial that went through: after an error the request is still open.
  const denyWithNote = async (optionId: string) => {
    if (await answer(optionId, true)) onDenyWithNote?.();
  };
  if (layout === 'stack') {
    const { pair, rest } = phoneAnswers(actions);
    const deny = pair[0];
    const big = (a: (typeof actions)[number], cls: string) => (
      <button
        type="button"
        key={a.optionId}
        disabled={busy}
        aria-busy={chosen(a.optionId)}
        className={`btn lg ${cls}`}
        onClick={() => answer(a.optionId)}
      >
        {chosen(a.optionId) ? answeringLabel(a, plan) : a.label}
      </button>
    );
    if (!deny)
      return (
        <div className="pa">
          <AnswerFailed failed={failed} />
          {rest.map((a) => big(a, a.primary ? 'block pri' : a.quiet ? 'block ghost' : 'block'))}
        </div>
      );
    return (
      <div className="pa">
        <AnswerFailed failed={failed} />
        <div className="pa-pair">{pair.map((a) => big(a, a.primary ? 'pri' : ''))}</div>
        {!short && (
          <div className="pa-more">
            {onDenyWithNote && (
              <button
                type="button"
                className="btn lg ghost"
                disabled={busy}
                aria-busy={chosen(deny.optionId, true)}
                onClick={() => denyWithNote(deny.optionId)}
              >
                {chosen(deny.optionId, true) ? 'Denying…' : 'Deny and say why'}
              </button>
            )}
            {rest.map((a) => big(a, 'ghost'))}
          </div>
        )}
      </div>
    );
  }
  const button = (a: (typeof actions)[number]) => (
    <button
      key={a.optionId}
      type="button"
      className={`btn${a.primary ? ' pri' : a.quiet ? ' ghost' : ''}`}
      disabled={busy}
      aria-busy={chosen(a.optionId)}
      onClick={() => answer(a.optionId)}
    >
      {chosen(a.optionId) ? answeringLabel(a, plan) : a.label}
      {hints && a.key && !chosen(a.optionId) && (
        <>
          {' '}
          <span className="k">{hint(a.key.slice(1))}</span>
        </>
      )}
    </button>
  );
  const deny = actions.filter((a) => a.side === 'deny');
  const withNote = onDenyWithNote ? deny.find((a) => a.denyOnce) : undefined;
  const row = (
    <div className="acts">
      {actions.filter((a) => a.side === 'allow').map(button)}
      <span className="sp" />
      {withNote && (
        <button
          type="button"
          className="btn ghost"
          disabled={busy}
          aria-busy={chosen(withNote.optionId, true)}
          onClick={() => denyWithNote(withNote.optionId)}
        >
          {chosen(withNote.optionId, true) ? 'Denying…' : 'Deny with note…'}
        </button>
      )}
      {deny.map(button)}
    </div>
  );
  return (
    <>
      <AnswerFailed failed={failed} />
      {row}
    </>
  );
}
