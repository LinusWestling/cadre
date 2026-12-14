import { type Extension, type Range, StateField } from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView, WidgetType } from '@codemirror/view';
import { type LineRole, lineRoles, type Take } from './conflict.ts';

/** Names of the two sides, shown on the buttons and in the marker lines' place. */
export interface ConflictSides {
  ours: string;
  theirs: string;
}

const LINE: Record<LineRole, string> = {
  open: 'cf-ln cf-mark cf-ours-edge',
  ours: 'cf-ln cf-ours',
  'base-mark': 'cf-ln cf-mark',
  base: 'cf-ln cf-base',
  mid: 'cf-ln cf-mark',
  theirs: 'cf-ln cf-theirs',
  close: 'cf-ln cf-mark cf-theirs-edge',
};

/** The row of Keep buttons above one conflict. */
class Actions extends WidgetType {
  readonly block: number;
  readonly sides: ConflictSides;
  readonly onTake: (block: number, take: Take) => void;

  constructor(block: number, sides: ConflictSides, onTake: (block: number, take: Take) => void) {
    super();
    this.block = block;
    this.sides = sides;
    this.onTake = onTake;
  }

  override eq(other: Actions): boolean {
    return other.block === this.block && other.sides.ours === this.sides.ours;
  }

  toDOM(): HTMLElement {
    const row = document.createElement('div');
    row.className = 'cf-acts';
    row.dataset.testid = 'conflict-actions';
    const label = document.createElement('span');
    label.className = 'cf-acts-n';
    label.textContent = `Conflict ${this.block + 1}`;
    row.append(label);
    const button = (take: Take, text: string, cls: string) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `cf-keep ${cls}`;
      b.textContent = text;
      b.dataset.testid = `keep-${take}`;
      // Keep the editor from moving its cursor (and scrolling) on the press; the click, also from the
      // keyboard, does the work.
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', (e) => {
        e.preventDefault();
        this.onTake(this.block, take);
      });
      row.append(b);
    };
    button('ours', `Keep yours (${this.sides.ours})`, 'ours');
    button('theirs', `Keep incoming (${this.sides.theirs})`, 'theirs');
    button('both', 'Keep both', 'both');
    return row;
  }

  override ignoreEvent(): boolean {
    return true;
  }
}

/**
 * Colours for a file with conflict markers: your side, the incoming side and the marker lines each get their
 * own background, and every conflict has its Keep buttons above it. Recomputed when the text changes.
 */
export function conflictMarks(sides: ConflictSides, onTake: (block: number, take: Take) => void): Extension {
  const build = (text: string, lineStart: (n: number) => number): DecorationSet => {
    const marks: Range<Decoration>[] = [];
    for (const [index, { role, block }] of [...lineRoles(text)].sort((a, b) => a[0] - b[0])) {
      const from = lineStart(index + 1);
      if (role === 'open')
        marks.push(
          Decoration.widget({ widget: new Actions(block, sides, onTake), block: true, side: -1 }).range(from),
        );
      marks.push(Decoration.line({ class: LINE[role] }).range(from));
    }
    return Decoration.set(marks, true);
  };
  return StateField.define<DecorationSet>({
    create: (state) => build(state.doc.toString(), (n) => state.doc.line(n).from),
    update: (value, tr) =>
      tr.docChanged ? build(tr.newDoc.toString(), (n) => tr.newDoc.line(n).from) : value,
    provide: (field) => EditorView.decorations.from(field),
  });
}
