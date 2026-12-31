import { describe, expect, it } from 'vitest';
import { noteSummary, saveNote, saveTodo } from './plan.ts';
import { plainText, singleLine } from './text.ts';

const id = '8fb68ba6-ed21-4711-bc60-76ac5f468304';

describe('plainText', () => {
  it.each([
    ['a separator before a newline', 'Kinslope:\u2028\nBillback:', 'Kinslope:\nBillback:'],
    ['a separator after a newline', 'Billback: done\n\u2028Taskie: Done', 'Billback: done\nTaskie: Done'],
    ['separators around a blank line', 'Done\u2028\u2028\n\n2. \u2028return', 'Done\n\n2. \nreturn'],
    ['separators without a newline', 'Phases:\u2028\u2028-', 'Phases:\n\n-'],
    ['paragraph separators', 'a\u2029b', 'a\nb'],
    ['Windows and old Mac newlines', 'a\r\nb\rc', 'a\nb\nc'],
  ])('keeps the intended lines for %s', (_name, raw, text) => {
    expect(plainText(raw)).toBe(text);
    expect(plainText(text)).toBe(text);
  });
  it('leaves intended blank lines, spaces and punctuation alone', () => {
    const text = '  a\n\n\nb  \n\tc ”normal”\n';
    expect(plainText(text)).toBe(text);
  });
});

it('applies the rule to every saved note, and one line to every to-do', () => {
  const item = { id, revision: 0, tags: [] };
  expect(saveNote.parse({ ...item, text: 'a\u2028\nb' }).text).toBe('a\nb');
  expect(saveTodo.parse({ ...item, text: ' a\u2028b\n c ' }).text).toBe('a b c');
  expect(saveTodo.safeParse({ ...item, text: '\u2028' }).success).toBe(false);
  expect(singleLine('a\n\nb')).toBe('a b');
});

it('summarises a note the same way for the daemon and unsaved drafts', () => {
  const note = { id, revision: 1, tags: [], createdAt: 0, updatedAt: 0, archivedAt: null };
  expect(noteSummary({ ...note, text: 'Phases:\u2028\u2028-\n\u20281.' })).toEqual({
    ...note,
    title: 'Phases:',
    preview: '-',
  });
  expect(noteSummary({ ...note, text: ' \n' })).toMatchObject({ title: 'Untitled', preview: '' });
  expect(noteSummary({ ...note, text: 'x'.repeat(200) }).title).toHaveLength(120);
});
