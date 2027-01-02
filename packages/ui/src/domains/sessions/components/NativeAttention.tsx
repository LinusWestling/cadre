import {
  flaggedPromptChoices,
  folderTrustChoices,
  type MethodParams,
  type NativeAttention,
  type NativeDialog,
} from '@aieditor/shared';
import { useRef, useState } from 'react';
import { useAction } from '../../../api/action.ts';
import { Icon } from '../../../design/Icon.tsx';
import { Disclosure } from '../../../design/layout.tsx';
import { useApp } from '../../../state/app.tsx';

import { createAnswerGuard } from '../permissionAnswer.ts';

const guard = createAnswerGuard();
type DialogAction = MethodParams<'native.answer'>['action'];

export function NativeAsk({
  attention,
  onCancelQueued,
  afterChoose,
  inChat = false,
  workingPath,
}: {
  attention: NativeAttention | null;
  onCancelQueued: () => void;
  afterChoose?: () => void;
  inChat?: boolean;
  workingPath: string;
}) {
  const d = attention?.dialog;
  const trust = workingPath ? folderTrustChoices(d) : null;
  return (
    <>
      {attention && d && (
        <Prompt
          key={attention.sessionId}
          sessionId={attention.sessionId}
          dialog={d}
          trust={trust}
          workingPath={workingPath}
          afterChoose={afterChoose}
        />
      )}
      {attention?.returnedDraft && !d && (
        <ReturnedDraft
          key={attention.returnedDraft.id}
          sessionId={attention.sessionId}
          id={attention.returnedDraft.id}
        />
      )}
      {/* During folder trust, each queued bubble has its own Remove message action. */}
      {attention?.queued && !(inChat && trust) && (
        <div className="banner native-queued" data-testid="native-queued">
          <Icon name="history" size="s" />
          <span className="ell grow">
            {inChat ? (
              d ? (
                'Your message is queued until you answer.'
              ) : (
                'Your message will send when Claude is ready.'
              )
            ) : (
              <>
                Queued: <span className="b">{attention.queued}</span>
                <span className="t3"> · sends when Claude’s input box is free</span>
              </>
            )}
          </span>
          <button type="button" className="btn sm ghost" onClick={onCancelQueued}>
            Cancel
          </button>
        </div>
      )}
    </>
  );
}

function ReturnedDraft({ sessionId, id }: { sessionId: string; id: string }) {
  const { api, conn } = useApp();
  const [clear, busy] = useAction(async () => {
    await api.call('native.answer', { sessionId, dialogId: id, action: { discardReturnedDraft: true } });
  });
  return (
    <section className="native-ask native-decision" role="alert">
      <div className="row lg b">
        <Icon name="edit" />
        Claude restored the original prompt
      </div>
      <div className="row wrap native-decision-footer">
        <div className="t2">Clear Claude’s copy to send a new message. Your chat draft won’t change.</div>
        <button
          type="button"
          className="btn"
          disabled={busy || conn !== 'open'}
          aria-busy={busy}
          onClick={() => void clear()}
        >
          {busy ? 'Clearing…' : 'Clear Claude’s draft'}
        </button>
      </div>
    </section>
  );
}

