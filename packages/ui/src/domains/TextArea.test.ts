import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { cleanField, pastePlain, TextArea } from './TextArea.tsx';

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

it.each([
  ['a\u2028\u2029', '\nb', 'a'],
  ['a\n\u2028', 'b', 'a\n'],
  ['a\u2028', '\u2028b', 'a\n'],
])('keeps the caret inside a run of breaks (%j before %j)', (before, after, left) => {
  const pasted = field(before + after, before.length);
  cleanField(pasted);
  expect(pasted.value.slice(0, pasted.selectionEnd)).toBe(left);
});

it('inserts a cleaned paste as one undoable edit, unless the caller took it', () => {
  const event = (text: string, defaultPrevented = false) => ({
    defaultPrevented,
    clipboardData: { getData: () => text } as unknown as DataTransfer,
    preventDefault: vi.fn(),
  });
  const insert = vi.fn(() => true);
  const paste = event('a\u2028\nb');
  pastePlain(paste, insert);
  expect(insert).toHaveBeenCalledWith('a\nb');
  expect(paste.preventDefault).toHaveBeenCalled();
  const refused = event('a\u2028b');
  pastePlain(refused, () => false);
  expect(refused.preventDefault).not.toHaveBeenCalled();
  pastePlain(event('a\nb'), insert);
  pastePlain(event('a\u2028b', true), insert);
  expect(insert).toHaveBeenCalledTimes(1);
});

it('keeps separators in code, where they can be part of a value', () => {
  const value = '{"a":"x\u2028y"}';
  const html = renderToStaticMarkup(createElement(TextArea, { value, code: true, readOnly: true }));
  expect(html).toContain('x\u2028y');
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
    .filter((file) => file.endsWith('.tsx') && file !== 'domains/TextArea.tsx')
    .filter((file) => /<textarea\b/.test(readFileSync(join(src, file), 'utf8')));
  expect(raw).toEqual([]);
});
