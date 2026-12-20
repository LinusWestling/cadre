import type { MethodParams, NativeAttention } from '@aieditor/shared';
import { useEffect, useRef, useState } from 'react';
import { useAction } from '../../../api/action.ts';
import { Icon } from '../../../design/Icon.tsx';
import { Disclosure } from '../../../design/layout.tsx';
import { useApp } from '../../../state/app.tsx';
import { isTrustDialog, trustOption } from '../nativeTrust.ts';

type DialogAction = MethodParams<'native.answer'>['action'];

/** Both views answer the current dialog. Only desktop can also focus the raw terminal. */
export function NativeAsk({
  attention,
  onTerminal,
  onCancelQueued,
  afterChoose,
  inChat = false,
  workingPath,
}: {
  attention: NativeAttention | null;
  /** "Answer in the terminal": focus it, or switch the chat view to it. */
  onTerminal?: () => void;
  onCancelQueued: () => void;
  afterChoose?: () => void;
  /** The queued message is in the chat above: say what happens to it, not what it says. */
  inChat?: boolean;
  workingPath?: string | undefined;
}) {
  const { api, conn } = useApp();
  const desktop = api.role === 'desktop';
  const d = attention?.dialog;
  const trust = !!workingPath && isTrustDialog(d?.title);
  // A new question takes the keyboard when nothing else holds it, so Enter answers with the
  // highlighted option. Never from a draft in the composer or from Claude's own terminal.
  const cur = useRef<HTMLButtonElement>(null);
  const key = d ? `${d.title ?? ''}|${d.options.map((o) => o.label).join('|')}` : '';
  useEffect(() => {
    if (!key) return;
    const a = document.activeElement as HTMLElement | null;
    const idle =
      !a ||
      a === document.body ||
      (a instanceof HTMLTextAreaElement && !a.value && !a.classList.contains('xterm-helper-textarea'));
    if (idle) cur.current?.focus({ preventScroll: true });
  }, [key]);
  const dialogId = d?.reply?.id;
  const [sent, setSent] = useState<string>();
  const [answer, busy] = useAction(async (action: DialogAction) => {
    if (!attention || !dialogId || dialogId === sent) return;
    await api.call('native.answer', { sessionId: attention.sessionId, dialogId, action });
    setSent(dialogId);
    afterChoose?.();
  });
  const disabled = busy || conn !== 'open' || sent === dialogId;
  return (
    <>
      {d && (
        <div className="native-ask" role="alert" data-testid="native-ask">
          <div className="row native-ask-hd">
            <i className="dot wait" aria-hidden="true" />
            <div className="native-ask-txt">
              <div className="b">
                {trust ? 'Claude Code asks whether you trust this folder' : 'Claude is asking you something'}
              </div>
              {trust ? (
                <div className="t2 sm">
                  Claude can read instructions and code in <code>{workingPath}</code>. Trust it only if you
                  recognize this project.
                </div>
              ) : d.title || desktop ? (
                <div className={desktop ? 't2 sm ell' : 't2 sm'}>{d.title ?? 'See its terminal.'}</div>
              ) : null}
            </div>
          </div>
          {(desktop || (d.reply && d.options.length > 0)) && (
            <div className="row native-ask-opts">
              {d.reply &&
                d.options.map((o) => (
                  <button
                    key={o.n}
                    type="button"
                    // The highlight is Claude's cursor, not a recommendation: same weight for every option.
                    ref={desktop && o.selected ? cur : undefined}
                    className={`btn sm${o.selected ? ' native-ask-cur' : ''}`}
                    title={o.selected ? 'Highlighted in Claude’s terminal' : undefined}
                    disabled={disabled}
                    onClick={() => void answer({ option: o.n })}
                  >
                    {trust ? trustOption(o.label) : o.label}
                  </button>
                ))}
              {desktop && (
                <button type="button" className="btn sm ghost" onClick={onTerminal}>
                  <Icon name="term" size="s" />
                  Answer in the terminal
                </button>
              )}
            </div>
          )}
          {!desktop &&
            (d.reply ? (
              <DialogControls
                context={d.reply.context}
                dialogId={d.reply.id}
                hasOptions={d.options.length > 0}
                answer={answer}
                disabled={disabled}
              />
            ) : (
              <div className="t2 sm">Waiting for Claude’s prompt…</div>
            ))}
        </div>
      )}
      {attention?.queued && (
        <div className="banner native-queued" data-testid="native-queued">
          <Icon name="history" size="s" />
          <span className="ell grow">
            {inChat ? (
              d ? (
                'Your task is queued. Answer the question above to start it.'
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
  dialogId,
  hasOptions,
  answer,
  disabled,
}: {
  context: string;
  dialogId: string;
  hasOptions: boolean;
  answer: (action: DialogAction) => void;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState({ id: dialogId, text: '' });
  const text = draft.id === dialogId ? draft.text : '';
  const controls = (
    <div className="ph-dialog">
      <pre className="mono sm m0 pre-wrap">{context}</pre>
      <div className="ph-dialog-keys">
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
          onChange={(e) => setDraft({ id: dialogId, text: e.target.value })}
        />
        <button type="submit" className="btn sm" disabled={disabled || !text}>
          Type
        </button>
      </form>
      <div className="t2 sm">Tap Type to enter text, then Enter to confirm.</div>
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
