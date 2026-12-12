import { type HubLimit, type LimitRaiseQuestion, MAX_SESSION_LIMIT, PROVIDERS } from '@aieditor/shared';
import { useState } from 'react';
import { useAction } from '../../../api/action.ts';
import { Dot } from '../../../design/Dot.tsx';
import { useApp } from '../../../state/app.tsx';
import { useSessionLimitOverrides } from '../data.ts';
import { sessionLimitAnswer, sessionLimitLabel } from '../logic.ts';
import './questions.css';

export function LimitRaiseQuestionCard({
  requestId,
  question,
  stack,
}: {
  requestId: string;
  question: LimitRaiseQuestion;
  stack: boolean;
}) {
  const { api } = useApp();
  const { limit, current, reason, suggested, provider } = question;
  const [draft, setDraft] = useState(String(current));
  const [answer, busy] = useAction((value: number | null) =>
    api.call('hub.limitRaise.respond', { requestId, value }),
  );
  const value = sessionLimitAnswer(draft, current);

  return (
    <form
      className="tc ask qcard"
      data-testid="limit-raise-question"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy && value !== undefined) void answer(value);
      }}
    >
      <div className="h">
        <Dot tone="wait" />
        <span className="ttl">{PROVIDERS[provider].label} wants to run more sub-agents than allowed</span>
      </div>
      <div className="bd stack gap-3">
        <div className="qcard-q">
          Current limit: {current} ({sessionLimitLabel(limit)})
        </div>
        <div className="qcard-q pre-wrap">Reason: {reason}</div>
        {suggested !== undefined && <div className="t3 sm">Agent suggestion: {suggested}</div>}
        <label className="row wrap gap-2">
          <span>New limit for this session</span>
          <input
            className="in session-limit-input"
            type="number"
            inputMode="numeric"
            required
            min={current}
            max={MAX_SESSION_LIMIT}
            step={1}
            value={draft}
            disabled={busy}
            onChange={(event) => setDraft(event.currentTarget.value)}
          />
        </label>
        <div className={stack ? 'stack gap-2' : 'acts'}>
          <button
            type="submit"
            className={stack ? 'btn pri lg block' : 'btn pri'}
            disabled={busy || value === undefined}
          >
            Apply for this session
          </button>
          <button
            type="button"
            className={stack ? 'btn ghost lg block' : 'btn ghost'}
            disabled={busy}
            onClick={() => void answer(null)}
          >
            Keep current limit
          </button>
        </div>
      </div>
    </form>
  );
}

export function SessionLimits({ sessionId }: { sessionId: string }) {
  const { api } = useApp();
  const overrides = useSessionLimitOverrides(sessionId);
  const [reset, busy] = useAction((limit: HubLimit) =>
    api.call('hub.limitOverride.reset', { sessionId, limit }),
  );
  if (!overrides.length) return null;
  return (
    <section className="session-limit-overrides stack gap-1" aria-label="Session limits">
      {overrides.map(({ limit, value }) => (
        <div key={limit} className="row wrap gap-2 sm">
          <span>
            This session: {sessionLimitLabel(limit)} {value} (raised by you)
          </span>
          <button
            type="button"
            className="btn sm"
            aria-label={`Reset ${sessionLimitLabel(limit)} for this session`}
            disabled={busy}
            onClick={() => void reset(limit)}
          >
            Reset
          </button>
        </div>
      ))}
    </section>
  );
}
