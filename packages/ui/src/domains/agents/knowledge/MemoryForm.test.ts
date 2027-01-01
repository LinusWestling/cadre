import { createElement, type FormEvent, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { MemoryForm } from './MemoryForm.tsx';

let submit: ((e: FormEvent) => Promise<void>) | undefined;

function Wrapper({ save }: { save: () => Promise<void> }) {
  const form: ReactElement<{ onSubmit: NonNullable<typeof submit> }> = MemoryForm({
    draft: { type: 'feedback', name: 'Test', description: '', body: '' },
    onSave: save,
    onCancel: vi.fn(),
  });
  submit = form.props.onSubmit;
  return form;
}

it('keeps one submit in flight and lets the editor submit again after the save settles', async () => {
  let reply: () => void = () => {};
  const save = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        reply = resolve;
      }),
  );
  renderToStaticMarkup(createElement(Wrapper, { save }));
  expect(submit).toBeTypeOf('function');
  const event = { preventDefault() {} } as FormEvent;
  const first = submit?.(event);
  await submit?.(event);
  expect(save).toHaveBeenCalledTimes(1);
  reply();
  await first;
  const retry = submit?.(event);
  expect(save).toHaveBeenCalledTimes(2);
  reply();
  await retry;
});
