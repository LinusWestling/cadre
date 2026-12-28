import { ensureSyntaxTree, type LanguageSupport, syntaxTree } from '@codemirror/language';
import { EditorState, type Range, StateEffect } from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  EditorView,
  hoverTooltip,
  keymap,
  type Tooltip,
  ViewPlugin,
  type ViewUpdate,
} from '@codemirror/view';
import { latest } from '../../api/latest.ts';
import type { useImportLookup } from './data.ts';
import { type Definition, definitionAt, SYMBOL_LIMIT } from './symbols.ts';

export function reveal(view: EditorView, from: number, to: number) {
  view.dispatch({
    selection: { anchor: from, head: to },
    effects: EditorView.scrollIntoView(from, { y: 'center' }),
  });
  view.focus();
}

const mark = Decoration.mark({ class: 'syn-call' });

type Node = ReturnType<typeof syntaxTree>['topNode'];
function calleeName(call: Node) {
  let callee = call.firstChild;
  if (callee?.name === 'InstantiationExpression') callee = callee.firstChild;
  const name = callee?.name === 'MemberExpression' ? callee.lastChild : callee;
  return name?.name === 'PropertyName' || name?.name === 'VariableName' ? name : undefined;
}

function callDefinition(state: EditorState, from: number) {
  const match = definitionAt(state, from, 1);
  if (!match || (match.definition.from === from && !match.definition.imported)) return;
  if (match.definition.external) return;
  return match.definition;
}

// A standalone state initially parses around 3k characters. A diff has no EditorView to
// finish parsing in the background, so give it a bounded pass and publish that tree.
export function diffSource(source: string, language: LanguageSupport) {
  if (source.length > SYMBOL_LIMIT) return;
  const state = EditorState.create({ doc: source, extensions: language });
  if (!ensureSyntaxTree(state, state.doc.length, 20)) return;
  return state.update({}).state;
}

/** Never use a working-copy offset for a changed or removed line from a different revision. */
export function diffCall(state: EditorState, line: number, text: string, col: number) {
  if (line < 1 || line > state.doc.lines) return;
  const row = state.doc.line(line);
  if (row.text !== text) return;
  const from = row.from + col;
  const node = syntaxTree(state).resolveInner(from, 1);
  if (node.name === 'method' && node.from === from) return definitionAt(state, from, 1)?.definition;
  let call = node.parent;
  if (call?.name === 'MemberExpression') call = call.parent;
  if (call?.name === 'InstantiationExpression') call = call.parent;
  if (call?.name !== 'CallExpression' || calleeName(call)?.from !== from) return;
  return callDefinition(state, from);
}

/** Mark the callee only, never the receiver, arguments or unrelated names in strings. */
export async function callMarks(
  state: EditorState,
  ranges: readonly { from: number; to: number }[],
  lookup?: Pick<Lookup, 'verify'>,
) {
  const tree = syntaxTree(state);
  if (
    state.doc.length > SYMBOL_LIMIT ||
    tree.length !== state.doc.length ||
    !['Script', 'Document'].includes(tree.topNode.name)
  )
    return Decoration.none;
  const marks: Range<Decoration>[] = [];
  const checks: Promise<void>[] = [];
  for (const { from, to } of ranges) {
    tree.iterate({
      from,
      to,
      enter(ref) {
        const name =
          ref.name === 'method' ? ref.node : ref.name === 'CallExpression' ? calleeName(ref.node) : undefined;
        if (!name || name.from >= to || name.to <= from) return;
        const target = callDefinition(state, name.from);
        if (!target) return;
        const range = mark.range(name.from, name.to);
        if (!target.imported) marks.push(range);
        else if (lookup)
          checks.push(
            lookup.verify(target.imported).then((ok) => {
              if (ok) marks.push(range);
            }),
          );
      },
    });
  }
  await Promise.all(checks);
  return Decoration.set(marks, true);
}

type Lookup = ReturnType<typeof useImportLookup>;
export const refreshCalls = StateEffect.define<null>();
const setCalls = StateEffect.define<DecorationSet>();
function calls(lookup: () => Lookup | undefined) {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet = Decoration.none;
      timer?: ReturnType<typeof setTimeout>;
      request = 0;
      constructor(view: EditorView) {
        this.schedule(view);
      }
      schedule(view: EditorView) {
        const request = ++this.request;
        clearTimeout(this.timer);
        // Wait for a pause in typing before rebuilding the symbol index.
        this.timer = setTimeout(async () => {
          const marks = await callMarks(view.state, view.visibleRanges, lookup());
          if (this.request === request) view.dispatch({ effects: setCalls.of(marks) });
        }, 100);
      }
      update(update: ViewUpdate) {
        for (const t of update.transactions)
          for (const e of t.effects) if (e.is(setCalls)) this.decorations = e.value;
        if (update.docChanged) this.decorations = this.decorations.map(update.changes);
        if (
          update.docChanged ||
          update.viewportChanged ||
          syntaxTree(update.state) !== syntaxTree(update.startState) ||
          update.transactions.some((t) => t.effects.some((e) => e.is(refreshCalls)))
        )
          this.schedule(update.view);
      }
      destroy() {
        this.request++;
        clearTimeout(this.timer);
      }
    },
    { decorations: (plugin) => plugin.decorations },
  );
}

function tooltip(pos: number, end: number, definition: Definition, path?: string): Tooltip {
  return {
    pos,
    end,
    above: true,
    create() {
      const dom = document.createElement('div');
      dom.className = 'code-definition';
      const signature = document.createElement('code');
      signature.textContent = definition.signature;
      dom.append(signature);
      if (definition.description) {
        const description = document.createElement('p');
        description.textContent = definition.description;
        dom.append(description);
      }
      const hint = document.createElement('span');
      hint.className = 't3 xs';
      const location = path ? `${path}:${definition.line}` : `Line ${definition.line}`;
      hint.textContent = `${location} · Right-click or F12 to go to definition`;
      dom.append(hint);
      return { dom };
    },
  };
}

export function navigation(jump: (target: Definition) => void, current: () => Lookup | undefined) {
  const hovers = latest();
  return [
    calls(current),
    EditorView.domEventHandlers({ mouseleave: hovers.cancel, contextmenu: hovers.cancel }),
    hoverTooltip(
      async (view, pos, side) => {
        const active = hovers.begin();
        const match = definitionAt(view.state, pos, side);
        if (!match) return null;
        const { from, to, definition } = match;
        const lookup = current();
        if (definition.imported && lookup) {
          const doc = view.state.doc;
          const live = () => active() && view.dom.isConnected && doc === view.state.doc;
          const found = await lookup.resolve(definition.imported, live);
          if (!live()) return null;
          if (found) return tooltip(from, to, found, found.path);
          if (definition.imported.member) return null;
        }
        return tooltip(from, to, definition);
      },
      { hoverTime: 350, hideOnChange: true },
    ),
    keymap.of([
      {
        key: 'F12',
        run(view) {
          const match = definitionAt(view.state, view.state.selection.main.head);
          if (!match) return false;
          jump(match.definition);
          return true;
        },
      },
    ]),
  ];
}
