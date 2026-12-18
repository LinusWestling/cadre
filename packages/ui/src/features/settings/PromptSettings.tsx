import {
  APP_NAME,
  type AssistantPrompt,
  DEFAULT_PROMPTS,
  PROMPT_KEYS,
  PROMPT_TEXT_MAX,
  PROVIDERS,
  type PromptKey,
  type PromptProposal,
} from '@aieditor/shared';
import { type ReactNode, useState } from 'react';
import { createPortal } from 'react-dom';
import { useAction } from '../../api/action.ts';
import { Toggle } from '../../design/controls.tsx';
import { Disclosure } from '../../design/layout.tsx';
import { Modal } from '../../design/Modal.tsx';
import { RollingNumber } from '../../design/RollingNumber.tsx';
import { usePromptProposals, useSettings } from '../../domains/settings/data.ts';
import { promptEdit } from '../../domains/settings/prompts.ts';
import { useApp } from '../../state/app.tsx';
import './prompts.css';

// Keep the modal outside the scrolling settings panel, even when opened near its bottom.
const inWindow = (dialog: ReactNode) =>
  createPortal(dialog, document.querySelector('.win.app') ?? document.body);

const prompts: Record<PromptKey, { title: string; when: string }> = {
  taskOffer: { title: 'Task offer', when: 'On the first message, suggest tracking substantial work.' },
  modelFit: {
    title: 'Model fit',
    when: 'On the first message, check whether another model would be a better fit.',
  },
  taskCommand: {
    title: '/task command',
    when: 'When you use /task, create, update or remove the project task.',
  },
  taskProgress: {
    title: 'Task progress',
    when: 'When a task exists, record verified progress on related work.',
  },
};

function PromptEditor({
  name,
  saved,
  close,
}: {
  name: PromptKey;
  saved: AssistantPrompt;
  close: () => void;
}) {
  const { patch } = useSettings();
  const [initial] = useState(saved);
  const [draft, setDraft] = useState(saved);
  const { problem, canSave } = promptEdit(initial, saved, draft);
  const [save, busy] = useAction(async () => {
    if (await patch({ prompts: { [name]: draft } }, { key: name, ...initial })) close();
  });
  const { title } = prompts[name];
  return inWindow(
    <Modal
      title={title}
      size="xl"
      onClose={() => !busy && close()}
      testId="prompt-editor"
      footer={
        <>
          <button
            type="button"
            className="btn ghost"
            disabled={busy}
            onClick={() => setDraft(DEFAULT_PROMPTS[name])}
          >
            Restore default
          </button>
          <span className="sp" />
          <button type="button" className="btn" disabled={busy} onClick={close}>
            Cancel
          </button>
          <button type="button" className="btn pri" disabled={busy || !canSave} onClick={() => void save()}>
            Save changes
          </button>
        </>
      }
    >
      <div className="row">
        <span className="grow sm">Use this prompt in all projects</span>
        <Toggle
          on={draft.enabled}
          onChange={(enabled) => setDraft({ ...draft, enabled })}
          disabled={busy}
          label={`Use ${title}`}
        />
      </div>
      <label className="stack sm">
        Prompt text
        <textarea
          className="in ta prompt-editor"
          rows={10}
          value={draft.text}
          disabled={busy}
          aria-invalid={!!problem}
          onChange={(e) => setDraft({ ...draft, text: e.currentTarget.value })}
        />
      </label>
      {problem && !busy ? (
        <div className="warn-t sm" role="alert">
          {problem}
        </div>
      ) : (
        <div className="row t2 xs">
          <span className="grow">
            {draft.enabled
              ? 'Changes take effect the next time this prompt is used.'
              : 'Turning this off keeps your text.'}
          </span>
          <span>
            <RollingNumber value={draft.text.length} /> / {PROMPT_TEXT_MAX}
          </span>
        </div>
      )}
    </Modal>,
  );
}

export function PromptSettings() {
  const { settings } = useSettings();
  const [editing, edit] = useState<PromptKey | null>(null);
  if (!settings) return null;
  return (
    <div className="card pad stack gap-3" data-testid="assistant-prompts">
      <b className="sm">{APP_NAME} prompts</b>
      {PROMPT_KEYS.map((key) => {
        const { title, when } = prompts[key];
        const { enabled, text } = settings.prompts[key];
        return (
          <div className="row" key={key}>
            <div className="grow">
              <span className="sm">{title}</span>
              <div className="xs t3">{when}</div>
            </div>
            <span className="xs t2">
              {text !== DEFAULT_PROMPTS[key].text && 'Custom · '}
              {enabled ? 'On' : 'Off'}
            </span>
            <button type="button" className="btn sm" aria-label={`Edit ${title}`} onClick={() => edit(key)}>
              Edit
            </button>
          </div>
        );
      })}
      {editing && <PromptEditor name={editing} saved={settings.prompts[editing]} close={() => edit(null)} />}
    </div>
  );
}

