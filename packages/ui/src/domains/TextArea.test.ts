import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { cleanField, TextArea } from './TextArea.tsx';

function field(value: string, selectionEnd: number) {
  return {
    value,
    selectionEnd,
    setSelectionRange(_start: number, end: number) {
      this.selectionEnd = end;
    },
  };
}

it('cleans a paste and keeps the caret where it ended', () => {
  const pasted = field('one\u2028\ntwo\u2028three end', 'one\u2028\ntwo\u2028three'.length);
  cleanField(pasted);
  expect(pasted.value).toBe('one\ntwo\nthree end');
  expect(pasted.value.slice(0, pasted.selectionEnd)).toBe('one\ntwo\nthree');
});

it('does not touch the caret of ordinary typing', () => {
  const typed = field('one\ntwo', 2);
  typed.setSelectionRange = () => expect.unreachable();
  cleanField(typed);
  expect(typed.selectionEnd).toBe(2);
});

it('shows older saved text with its intended lines', () => {
  const html = renderToStaticMarkup(createElement(TextArea, { value: 'a\u2028\nb', readOnly: true }));
  expect(html).toContain('>a\nb</textarea>');
});

it('is the only multi-line field', () => {
  const src = join(import.meta.dirname, '..');
  const raw = readdirSync(src, { recursive: true, encoding: 'utf8' })
    .map((file) => file.replaceAll('\\', '/'))
    .filter(
      (file) =>
        file.endsWith('.tsx') && file !== 'domains/TextArea.tsx' && !file.startsWith('features/phone/'),
    )
    .filter((file) => /<textarea\b/.test(readFileSync(join(src, file), 'utf8')));
  expect(raw).toEqual([]);
});
