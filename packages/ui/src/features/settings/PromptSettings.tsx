import {
  type AssistantPrompt,
  DEFAULT_PROMPTS,
  PROMPT_KEYS,
  PROMPT_TEXT_MAX,
  PROVIDERS,
  type PromptKey,
  type PromptProposal,
} from '@aieditor/shared';
import { useState } from 'react';
import { useAction } from '../../api/action.ts';
import { Toggle } from '../../design/controls.tsx';
import { SettingsGroup, SettingsRow } from '../../design/layout.tsx';
import { Modal } from '../../design/Modal.tsx';
import { RollingNumber } from '../../design/RollingNumber.tsx';
import { usePromptProposals, useSettings } from '../../domains/settings/data.ts';
import { promptEdit } from '../../domains/settings/prompts.ts';
import { TextArea } from '../../domains/TextArea.tsx';
import { useApp } from '../../state/app.tsx';
import './prompts.css';
import { SettingsReadStatus } from './SettingsReadStatus.tsx';

const titles: Record<PromptKey, string> = {
  taskOffer: 'Task suggestions',
  modelFit: 'Model suggestions',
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
  const [text, setText] = useState(saved.text);
  const { problem, canSave } = promptEdit(initial, saved, text);
  const [save, busy] = useAction(async () => {
    if (await patch({ prompts: { [name]: { ...initial, text } } }, { [name]: initial })) close();
  });
  const title = titles[name];
  return (
    <Modal
      title={title}
      origin={null}
      size="xl"
      onClose={() => !busy && close()}
      testId="prompt-editor"
      footer={
        <>
          <button
            type="button"
            className="btn ghost"
            disabled={busy || text === DEFAULT_PROMPTS[name].text}
            onClick={() => setText(DEFAULT_PROMPTS[name].text)}
          >
            Restore default
          </button>
          <span className="sp" />
          <button type="button" className="btn" disabled={busy} onClick={close}>
            Cancel
          </button>
          <button type="button" className="btn pri" disabled={busy || !canSave} onClick={() => void save()}>
            Save
          </button>
        </>
      }
    >
      <label className="stack sm">
        Prompt text
        <TextArea
          className="in ta prompt-editor"
          rows={10}
          value={text}
          disabled={busy}
          aria-invalid={!!problem}
          onChange={(e) => setText(e.currentTarget.value)}
        />
      </label>
      {problem && !busy ? (
        <div className="warn-t sm" role="alert">
          {problem}
        </div>
      ) : null}
      <div className="row t2 xs">
        <span className="grow">Applies to all projects. Agents can read disabled prompts.</span>
        <span>
          <RollingNumber value={text.length} /> / {PROMPT_TEXT_MAX}
        </span>
      </div>
    </Modal>
  );
}

export function PromptSettings() {
  const { settings, error: settingsError, reload: reloadSettings, patch } = useSettings();
  const [editing, edit] = useState<PromptKey | null>(null);
  const [toggle, toggling] = useAction((key: PromptKey, saved: AssistantPrompt, enabled: boolean) =>
    patch({ prompts: { [key]: { ...saved, enabled } } }, { [key]: saved }),
  );
  if (!settings) return <SettingsReadStatus error={settingsError} reload={reloadSettings} />;
  return (
    <div className="prompt-rows" data-testid="assistant-prompts">
      {PROMPT_KEYS.map((key) => {
        const title = titles[key];
        const saved = settings.prompts[key];
        return (
          <SettingsRow
            key={key}
            label={title}
            hint={saved.text !== DEFAULT_PROMPTS[key].text ? 'Custom' : undefined}
          >
            <Toggle
              on={saved.enabled}
              label={`Use ${title}`}
              disabled={toggling}
              onChange={(enabled) => void toggle(key, saved, enabled)}
            />
            <button type="button" className="btn sm" aria-label={`Edit ${title}`} onClick={() => edit(key)}>
              Edit
            </button>
          </SettingsRow>
        );
      })}
      {editing && <PromptEditor name={editing} saved={settings.prompts[editing]} close={() => edit(null)} />}
    </div>
  );
}

/** The shell notice and the review queue at the top of Skills & guidance. */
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
              `Proposed change to ${titles[first.key]}`
            ) : (
              <>
                <RollingNumber value={proposals.length} /> prompt changes to review
              </>
            )}
          </span>
          <button type="button" className="btn sm ghost" onClick={() => setLater(latest)}>
            Later
          </button>
          <button type="button" className="btn sm" onClick={() => setReview(first)}>
            Review
          </button>
        </div>
      )}
      {!notice && proposals.length > 0 && (
        <SettingsGroup title={proposals.length === 1 ? 'Review prompt change' : 'Review prompt changes'}>
          {proposals.map((p) => (
            <SettingsRow
              key={p.requestId}
              label={titles[p.key]}
              hint={
                <>
                  {PROVIDERS[p.provider].label} · <bdi>{p.title}</bdi>
                </>
              }
            >
              <button type="button" className="btn sm" onClick={() => setReview(p)}>
                Review
              </button>
            </SettingsRow>
          ))}
        </SettingsGroup>
      )}
      {review && (
        <Modal
          title={`Review change to ${titles[review.key]}`}
          origin={null}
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
              This revision is no longer available.
            </div>
          ) : (
            <div className="sm t2">
              Only you can apply this change. It affects all projects.
              {!review.current.enabled && ' The prompt stays off.'}
            </div>
          )}
        </Modal>
      )}
    </>
  );
}
