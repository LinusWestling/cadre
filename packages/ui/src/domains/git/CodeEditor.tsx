import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { bracketMatching, indentOnInput, syntaxHighlighting } from '@codemirror/language';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState, type Extension, StateEffect, StateField } from '@codemirror/state';
import {
  closeHoverTooltips,
  drawSelection,
  EditorView,
  GutterMarker,
  gutter,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from '@codemirror/view';
import { useEffect, useRef, useState } from 'react';
import { Menu } from '../../design/Popover.tsx';
import type { useImportLookup } from './data.ts';
import { editTarget, menuKind, replaceTarget } from './editorMenu.ts';
import { fallback } from './fallback.ts';
import type { Destination } from './importDefinition.ts';
import { colours, languageFor } from './languages.ts';
import { navigation, refreshCalls, reveal } from './navigation.ts';
import { type Definition, definitionAt } from './symbols.ts';

const theme = EditorView.theme({
  '&': { height: '100%', backgroundColor: 'transparent', color: 'var(--text)', fontSize: '12px' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--mono)', lineHeight: '20px', overflow: 'auto' },
  '.cm-content': { caretColor: 'var(--ac)', padding: '8px 0' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--ac)' },
  '.cm-gutters': { backgroundColor: 'transparent', color: 'var(--text-3)', border: 'none' },
  '.cm-lineNumbers .cm-gutterElement': { padding: '0 8px 0 12px', minWidth: '40px' },
  '.cm-activeLine': { backgroundColor: 'var(--hover)' },
  '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--text-2)' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, ::selection':
    {
      backgroundColor: 'var(--ac-line)',
    },
  '.cm-selectionMatch': { backgroundColor: 'var(--ac-soft)' },
  '.cm-searchMatch': { backgroundColor: 'var(--warn-soft)', outline: '1px solid var(--warn-line)' },
  '.cm-searchMatch.cm-searchMatch-selected': {
    backgroundColor: 'var(--ac-soft)',
    outline: '1px solid var(--ac-line)',
  },
  '.cm-panels': { backgroundColor: 'var(--pop)', color: 'var(--text)', borderColor: 'var(--line)' },
  '.cm-panels-bottom': { borderTop: '1px solid var(--line)' },
  '.cm-panel.cm-search': { padding: '6px 12px', fontSize: '12px' },
  '.cm-panel.cm-search input, .cm-panel.cm-search button': {
    background: 'var(--sunk)',
    color: 'var(--text)',
    border: '1px solid var(--line-2)',
    borderRadius: '6px',
    padding: '2px 8px',
    margin: '0 4px 0 0',
    fontSize: '12px',
  },
  '.cm-panel.cm-search label': { color: 'var(--text-2)', marginRight: '6px' },
  '.cm-changegutter': { width: '4px', marginRight: '2px' },
  '.cm-change-add': { background: 'var(--add-mk)', width: '3px', height: '100%', borderRadius: '2px' },
  '.cm-change-mod': { background: 'var(--warn)', width: '3px', height: '100%', borderRadius: '2px' },
});

class ChangeMarker extends GutterMarker {
  kind: 'add' | 'mod';
  constructor(kind: 'add' | 'mod') {
    super();
    this.kind = kind;
  }
  override eq(o: ChangeMarker) {
    return o.kind === this.kind;
  }
  override toDOM() {
    const d = document.createElement('div');
    d.className = `cm-change-${this.kind}`;
    return d;
  }
}
const ADD = new ChangeMarker('add');
const MOD = new ChangeMarker('mod');

const setMarks = StateEffect.define<Map<number, 'add' | 'mod'>>();
const marksField = StateField.define<Map<number, 'add' | 'mod'>>({
  create: () => new Map(),
  update(v, tr) {
    for (const e of tr.effects) if (e.is(setMarks)) return e.value;
    return v;
  },
});
const changeGutter = gutter({
  class: 'cm-changegutter',
  lineMarker(view, line) {
    const n = view.state.doc.lineAt(line.from).number;
    const k = view.state.field(marksField).get(n);
    return k === 'add' ? ADD : k === 'mod' ? MOD : null;
  },
  lineMarkerChange: (u) => u.transactions.some((tr) => tr.effects.some((e) => e.is(setMarks))),
  initialSpacer: () => ADD,
});

export interface CursorInfo {
  line: number;
  col: number;
}

/** The marked text when the editor is right-clicked, with the lines it covers. */
export interface EditorSelection {
  goToDefinition?: () => void;
  text: string;
  fromLine: number;
  toLine: number;
  /**
   * Put `text` in place of the text that was marked when the menu opened (cut, paste), also when the caret has
   * moved since. Does nothing once the document changed or the editor is gone. Absent in a read-only editor.
   */
  replace?: (text: string) => void;
}

/**
 * Light editor (D6): CodeMirror 6 with syntax colours, find, undo, and gutter marks for lines changed
 * vs HEAD. No language server. The editor is rebuilt when `docKey` changes; `value` is its initial text.
 */
export function CodeEditor({
  docKey,
  value,
  path,
  readOnly,
  marks,
  scrollToLine,
  initialSelection,
  lookup,
  onImport,
  extensions,
  onChange,
  onSave,
  onCursor,
  onSelectionMenu,
}: {
  docKey: string;
  value: string;
  path: string;
  readOnly?: boolean;
  marks?: Map<number, 'add' | 'mod'>;
  scrollToLine?: number | null;
  initialSelection?: { from: number; name: string };
  lookup?: ReturnType<typeof useImportLookup>;
  onImport?: (target: Destination, live: () => boolean) => void | Promise<void>;
  /** Extra CodeMirror extensions, read when the editor is built (`docKey`). */
  extensions?: Extension[];
  onChange?: (v: string) => void;
  onSave?: () => void;
  onCursor?: (c: CursorInfo) => void;
  /**
   * A right-click with text marked. Call `e.preventDefault()` to show a menu of your own in place of the
   * default one. Unselected symbols with a definition have their own menu.
   */
  onSelectionMenu?: (e: MouseEvent, sel: EditorSelection) => void;
}) {
  const [menu, setMenu] = useState<{ x: number; y: number; run: () => void } | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const cb = useRef({ onChange, onSave, onCursor, onSelectionMenu, lookup, onImport });
  cb.current = { onChange, onSave, onCursor, onSelectionMenu, lookup, onImport };

  // biome-ignore lint/correctness/useExhaustiveDependencies: rebuild only when the document identity changes
  useEffect(() => {
    if (!host.current) return;
    let alive = true;
    const lang = languageFor(path);
    const grammar = new Compartment();
    let request = 0;
    function jump(target: Definition) {
      if (!alive) return;
      const doc = v.state.doc;
      const id = ++request;
      const { lookup, onImport } = cb.current;
      if (target.imported && lookup && onImport) {
        const live = () => alive && id === request && doc === v.state.doc;
        void lookup.resolve(target.imported, live, (to) => onImport(to, live));
      } else reveal(v, target.from, target.to);
    }
    setMenu(null);
    const exts: Extension[] = [
      lineNumbers(),
      changeGutter,
      marksField,
      highlightActiveLine(),
      highlightActiveLineGutter(),
      drawSelection(),
      history(),
      indentOnInput(),
      bracketMatching(),
      highlightSelectionMatches(),
      search({ top: false }),
      grammar.of(lang ? fallback : []),
      syntaxHighlighting(colours),
      navigation(jump, () => cb.current.lookup),
      theme,
      keymap.of([
        {
          key: 'Mod-s',
          preventDefault: true,
          run: () => {
            cb.current.onSave?.();
            return true;
          },
        },
        indentWithTab,
        ...searchKeymap,
        ...historyKeymap,
        ...defaultKeymap,
      ]),
      EditorView.updateListener.of((u) => {
        if (u.docChanged) cb.current.onChange?.(u.state.doc.toString());
        if (u.selectionSet || u.docChanged) {
          const head = u.state.selection.main.head;
          const line = u.state.doc.lineAt(head);
          cb.current.onCursor?.({ line: line.number, col: head - line.from + 1 });
        }
      }),
      EditorView.domEventHandlers({
        contextmenu(e, v) {
          v.dispatch({ effects: closeHoverTooltips });
          const on = cb.current.onSelectionMenu;
          const range = v.state.selection.main;
          const kind = menuKind(range.empty, !!on);
          if (kind === 'native') return false;
          const doc = v.state.doc;
          const pos = v.posAtCoords({ x: e.clientX, y: e.clientY });
          const match = pos === null ? undefined : definitionAt(v.state, pos);
          const goToDefinition = match
            ? () => {
                if (alive && doc === v.state.doc) jump(match.definition);
              }
            : undefined;
          if (kind === 'symbol') {
            if (!goToDefinition) return false;
            e.preventDefault();
            setMenu({ x: e.clientX, y: e.clientY, run: goToDefinition });
            return true;
          }
          const target = editTarget(v.state);
          // A selection that ends at the start of a line stops on the line before.
          const last = doc.lineAt(range.to).from === range.to ? range.to - 1 : range.to;
          on?.(e, {
            goToDefinition,
            text: v.state.sliceDoc(range.from, range.to),
            fromLine: doc.lineAt(range.from).number,
            toLine: doc.lineAt(Math.max(range.from, last)).number,
            ...(readOnly
              ? {}
              : {
                  replace: (text: string) => {
                    const change = alive ? replaceTarget(v.state, target, text) : null;
                    if (!change) return;
                    v.dispatch(change);
                    v.focus();
                  },
                }),
          });
          return e.defaultPrevented;
        },
      }),
      EditorView.editable.of(!readOnly),
      EditorState.readOnly.of(!!readOnly),
      ...(readOnly ? [EditorView.lineWrapping, EditorView.contentAttributes.of({ tabindex: '0' })] : []),
    ];

    if (extensions) exts.push(...extensions);
    const v = new EditorView({ doc: value, extensions: exts, parent: host.current });
    view.current = v;
    if (initialSelection) {
      const { from, name } = initialSelection;
      if (v.state.sliceDoc(from, from + name.length) === name) reveal(v, from, from + name.length);
    }
    // Colour code immediately. Swapping the grammar preserves typing, selection and undo.
    void lang?.load().then(
      (support) => {
        if (alive && support !== fallback) v.dispatch({ effects: grammar.reconfigure(support) });
      },
      () => {}, // The lightweight grammar stays active if a chunk fails to load.
    );
    return () => {
      alive = false;
      v.destroy();
      view.current = null;
    };
  }, [docKey, path, readOnly]);

  useEffect(() => {
    if (lookup) view.current?.dispatch({ effects: refreshCalls.of(null) });
  }, [lookup]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: docKey re-applies marks to a rebuilt editor
  useEffect(() => {
    view.current?.dispatch({ effects: setMarks.of(marks ?? new Map()) });
  }, [marks, docKey]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: docKey re-applies the scroll to a rebuilt editor
  useEffect(() => {
    const v = view.current;
    if (!v || !scrollToLine) return;
    const n = Math.min(Math.max(1, scrollToLine), v.state.doc.lines);
    const pos = v.state.doc.line(n).from;
    v.dispatch({ effects: EditorView.scrollIntoView(pos, { y: 'center' }) });
  }, [scrollToLine, docKey]);

  return (
    <>
      <div ref={host} className="code-host" data-testid="code-editor" />
      {menu && (
        <Menu
          at={menu}
          width={190}
          onClose={() => setMenu(null)}
          items={[{ label: 'Go to Definition', hint: 'F12', run: menu.run }]}
        />
      )}
    </>
  );
}
