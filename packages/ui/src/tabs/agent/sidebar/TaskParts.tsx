import { TASK_LIMITS } from '@aieditor/shared';
import { type KeyboardEvent, type Ref, useRef, useState } from 'react';
import { Icon } from '../../../design/Icon.tsx';
import { TextArea } from '../../../domains/TextArea.tsx';

export function SaveError({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="tl-err sm" role="alert">
      <span className="bad-t">Couldn’t save</span>
      <button type="button" className="ag-link acc" onClick={onRetry}>
        Retry
      </button>
    </div>
  );
}

const entered = (e: KeyboardEvent) => e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing;

/** Enter adds and keeps the focus for the next one. Text that could not be saved comes back. */
export function AddRow({
  label,
  max,
  add,
  inputRef,
}: {
  label: string;
  max: number;
  add: (text: string) => Promise<boolean>;
  inputRef?: Ref<HTMLInputElement>;
}) {
  const [text, setText] = useState('');
  const [failed, setFailed] = useState(false);
  const submit = async () => {
    const value = text.trim();
    if (!value) return;
    setText('');
    setFailed(false);
    if (await add(value)) return;
    setText((typed) => typed || value);
    setFailed(true);
  };
  return (
    <>
      <label className="tl-add">
        <Icon name="plus" size="s" />
        <input
          ref={inputRef}
          value={text}
          placeholder={label}
          aria-label={label}
          maxLength={max}
          data-testid="task-add"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (!entered(e)) return;
            e.preventDefault();
            void submit();
          }}
        />
      </label>
      {failed && <SaveError onRetry={() => void submit()} />}
    </>
  );
}

/** Text that turns into a field when clicked. Enter or leaving it saves, Escape does not. */
export function EditText({
  text,
  label,
  max = TASK_LIMITS.text,
  className,
  disabled,
  onSave,
}: {
  text: string;
  label: string;
  max?: number;
  className: string;
  disabled?: boolean;
  onSave: (text: string) => void;
}) {
  const [draft, setDraft] = useState<string>();
  const refocus = useRef(false);
  const button = (el: HTMLButtonElement | null) => {
    if (el && refocus.current) el.focus({ preventScroll: true });
    refocus.current = false;
  };
  if (draft === undefined)
    return (
      <button
        type="button"
        ref={button}
        className={`bare tl-text ${className}`}
        disabled={disabled}
        onClick={() => setDraft(text)}
      >
        {text}
      </button>
    );
  const close = (save: boolean) => {
    const value = draft.trim();
    setDraft(undefined);
    if (save && value && value !== text) onSave(value);
  };
  return (
    <TextArea
      className={`tl-edit ${className}`}
      rows={1}
      value={draft}
      maxLength={Math.max(max, text.length)}
      aria-label={label}
      // biome-ignore lint/a11y/noAutofocus: the click that opened the field asked for it
      autoFocus
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => close(true)}
      onKeyDown={(e) => {
        if (!entered(e) && e.key !== 'Escape') return;
        if (e.nativeEvent.isComposing) return;
        e.preventDefault();
        e.stopPropagation();
        refocus.current = true;
        close(e.key === 'Enter');
      }}
    />
  );
}
