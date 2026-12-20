import { EditorView, hoverTooltip, keymap } from '@codemirror/view';
import { type Definition, definitionAt } from './symbols.ts';

export function reveal(view: EditorView, from: number, to: number) {
  view.dispatch({
    selection: { anchor: from, head: to },
    effects: EditorView.scrollIntoView(from, { y: 'center' }),
  });
  view.focus();
}

export function navigation(jump: (target: Definition) => void) {
  return [
    hoverTooltip(
      (view, pos, side) => {
        const match = definitionAt(view.state, pos, side);
        if (!match) return null;
        const { from, to, definition } = match;
        return {
          pos: from,
          end: to,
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
            hint.textContent = `Line ${definition.line} · F12 to go to definition`;
            dom.append(hint);
            return { dom };
          },
        };
      },
      { hoverTime: 400, hideOnChange: true },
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
