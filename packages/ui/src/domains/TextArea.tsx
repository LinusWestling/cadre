import { plainText } from '@aieditor/shared';
import type { ClipboardEvent, ComponentProps } from 'react';

/** Where a caret in `raw` lands in `plainText(raw)`. A run of breaks around it counts as the one run it is. */
export function plainCaret(raw: string, caret: number): number {
  const before = raw.slice(0, caret);
  const run = /[\n\u2028\u2029]*$/.exec(before)?.[0] ?? '';
  const rest = /^[\n\u2028\u2029]*/.exec(raw.slice(caret))?.[0] ?? '';
  const breaks = (run + rest).includes('\n') ? run.replace(/[^\n]/g, '').length : run.length;
  return plainText(before.slice(0, before.length - run.length)).length + breaks;
}

/** Apply the shared line-break rule to a field, keeping the caret after the same character. */
export function cleanField(
  field: Pick<HTMLTextAreaElement, 'value' | 'selectionEnd' | 'setSelectionRange'>,
): void {
  const raw = field.value;
  const text = plainText(raw);
  if (text === raw) return;
  const caret = plainCaret(raw, field.selectionEnd);
  field.value = text;
  field.setSelectionRange(caret, caret);
}

/** Insert a paste already cleaned, as one edit the browser can undo. Otherwise `cleanField` catches it. */
export function pastePlain(
  e: Pick<ClipboardEvent, 'defaultPrevented' | 'clipboardData' | 'preventDefault'>,
  insert = (text: string) => document.execCommand('insertText', false, text),
): void {
  if (e.defaultPrevented) return;
  const raw = e.clipboardData.getData('text/plain');
  if (/[\u2028\u2029]/.test(raw) && insert(plainText(raw))) e.preventDefault();
}

/**
 * Every multi-line field. What it shows and what `onChange` reads have the same lines on every device.
 * `code` keeps commands and JSON exactly as written, where a separator can be part of a value.
 */
export function TextArea({
  value,
  onChange,
  onPaste,
  code = false,
  ...props
}: Omit<ComponentProps<'textarea'>, 'value' | 'defaultValue'> & { value: string; code?: boolean }) {
  return (
    <textarea
      {...props}
      value={code ? value : plainText(value)}
      onPaste={(e) => {
        onPaste?.(e);
        if (!code) pastePlain(e);
      }}
      onChange={(e) => {
        if (!code) cleanField(e.currentTarget);
        onChange?.(e);
      }}
    />
  );
}