/** Keep controls mounted across keyboard input, but scope submission state to one reply. */
function Prompt({
  sessionId,
  dialog,
  trust,
  workingPath,
  afterChoose,
}: {
  sessionId: string;
  dialog: NativeDialog;
  trust: ReturnType<typeof folderTrustChoices>;
  workingPath: string;
  afterChoose: (() => void) | undefined;
}) {
  const { api, conn } = useApp();
  const { reply, options, title } = dialog;
  const currentId = useRef(reply?.id);
  currentId.current = reply?.id;
  const submitted = useRef<string | undefined>(undefined);
  const [response, setResponse] = useState<{ id: string; action?: DialogAction }>();
  const [answer] = useAction(async (action: DialogAction) => {
    if (!reply || conn !== 'open' || submitted.current === reply.id) return;
    if ('option' in action && !guard.allows(reply.id)) return;
    submitted.current = reply.id;
    setResponse({ id: reply.id, action });
    try {
      await api.call('native.answer', { sessionId, dialogId: reply.id, action });
    } catch (error) {
      if (submitted.current === reply.id) {
        submitted.current = undefined;
        setResponse({ id: reply.id });
      }
      throw error;
    }
    if (currentId.current !== reply.id) return;
    if ('option' in action) guard.answered(reply.id);
    afterChoose?.();
  });
  const active = response?.id === reply?.id ? response : undefined;
  const chosen = active?.action;
  const failed = active && !chosen;
  const disabled = !reply || conn !== 'open' || !!chosen;
  const selected = chosen && 'option' in chosen ? chosen.option : undefined;
  const status =
    conn !== 'open'
      ? 'Disconnected. Waiting to reconnect…'
      : !reply
        ? 'Waiting for Claude’s prompt…'
        : failed
          ? 'Couldn’t confirm your answer. Check the prompt and try again.'
          : null;

  // Never give the CLI cursor keyboard focus. Some versions preselect trust, others exit.
  const flagged = flaggedPromptChoices(dialog);
  if (trust || flagged) {
    const choices = trust
      ? [
          { n: trust.exit, label: 'Don’t trust' },
          { n: trust.trust, label: 'Trust folder' },
        ]
      : options;
    return (
      <section className="native-ask native-decision" role="alert" data-testid="native-ask">
        <div className="row lg b">
          <span className="warn-t">
            <Icon name="shield" />
          </span>
          {trust ? 'Do you trust this folder?' : 'Claude flagged this prompt'}
        </div>
        <div className="row native-decision-detail">
          {trust ? (
            <>
              <Icon name="folder" size="s" />
              <code className="mono" dir="ltr">
                {workingPath}
              </code>
            </>
          ) : (
            <span>{flagged?.category.toLowerCase() === 'cyber' ? 'Cybersecurity' : flagged?.category}</span>
          )}
        </div>
        {status && <div className="sm warn-t">{status}</div>}
        <div className="row wrap native-decision-footer">
          <div className="t2">
            {trust
              ? 'Claude Code can read and edit files and run commands here. Declining closes this session.'
              : 'Claude Code paused this request. Switch models or revise your prompt.'}
          </div>
          <div className="row wrap native-decision-actions">
            {choices.map(({ n, label }) => (
              <button
                key={n}
                type="button"
                className={n === (trust?.trust ?? flagged?.edit) ? 'btn pri' : 'btn'}
                disabled={disabled}
                aria-busy={selected === n}
                onClick={() => void answer({ option: n })}
              >
                {selected !== n ? label : n === trust?.exit ? 'Closing…' : 'Waiting for Claude…'}
              </button>
            ))}
          </div>
        </div>
      </section>
    );
  }

  return (
    <div className="native-ask" role="alert" data-testid="native-ask">
      <div className="row native-ask-hd">
        <i className="dot wait" aria-hidden="true" />
        <div className="native-ask-txt">
          <div className="b">{title ?? 'Claude needs your input'}</div>
          {status && <div className="t2 sm">{status}</div>}
        </div>
      </div>
      {reply && options.length > 0 && (
        <div className="row native-ask-opts">
          {options.map((o) => (
            <button
              type="button"
              key={o.n}
              className="btn sm"
              disabled={disabled}
              onClick={() => void answer({ option: o.n })}
            >
              {o.label}
            </button>
          ))}
        </div>
      )}
      {reply && (
        <DialogControls
          id={reply.id}
          context={reply.context}
          hasOptions={options.length > 0}
          answer={answer}
          disabled={disabled}
        />
      )}
    </div>
  );
}

const dialogKeys = [
  ['left', '←', 'Left'],
  ['up', '↑', 'Up'],
  ['down', '↓', 'Down'],
  ['right', '→', 'Right'],
  ['tab', 'Tab'],
  ['space', 'Space'],
  ['backspace', '⌫', 'Backspace'],
  ['escape', 'Esc'],
  ['enter', 'Enter'],
] as const;

/** Unfamiliar and multi-page prompts stay interactive even without parsed options. */
function DialogControls({
  id,
  context,
  hasOptions,
  answer,
  disabled,
}: {
  id: string;
  context: string;
  hasOptions: boolean;
  answer: (action: DialogAction) => void;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState({ id, text: '' });
  const text = draft.id === id ? draft.text : '';
  const controls = (
    <div className="native-dialog">
      <pre className="mono sm m0 pre-wrap">{context}</pre>
      <div className="native-dialog-keys">
        {dialogKeys.map(([key, label, name]) => (
          <button
            key={key}
            type="button"
            aria-label={name ?? label}
            className="btn sm"
            aria-disabled={disabled}
            onClick={() => {
              if (!disabled) answer({ key });
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <form
        className="row gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!disabled && text) answer({ text });
        }}
      >
        <input
          className="in grow"
          aria-label="Text for Claude’s prompt"
          placeholder="Type a reply or key"
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          maxLength={2000}
          value={text}
          onChange={(e) => setDraft({ id, text: e.target.value })}
        />
        <button type="submit" className="btn sm" disabled={disabled || !text}>
          Type
        </button>
      </form>
      <div className="t2 sm">Choose Type to enter text, then Enter to confirm.</div>
    </div>
  );
  return hasOptions ? (
    <Disclosure label="Full prompt and keys" open={open} onToggle={() => setOpen(!open)}>
      {controls}
    </Disclosure>
  ) : (
    controls
  );
}
