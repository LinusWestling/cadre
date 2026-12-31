import type { TaskBoard } from '@aieditor/shared';
import { useRef, useState } from 'react';
import { useAction } from '../../api/action.ts';
import { IconButton } from '../../design/controls.tsx';
import { Modal } from '../../design/Modal.tsx';
import { StatusNote } from '../../design/StatusNote.tsx';
import { useApp } from '../../state/app.tsx';
import { reorder } from './board.ts';

export function ColumnsDialog({
  board,
  project,
  close,
}: {
  board: TaskBoard;
  project: string;
  close: () => void;
}) {
  const { api } = useApp();
  const [revision] = useState(board.revision);
  const [rows, set] = useState(() => board.columns.map((c) => ({ ...c, key: c.id })));
  const [note, announce] = useState('');
  const root = useRef<HTMLDivElement>(null);
  const [save, busy] = useAction(async () => {
    await api.call('session.changeBoard', {
      repoId: project,
      change: {
        kind: 'columns',
        boardRevision: revision,
        columns: rows.map((c) => ({ id: c.id || undefined, name: c.name })),
      },
    });
    close();
  });
  const names = rows.map((c) => c.name.trim().toLowerCase());
  const stale = board.revision !== revision;
  const invalid = names.includes('') || new Set(names).size !== names.length;
  const focus = (index: number, selector: string) =>
    requestAnimationFrame(() => {
      const row = root.current?.children[index];
      (row?.querySelector<HTMLButtonElement>(selector) ?? row?.querySelector('input'))?.focus();
    });
  return (
    <Modal
      title="Board columns"
      onClose={() => {
        if (!busy) close();
      }}
      footer={
        <>
          <button type="button" className="btn ghost" onClick={close} disabled={busy}>
            Cancel
          </button>
          <button
            type="button"
            className="btn pri"
            onClick={() => save()}
            disabled={invalid || stale || busy}
          >
            {busy ? 'Saving…' : 'Save columns'}
          </button>
        </>
      }
    >
      <div className="stack gap-3">
        <div className="sm t2">
          Backlog and Done keep their roles when renamed. Move all tasks out before removing a column.
        </div>
        <div ref={root} className="stack gap-2">
          {rows.map((row, i) => {
            const move = (d: -1 | 1) => {
              set(reorder(rows, i, d));
              focus(i + d, `[data-direction="${d}"]:not(:disabled)`);
              announce(`${row.name}, position ${i + 1 + d} of ${rows.length}`);
            };
            return (
              <div key={row.key} className="row gap-1">
                <input
                  className="in min0 grow"
                  aria-label={`Column ${i + 1}`}
                  value={row.name}
                  maxLength={100}
                  disabled={busy}
                  onChange={(e) => set(rows.map((c) => (c === row ? { ...row, name: e.target.value } : c)))}
                />
                <button
                  className="btn"
                  type="button"
                  data-direction="-1"
                  aria-label={`Move ${row.name} up`}
                  disabled={busy || i === 0}
                  onClick={() => move(-1)}
                >
                  ↑
                </button>
                <button
                  className="btn"
                  type="button"
                  data-direction="1"
                  aria-label={`Move ${row.name} down`}
                  disabled={busy || i === rows.length - 1}
                  onClick={() => move(1)}
                >
                  ↓
                </button>
                <IconButton
                  icon="trash"
                  ghost
                  label={`Remove ${row.name}`}
                  disabled={busy || !!row.taskIds.length || ['done', 'backlog'].includes(row.role)}
                  onClick={() => {
                    set(rows.filter((c) => c !== row));
                    focus(Math.min(i, rows.length - 2), 'input');
                  }}
                />
              </div>
            );
          })}
        </div>
        <button
          type="button"
          className="btn ghost"
          disabled={busy}
          onClick={() => {
            set([...rows, { id: '', key: crypto.randomUUID(), role: 'custom', name: '', taskIds: [] }]);
            focus(rows.length, 'input');
          }}
        >
          + Add column
        </button>
        {stale ? (
          <StatusNote tone="warn" title="The board changed. Reopen Columns to try again." />
        ) : invalid ? (
          <StatusNote title="Give each column a unique name." />
        ) : (
          note && <StatusNote title={note} />
        )}
      </div>
    </Modal>
  );
}
