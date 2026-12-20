import type { EditorState, Text, TransactionSpec } from '@codemirror/state';

/* Cut and Paste in the editor's own context menu. Both wait for the clipboard, and the editor stays usable meanwhile. */

/** A selection keeps native clipboard actions when the host supplies no replacement menu. */
export function menuKind(empty: boolean, hasSelectionMenu: boolean) {
  return empty ? 'symbol' : hasSelectionMenu ? 'selection' : 'native';
}

/** The marked text a menu was opened on: the range, and the document it is a range of. */
export interface EditTarget {
  doc: Text;
  from: number;
  to: number;
}

export function editTarget(state: EditorState): EditTarget {
  const { from, to } = state.selection.main;
  return { doc: state.doc, from, to };
}

/**
 * Put `text` in place of the target, wherever the caret is by now, with the caret after it. Null when the
 * document changed since the menu was opened: the range no longer names the same text, so nothing is done.
 */
export function replaceTarget(state: EditorState, target: EditTarget, text: string): TransactionSpec | null {
  if (state.doc !== target.doc) return null;
  const insert = state.toText(text);
  return {
    changes: { from: target.from, to: target.to, insert },
    selection: { anchor: target.from + insert.length },
  };
}

/** Cut: the text is removed only once it is on the clipboard. False when it could not be copied. */
export async function cutText(
  text: string,
  copy: (text: string) => Promise<void>,
  remove: () => void,
): Promise<boolean> {
  try {
    await copy(text);
  } catch {
    return false;
  }
  remove();
  return true;
}
