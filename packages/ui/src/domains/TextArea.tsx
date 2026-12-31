import { plainText } from '@aieditor/shared';
import type { ComponentProps } from 'react';

/** Apply the shared line-break rule to a field, keeping the caret after the same character. */
export function cleanField(
  field: Pick<HTMLTextAreaElement, 'value' | 'selectionEnd' | 'setSelectionRange'>,
): void {
  const text = plainText(field.value);
  if (text === field.value) return;
  const caret = plainText(field.value.slice(0, field.selectionEnd)).length;
  field.value = text;
  field.setSelectionRange(caret, caret);
}

/** Every multi-line field. What it shows and what `onChange` reads have the same lines on every device. */
export function TextArea({
  value,
  onChange,
  ...props
}: Omit<ComponentProps<'textarea'>, 'value' | 'defaultValue'> & { value: string }) {
  return (
    <textarea
      {...props}
      value={plainText(value)}
      onChange={(e) => {
        cleanField(e.currentTarget);
        onChange?.(e);
      }}
    />
  );
}
