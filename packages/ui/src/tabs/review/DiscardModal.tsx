import { Modal } from '../../design/Modal.tsx';

export type DiscardTarget =
  | { kind: 'hunk'; path: string; added: number; removed: number; label: string; hunkId: string }
  | { kind: 'file'; path: string; untracked: boolean }
  | { kind: 'all'; count: number };

/** The one destructive daily action: names what goes and says Git cannot bring it back (cr-discard). */
export function DiscardModal({
  target,
  onCancel,
  onConfirm,
}: {
  target: DiscardTarget;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const title =
    target.kind === 'hunk'
      ? 'Discard this hunk?'
      : target.kind === 'file'
        ? 'Discard changes to this file?'
        : 'Discard all changes?';
  const what =
    target.kind === 'hunk'
      ? `${target.path} · ${[target.added ? `${target.added} added` : '', target.removed ? `${target.removed} removed` : ''].filter(Boolean).join(', ')} line${target.added + target.removed === 1 ? '' : 's'}${target.label ? ` (${target.label})` : ''}`
      : target.kind === 'file'
        ? target.path
        : `${target.count} changed file${target.count === 1 ? '' : 's'}, staged and unstaged, plus untracked files`;
  const why =
    target.kind === 'file' && target.untracked
      ? 'This file was never committed, so it will be deleted and Git can’t bring it back. Undo is available briefly for readable text files only.'
      : target.kind === 'all'
        ? 'These changes were never committed, so Git can’t bring them back.'
        : 'These changes were never committed, so Git can’t bring them back. Undo is available briefly for readable text files only.';
  return (
    <Modal
      title={title}
      glyph="trash"
      danger
      size="s"
      onClose={onCancel}
      footer={
        <>
          <button type="button" className="btn" onClick={onCancel}>
            Cancel
          </button>
          <button
            type="button"
            className="btn danger fillb"
            onClick={onConfirm}
            data-testid="discard-confirm"
          >
            {target.kind === 'hunk'
              ? 'Discard hunk'
              : target.kind === 'file'
                ? 'Discard file'
                : 'Discard everything'}
          </button>
        </>
      }
    >
      <div className="mono sm">{what}</div>
      <div className="t2 sm">{why}</div>
    </Modal>
  );
}
