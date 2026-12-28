import { Modal } from '../../design/Modal.tsx';
import { hint } from '../../state/desktop.ts';

const ROWS: Array<[string, string]> = [
  ['J / K  or  ↓ / ↑', 'Next / previous file'],
  ['S  or  Space', 'Stage or unstage the file, then move to the next'],
  [']  /  [', 'Jump to the next / previous hunk button (Enter stages it)'],
  ['C', 'Write the commit message'],
  [hint('⏎'), 'Commit (in the message box)'],
  ['Esc', 'Leave the message box'],
  ['Shift-click', 'Compare from a second commit'],
  ['X', 'Swap the two commits'],
  ['V', 'Split / unified diff'],
  ['W', 'Wrap long lines'],
  ['E', 'Edit the file / back to the diff'],
  ['F12', 'Go to Definition in the editor'],
  [hint('S'), 'Save (in the editor)'],
  [hint('K'), 'Command palette'],
  ['/', 'Filter the file list'],
  ['→  /  ←', 'In the file tree: open / close a folder, step in / to the parent'],
  ['S  on a folder', 'Stage or unstage everything in the folder'],
  ['?', 'This list'],
];

/** The review tab's keyboard map. */
export function ShortcutsModal({ onClose }: { onClose: () => void }) {
  return (
    <Modal title="Keyboard shortcuts" glyph="cmd" width={480} onClose={onClose} closeButton>
      <div className="stack" data-testid="shortcuts">
        {ROWS.map(([k, d]) => (
          <div key={k} className="row gap-3">
            <span className="kbd review-key">{k}</span>
            <span className="sm t2">{d}</span>
          </div>
        ))}
      </div>
    </Modal>
  );
}
