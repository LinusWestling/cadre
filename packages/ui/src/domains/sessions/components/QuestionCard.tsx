import { type PermissionRequest, PROVIDERS, type ProviderId, type QuestionAnswers } from '@aieditor/shared';
import { useEffect, useRef, useState } from 'react';
import { toastError } from '../../../api/action.ts';
import { ChoiceRow } from '../../../design/controls.tsx';
import { Dot } from '../../../design/Dot.tsx';
import { useApp } from '../../../state/app.tsx';
import { hint } from '../../../state/desktop.ts';
import {
  answerOf,
  answerSummary,
  buildAnswers,
  displayLabel,
  emptyDraft,
  emptyDrafts,
  isRecommended,
  nextOpen,
  pickOption,
  type QuestionDraft,
  questionTab,
  typeOther,
} from '../questions.ts';
import { LimitRaiseQuestionCard } from './SessionLimits.tsx';
import './questions.css';

/**
 * Submit (permission.answer) or skip (permission.respond with the reject option) a question request.
 * `busy` stays set after success: the request leaves the list and the card unmounts.
 */
export function useQuestionAnswer(req: PermissionRequest): {
  submit: (answers: QuestionAnswers) => Promise<void>;
  skip: () => Promise<void>;
  busy: boolean;
  pending: 'send' | 'skip' | null;
  canSkip: boolean;
} {
  const { api, toast } = useApp();
  const [pending, setPending] = useState<'send' | 'skip' | null>(null);
  const busy = pending !== null;
  const run = async (action: 'send' | 'skip', call: () => Promise<unknown>) => {
    if (busy) return;
    setPending(action);
    try {
      await call();
    } catch (e) {
      toastError(e, toast);
      setPending(null);
    }
  };
  const skipId = req.options.find((o) => o.kind.startsWith('reject'))?.id;
  return {
    submit: (answers) => run('send', () => api.call('permission.answer', { requestId: req.id, answers })),
    skip: () =>
      skipId
        ? run('skip', () => api.call('permission.respond', { requestId: req.id, optionId: skipId }))
        : Promise.resolve(),
    busy,
    pending,
    canSkip: !!skipId,
  };
}

interface QuestionCardProps {
  req: PermissionRequest;
  provider?: ProviderId;
  keys?: boolean;
}

export function QuestionCard(props: QuestionCardProps) {
  const { req } = props;
  if (req.limitRaise) {
    return <LimitRaiseQuestionCard requestId={req.id} question={req.limitRaise} />;
  }
  return <ChoiceQuestionCard {...props} />;
}

function ChoiceQuestionCard({ req, provider = 'claude', keys = false }: QuestionCardProps) {
  const qs = req.questions ?? [];
  const { submit, skip, busy, pending, canSkip } = useQuestionAnswer(req);
  const [drafts, setDrafts] = useState<QuestionDraft[]>(() => emptyDrafts(qs));
  const heading = useRef<HTMLHeadingElement>(null);
  const [tab, setTab] = useState(0);
  const answers = buildAnswers(qs, drafts);
  const q = qs[tab];
  const d = drafts[tab] ?? emptyDraft();

  useEffect(() => {
    if (!keys) return;
    const onKey = (e: KeyboardEvent) => {
      if (!e.isComposing && (e.metaKey || e.ctrlKey) && e.key === 'Enter' && answers) {
        e.preventDefault();
        e.stopPropagation();
        void submit(answers);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  if (!q) return null;
  const set = (draft: QuestionDraft) => setDrafts(drafts.map((x, i) => (i === tab ? draft : x)));
  const next = nextOpen(qs, drafts, tab);
  const hasNext = next >= 0 && next !== tab;
  const multiple = qs.length > 1;
  const go = (index: number) => {
    setTab(index);
    requestAnimationFrame(() => heading.current?.focus());
  };

  return (
    <div className="tc ask qcard guided" data-testid="question-card">
      <div className="h">
        <Dot tone="wait" />
        <span className="ttl">{PROVIDERS[provider].label}</span>
        <span className="sp" />
        <span className="t2 sm guided-progress">
          {multiple ? `Question ${tab + 1} of ${qs.length}` : q.header}
        </span>
      </div>
      {qs.map((item, i) => {
        if (i !== tab) {
          const draft = drafts[i] ?? emptyDraft();
          const summary = answerSummary(item, draft);
          return (
            <button
              type="button"
              className="bare guided-step"
              key={item.question}
              disabled={busy}
              onClick={() => go(i)}
              data-testid={`question-tab-${i}`}
            >
              <span className="t2 sm">{questionTab(item, i)}</span>
              <span className="guided-answer">{summary}</span>
              <span className="sm t2">{summary ? 'Edit' : `Question ${i + 1}`}</span>
            </button>
          );
        }
        return (
          <div key={item.question} className="bd stack gap-2">
            <h3 ref={heading} tabIndex={-1} className="m0 qcard-q">
              {q.question}
            </h3>
            {q.multiSelect && <span className="t2 sm">Choose one or more</span>}
            <div className="stack gap-1h">
              {q.options.map((o) => (
                <ChoiceRow
                  key={o.label}
                  multi={q.multiSelect}
                  on={d.picked.includes(o.label)}
                  disabled={busy}
                  label={
                    <>
                      {displayLabel(o.label)}
                      {isRecommended(o.label) && <span className="chip ac">Recommended</span>}
                    </>
                  }
                  description={o.description}
                  onClick={() => set(pickOption(q, d, o.label))}
                />
              ))}
              <div className="in">
                <input
                  data-testid="question-other"
                  value={d.otherOn ? d.other : ''}
                  disabled={busy}
                  placeholder={q.multiSelect ? 'Add another item…' : 'Or type your own answer…'}
                  aria-label={`Your answer: ${q.question}`}
                  onChange={(e) => set(typeOther(q, d, e.target.value))}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.metaKey || e.ctrlKey) return;
                    if (answers) void submit(answers);
                    else if (hasNext && answerOf(q, d)) go(next);
                  }}
                />
              </div>
            </div>
          </div>
        );
      })}
      <div className="bd acts">
        {canSkip && (
          <button
            type="button"
            className="btn ghost"
            disabled={busy}
            aria-busy={pending === 'skip'}
            onClick={() => void skip()}
            data-testid="question-skip"
          >
            {pending === 'skip' ? 'Skipping…' : multiple ? 'Skip all' : 'Skip'}
          </button>
        )}
        <span className="sp" />
        {hasNext ? (
          <button
            type="button"
            className="btn pri"
            disabled={busy || !answerOf(q, d)}
            onClick={() => go(next)}
          >
            Next
          </button>
        ) : (
          <button
            type="button"
            className="btn pri"
            disabled={busy || !answers}
            aria-busy={pending === 'send'}
            onClick={() => answers && submit(answers)}
            data-testid="question-submit"
          >
            {pending === 'send' ? 'Sending…' : multiple ? 'Send answers' : 'Send answer'}
            {keys && !busy && <span className="k">{hint('⏎')}</span>}
          </button>
        )}
      </div>
    </div>
  );
}