export function PromptFaq() {
  const { settings } = useSettings();
  const [showPrompts, setShowPrompts] = useState(false);
  return (
    <div className="card pad stack gap-3">
      <b className="sm">How do I track work across chats?</b>
      <p className="m0 sm t2">
        Add <code>/task</code> to a request or send it on its own. Your agent can update criteria and record
        evidence as work progresses. Chats and worktrees share one task per repository. Send{' '}
        <code>/task delete</code> to remove tracking and keep the chats.
      </p>
      <b className="sm">Why did my agent suggest another model?</b>
      <p className="m0 sm t2">
        On the first message, your agent can recommend an installed model that better suits the work. You
        decide whether to switch.
      </p>
      <b className="sm">What does my agent receive?</b>
      <p className="m0 sm t2">
        {APP_NAME} adds the relevant prompts to your message. In Settings → Agents, choose Edit to change a
        prompt, turn it off or restore its default. Changes apply across projects the next time the prompt is
        used. Agents can still read disabled prompts in the app guide.
      </p>
      <b className="sm">Can I change prompts from chat?</b>
      <p className="m0 sm t2">
        Ask your agent to suggest a revision. It can read prompts through <code>app_guide</code> and submit a
        change with <code>propose_prompt</code>. Review the wording in Settings → Agents. Only you can apply
        each revision, even in Yolo.
      </p>
      {settings && (
        <Disclosure
          label="What prompts are in the app guide now?"
          open={showPrompts}
          onToggle={() => setShowPrompts(!showPrompts)}
        >
          {PROMPT_KEYS.map((key) => (
            <div className="stack gap-1" key={key}>
              <span className="sm">
                {prompts[key].title} · {settings.prompts[key].enabled ? 'On' : 'Off'}
              </span>
              <p className="prompt-copy m0 sm t2 pre-wrap">{settings.prompts[key].text}</p>
            </div>
          ))}
        </Disclosure>
      )}
    </div>
  );
}

/** A notice outside Settings, and the complete review queue at the top of Settings → Agents. */
export function PromptReviews({ notice = false }: { notice?: boolean }) {
  const { proposals, error, respond, busy } = usePromptProposals();
  const { toast } = useApp();
  const [review, setReview] = useState<PromptProposal | null>(null);
  const [later, setLater] = useState<string>();
  const first = proposals[0];
  const latest = proposals.at(-1)?.requestId;
  const expired = review && !proposals.some((p) => p.requestId === review.requestId);
  const decide = async (decision: 'apply' | 'reject') => {
    if (!review || expired || busy) return;
    if ((await respond(review.requestId, decision)) === undefined) return;
    setReview(null);
    toast(decision === 'apply' ? 'Prompt updated.' : 'Prompt change rejected.');
  };
  return (
    <>
      {!notice && error && (
        <div role="alert" className="warn-t sm">
          {error.message}
        </div>
      )}
      {notice && first && later !== latest && (
        <div className="banner" role="status">
          <span className="grow ell">
            {proposals.length === 1 ? (
              `Proposed change to ${prompts[first.key].title}`
            ) : (
              <>
                <RollingNumber value={proposals.length} /> prompt changes to review
              </>
            )}
          </span>
          <button
            type="button"
            className="btn sm ghost"
            title="Review later in Settings → Agents"
            onClick={() => setLater(latest)}
          >
            Later
          </button>
          <button type="button" className="btn sm" onClick={() => setReview(first)}>
            Review
          </button>
        </div>
      )}
      {!notice &&
        proposals.map((p) => (
          <div key={p.requestId} className="card pad row">
            <div className="grow">
              <b className="sm">Proposed change to {prompts[p.key].title}</b>
              <div className="ell xs t2">
                {PROVIDERS[p.provider].label} · <bdi>{p.title}</bdi>
              </div>
            </div>
            <button type="button" className="btn sm" onClick={() => setReview(p)}>
              Review
            </button>
          </div>
        ))}
      {review &&
        inWindow(
          <Modal
            title={`Review change to ${prompts[review.key].title}`}
            size="xl"
            onClose={() => !busy && setReview(null)}
            closeButton
            testId="prompt-review"
            footer={
              expired && !busy ? (
                <button type="button" className="btn" onClick={() => setReview(null)}>
                  Close
                </button>
              ) : (
                <>
                  <button type="button" className="btn" disabled={busy} onClick={() => void decide('reject')}>
                    Reject
                  </button>
                  <button
                    type="button"
                    className="btn pri"
                    disabled={busy}
                    onClick={() => void decide('apply')}
                  >
                    Apply
                  </button>
                </>
              )
            }
          >
            <div className="sm prompt-copy">
              Proposed by {PROVIDERS[review.provider].label} in “<bdi>{review.title}</bdi>”
              <div className="xs t3">Session {review.sessionId}</div>
            </div>
            <div className="stack gap-1">
              <b className="sm">Agent’s reason</b>
              <p className="prompt-copy m0 sm t2 pre-wrap">{review.reason}</p>
            </div>
            <div className="stack gap-1">
              <b className="sm">Current prompt</b>
              <div className="prompt-copy sm pre-wrap card pad">{review.current.text}</div>
            </div>
            <div className="stack gap-1">
              <b className="sm">Proposed prompt</b>
              <div className="prompt-copy sm pre-wrap card pad">{review.text}</div>
            </div>
            {expired && !busy ? (
              <div role="alert" className="warn-t sm">
                This revision is no longer available. Review the latest change separately.
              </div>
            ) : (
              <div className="sm t2">
                This changes the text for all projects on this computer.{' '}
                {review.current.enabled
                  ? 'The next use will include the new text.'
                  : 'This prompt will stay off.'}
              </div>
            )}
          </Modal>,
        )}
    </>
  );
}
