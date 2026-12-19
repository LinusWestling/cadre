import type { AgentBackendInfo, SessionSummary, SessionTask } from '@aieditor/shared';
import { type ReactNode, type Ref, useEffect, useImperativeHandle, useRef } from 'react';
import { usePref } from '../../../design/hooks/usePref.ts';
import { Icon } from '../../../design/Icon.tsx';
import { ModelControl } from '../../../domains/agents/ModelControl.tsx';
import type { DraftPreset } from '../../../domains/agents/picks.ts';
import { composerButton } from '../../../domains/sessions/composer.ts';
import { isBusy, MODES, type PromptImage, restoreDraft } from '../../../domains/sessions/logic.ts';
import { slashQuery, taskSuggestions } from '../../../domains/sessions/slash.ts';
import { taskStatus, verificationDraft } from '../../../domains/sessions/task.ts';
import { AttachButton, AttachedImages, useAttachments } from '../Attachments.tsx';

/** The message box of a chat: attach, write, send or stop; below it the model and the approval mode. */
export function Composer({
  s,
  controller,
  onTask,
  task,
  info,
  lock,
  limited,
  why,
  onSend,
  onStop,
  onMode,
  onStartNew,
  children,
}: {
  s: SessionSummary;
  task?: SessionTask;
  controller: Ref<{ verify: (text: string) => void }>;
  onTask?: () => void;
  info: AgentBackendInfo | undefined;
  /** Why nothing can be sent to this session. */
  lock: string | undefined;
  limited: boolean;
  /** The user just said no and wants to say why: take the keyboard. */
  why: boolean;
  onSend: (text: string, images: PromptImage[]) => Promise<boolean>;
  onStop: () => void;
  onMode: () => void;
  onStartNew: (preset: DraftPreset) => void;
  /** Next to the model and mode chips. */
  children?: ReactNode;
}) {
  // Stored, so an unsent message survives the reload after an update on the computer.
  const [text, setText] = usePref(`phoneDraft.${s.id}`, '');
  // The box may have been typed into while a send was on its way out (usePref's setter takes a value).
  const typed = useRef(text);
  typed.current = text;
  const att = useAttachments(s.id);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (why) box.current?.focus();
  }, [why]);
  useImperativeHandle(controller, () => ({
    verify: (criterion) => {
      const next = verificationDraft(typed.current, criterion);
      typed.current = next;
      setText(next);
      box.current?.focus();
    },
  }));
  const query = slashQuery(text);
  const suggestions = taskSuggestions(task);
  const busy = isBusy(s.state);
  const off = limited || !!lock;
  const ready = !!text.trim() && !off && !att.reading;

  const send = async () => {
    const t = text.trim();
    if (!t || att.reading) return;
    const images = att.images;
    setText('');
    att.setImages(() => []);
    if (await onSend(t, images)) return;
    setText(restoreDraft(typed.current, t));
    att.setImages((cur) => (cur.length ? cur : images));
  };
  return (
    <div className="pcmp">
      {onTask && !off && query !== null && 'task'.startsWith(query) && (
        <div className="task-suggestions">
          {task && (
            <div className="row">
              <span className="ell grow">{task.title}</span>
              <span className="t2 sm">{taskStatus(task).progress}</span>
            </div>
          )}
          <button
            type="button"
            className="bare"
            onClick={() => {
              setText('/task ');
              box.current?.focus();
            }}
          >
            /task · {suggestions.command}
          </button>
          <button
            type="button"
            className="bare"
            onClick={() => {
              setText('');
              onTask();
            }}
          >
            {suggestions.action}
          </button>
        </div>
      )}
      <AttachedImages att={att} />
      <div className="pcmp-field">
        <AttachButton att={att} disabled={off} />
        <textarea
          ref={box}
          rows={1}
          value={text}
          disabled={off}
          aria-label="Message"
          placeholder={
            lock ??
            (s.state === 'login-needed'
              ? 'Sent once you have logged in…'
              : why
                ? 'Say what it should do instead…'
                : 'Message')
          }
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && busy && !lock) {
              e.preventDefault();
              onStop();
            }
          }}
        />
        {composerButton(busy, text, !lock) === 'stop' ? (
          <button
            type="button"
            className="pround stop"
            onClick={onStop}
            aria-label="Stop"
            data-testid="ph-stop"
          >
            <Icon name="stop" size="l" />
          </button>
        ) : (
          <button
            type="button"
            className={`pround${ready ? ' go' : ''}`}
            disabled={!ready}
            title={lock}
            onClick={() => void send()}
            aria-label="Send"
            data-testid="ph-send"
          >
            <Icon name="send" size="l" />
          </button>
        )}
      </div>
      <div className="pchips">
        <ModelControl s={s} info={info} presentation="sheet" lockedReason={lock} onStartNew={onStartNew} />
        <button
          type="button"
          className={`pchip${s.mode === 'yolo' ? ' yolo' : ''}`}
          aria-label={`Approval mode: ${MODES[s.mode].label}`}
          title={lock}
          disabled={!!lock}
          onClick={onMode}
          data-testid="ph-mode-chip"
        >
          <Icon name={lock ? 'lock' : MODES[s.mode].icon} size="s" />
          {MODES[s.mode].label}
        </button>
        {children}
      </div>
    </div>
  );
}
