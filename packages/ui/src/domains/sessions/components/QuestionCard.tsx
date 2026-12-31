import { type PermissionRequest, PROVIDERS, type ProviderId, type QuestionAnswers } from '@aieditor/shared';
import { useEffect, useState } from 'react';
import { toastError } from '../../../api/action.ts';
import { ChoiceRow, Segmented } from '../../../design/controls.tsx';
import { Dot } from '../../../design/Dot.tsx';
import { useApp } from '../../../state/app.tsx';
import { hint } from '../../../state/desktop.ts';
import {
  answerOf,
  buildAnswers,
  displayLabel,
  emptyDraft,
  emptyDrafts,
  isRecommended,
  nextOpen,
  pickOption,
  type QuestionDraft,
  questionTab,
  toggleOther,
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
} {
  const { api, toast } = useApp();
  const [busy, setBusy] = useState(false);
  const run = async (call: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    try {
      await call();
    } catch (e) {
      toastError(e, toast);
      setBusy(false);
    }
  };
  const skipId = req.options.find((o) => o.kind.startsWith('reject'))?.id;
  return {
    submit: (answers) => run(() => api.call('permission.answer', { requestId: req.id, answers })),
    skip: () =>
      skipId
        ? run(() => api.call('permission.respond', { requestId: req.id, optionId: skipId }))
        : Promise.resolve(),
    busy,
  };
}

/**
 * Claude's AskUserQuestion as a card (desktop chat, native activity rail, phone): one tab per question
 * (its header chip), options with descriptions (checkboxes when multi-select), the free-text "Other"
 * Claude Code always offers, then Submit or Skip. `keys`: ⌘⏎ submits once every question has an answer.
 * `stack`: the phone's full-width buttons.
 */
interface QuestionCardProps {
  req: PermissionRequest;
  provider?: ProviderId;
  layout?: 'inline' | 'stack';
  keys?: boolean;
}

export function QuestionCard(props: QuestionCardProps) {
  const { req, layout } = props;
  if (req.limitRaise) {
    return <LimitRaiseQuestionCard requestId={req.id} question={req.limitRaise} stack={layout === 'stack'} />;
  }
  return <ChoiceQuestionCard {...props} />;
}

function ChoiceQuestionCard({
  req,
  provider = 'claude',
  layout = 'inline',
  keys = false,
}: QuestionCardProps) {
  const qs = req.questions ?? [];
  const { submit, skip, busy } = useQuestionAnswer(req);
  const [drafts, setDrafts] = useState<QuestionDraft[]>(() => emptyDrafts(qs));
  const [tab, setTab] = useState(0);
  const answers = buildAnswers(qs, drafts);
  const q = qs[tab];
  const d = drafts[tab] ?? emptyDraft();

  useEffect(() => {
    if (!keys) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && answers) {
        e.preventDefault();
        void submit(answers);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  if (!q) return null;
  const set = (next: QuestionDraft, advance = false) => {
    const all = drafts.map((x, i) => (i === tab ? next : x));
    setDrafts(all);
    // A single-select pick moves on to the next open question, like Claude's own tabs.
    if (advance && qs.length > 1) {
      const n = nextOpen(qs, all, tab);
      if (n >= 0) setTab(n);
    }
  };
  const who = PROVIDERS[provider].label;
  const stack = layout === 'stack';
  return (
    <div className="tc ask qcard" data-testid="question-card">
      <div className="h">
        <Dot tone="wait" />
        <span className="ttl">
          {who} {qs.length > 1 ? `has ${qs.length} questions` : 'has a question'}
        </span>
        <span className="sp" />
        {qs.length === 1 && q.header && <span className="chip ac">{q.header}</span>}
      </div>
      <div className="bd stack gap-3">
        {qs.length > 1 && (
          <Segmented
            ariaLabel="Questions"
            className="qcard-tabs"
            value={String(tab)}
            onChange={(v) => setTab(Number(v))}
            options={qs.map((x, i) => ({
              value: String(i),
              label: `${answerOf(x, drafts[i] ?? emptyDraft()) ? '✓ ' : ''}${questionTab(x, i)}`,
              testid: `question-tab-${i}`,
            }))}
          />
        )}
        <div className="qcard-q">{q.question}</div>
        <div className="stack gap-1h">
          {q.multiSelect && <span className="t3 xs">Choose any</span>}
          {q.options.map((o) => (
            <ChoiceRow
              key={o.label}
              multi={q.multiSelect}
              on={d.picked.includes(o.label)}
              disabled={busy}
              label={displayLabel(o.label)}
              description={o.description}
              trailing={isRecommended(o.label) ? <span className="chip ac">Recommended</span> : undefined}
              onClick={() => set(pickOption(q, d, o.label), !q.multiSelect)}
            />
          ))}
          <ChoiceRow
            multi={q.multiSelect}
            on={d.otherOn}
            disabled={busy}
            label="Other"
            description={d.otherOn ? undefined : 'Type your own answer'}
            onClick={() => set(toggleOther(q, d))}
            testId="question-other"
          />
          {d.otherOn && (
            <div className="in qcard-other">
              <input
                // biome-ignore lint/a11y/noAutofocus: shown by an explicit click on "Other"
                autoFocus
                value={d.other}
                disabled={busy}
                placeholder="Type something else…"
                aria-label={`Your answer: ${q.question}`}
                onChange={(e) => set(typeOther(q, d, e.target.value))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing && answers) void submit(answers);
                }}
              />
            </div>
          )}
        </div>
        <div className={stack ? 'stack gap-2' : 'acts'}>
          <button
            type="button"
            className={`btn pri${stack ? ' lg block' : ''}`}
            disabled={busy || !answers}
            title={answers ? undefined : 'Answer every question first'}
            onClick={() => answers && submit(answers)}
            data-testid="question-submit"
          >
            {qs.length > 1 ? 'Submit answers' : 'Submit'}
            {keys && !stack && (
              <>
                {' '}
                <span className="k">{hint('⏎')}</span>
              </>
            )}
          </button>
          {!stack && <span className="sp" />}
          <button
            type="button"
            className={`btn ghost${stack ? ' lg block' : ''}`}
            disabled={busy}
            onClick={() => void skip()}
            data-testid="question-skip"
          >
            Skip
          </button>
        </div>
      </div>
    </div>
  );
}
