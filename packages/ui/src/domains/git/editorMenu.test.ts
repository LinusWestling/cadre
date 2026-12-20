import { EditorState } from '@codemirror/state';
import { describe, expect, it, vi } from 'vitest';
import { cutText, editTarget, menuKind, replaceTarget } from './editorMenu.ts';

describe('Paste from the editor menu', () => {
  const opened = EditorState.create({ doc: 'hello world\nsecond', selection: { anchor: 0, head: 5 } });
  const target = editTarget(opened);

  it('replaces the text the menu was opened on, also when the caret moved while the clipboard was read', () => {
    const moved = opened.update({ selection: { anchor: 14 } }).state;
    const spec = replaceTarget(moved, target, 'HEY');
    expect(spec).not.toBeNull();
    const after = moved.update(spec ?? {}).state;
    expect(after.doc.toString()).toBe('HEY world\nsecond');
    expect(after.selection.main.head).toBe(3);
  });

  it('puts the caret after pasted lines, whatever line breaks they came with', () => {
    const spec = replaceTarget(opened, target, 'a\r\nb');
    const after = opened.update(spec ?? {}).state;
    expect(after.doc.toString()).toBe('a\nb world\nsecond');
    expect(after.selection.main.head).toBe(3);
  });

  it('does nothing when the document changed meanwhile', () => {
    const typed = opened.update({ changes: { from: 11, insert: '!' } }).state;
    expect(replaceTarget(typed, target, 'HEY')).toBeNull();
  });
});

describe('Cut from the editor menu', () => {
  it('removes the text after it is on the clipboard', async () => {
    const order: string[] = [];
    const copy = async (text: string) => void order.push(`copy ${text}`);
    expect(await cutText('abc', copy, () => order.push('remove'))).toBe(true);
    expect(order).toEqual(['copy abc', 'remove']);
  });

  it('keeps the text when the clipboard refuses it, or is not there', async () => {
    const remove = vi.fn();
    expect(await cutText('abc', () => Promise.reject(new Error('denied')), remove)).toBe(false);
    const missing = () => {
      throw new TypeError('no clipboard');
    };
    expect(await cutText('abc', missing, remove)).toBe(false);
    expect(remove).not.toHaveBeenCalled();
  });
});

it('preserves the native clipboard menu on selected conflict text even for resolvable names', () => {
  expect(menuKind(false, false)).toBe('native');
  expect(menuKind(false, true)).toBe('selection');
  expect(menuKind(true, false)).toBe('symbol');
  expect(menuKind(true, true)).toBe('symbol');
});
