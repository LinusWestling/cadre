import {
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
          key={d.reply?.id}
          sessionId={attention.sessionId}
          dialog={d}
          trust={trust}
          workingPath={workingPath}
          afterChoose={afterChoose}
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

/** Scoped to one reply ID. A late response cannot disable the next question. */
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
  const submitted = useRef(false);
  const [chosen, setChosen] = useState<DialogAction>();
  const [failed, setFailed] = useState(false);
  const [answer, busy] = useAction(async (action: DialogAction) => {
    if (!reply || conn !== 'open' || submitted.current) return;
    if ('option' in action && !guard.allows(reply.id)) return;
    submitted.current = true;
    setFailed(false);
    setChosen(action);
    try {
      await api.call('native.answer', { sessionId, dialogId: reply.id, action });
    } catch (error) {
      submitted.current = false;
      setChosen(undefined);
      setFailed(true);
      throw error;
    }
    if ('option' in action) guard.answered(reply.id);
    afterChoose?.();
  });
  const disabled = !reply || conn !== 'open' || busy || !!chosen;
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
  if (trust)
    return (
      <section className="native-ask native-trust" role="alert" data-testid="native-ask">
        <div className="row lg b">
          <span className="warn-t">
            <Icon name="shield" />
          </span>
          Do you trust this folder?
        </div>
        <div className="row native-trust-path">
          <Icon name="folder" size="s" />
          <code className="mono" dir="ltr">
            {workingPath}
          </code>
        </div>
        {status && <div className="sm warn-t">{status}</div>}
        <div className="row wrap native-trust-footer">
          <div className="t2">
            Claude Code can read and edit files and run commands here. Declining closes this session.
          </div>
          <div className="row wrap native-trust-actions">
            <button
              type="button"
              className="btn"
              disabled={disabled}
              onClick={() => void answer({ option: trust.exit })}
            >
              {selected === trust.exit ? 'Closing…' : 'Don’t trust'}
            </button>
            <button
              type="button"
              className="btn pri"
              disabled={disabled}
              onClick={() => void answer({ option: trust.trust })}
            >
              {selected === trust.trust ? 'Waiting for Claude…' : 'Trust folder'}
            </button>
          </div>
        </div>
      </section>
    );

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
  context,
  hasOptions,
  answer,
  disabled,
}: {
  context: string;
  hasOptions: boolean;
  answer: (action: DialogAction) => void;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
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
            disabled={disabled}
            onClick={() => answer({ key })}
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
          onChange={(e) => setText(e.target.value)}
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
