import type { ChatItem, FileChange, ToolCall } from '@aieditor/shared';
import { useMemo, useState } from 'react';
import { Modal } from '../../design/Modal.tsx';
import type { Origin } from '../../design/motion.ts';
import { orderItems } from '../../domains/sessions/timeline.ts';

export interface Inspection {
  call: ToolCall;
  origin: Origin | null;
}

/** Only show the recorded edits in the turn with this call. Working tree actions stay in Code review. */
export function editContext(raw: ChatItem[], call: ToolCall) {
  const { main: items } = orderItems(raw);
  const at = items.findIndex(
    (i) => i.kind === 'tool' && i.toolCall.id === call.id && i.toolCall.sessionId === call.sessionId,
  );
  let start = at;
  while (start > 0 && items[start]?.kind !== 'user') start--;
  const user = items[start];
  const edits: (FileChange & { key: string; callId: string })[] = [];
  if (at >= 0)
    for (let k = start; k < items.length; k++) {
      const item = items[k];
      if (k > start && item?.kind === 'user') break;
      if (
        item?.kind === 'tool' &&
        item.toolCall.sessionId === call.sessionId &&
        item.toolCall.status === 'completed'
      ) {
        for (const [position, change] of (item.toolCall.changes ?? []).entries())
          if (change.patch)
            edits.push({
              ...change,
              callId: item.toolCall.id,
              key: JSON.stringify([item.toolCall.id, change.path, position]),
            });
      }
    }
  return { prompt: user?.kind === 'user' ? user.text : '', edits };
}

export function InlineReview({
  inspection,
  items,
  rel,
  onReview,
  onClose,
}: {
  inspection: Inspection;
  items: ChatItem[];
  rel: (p: string) => string;
  onReview: (paths: string[]) => void;
  onClose: () => void;
}) {
  const { edits, prompt } = useMemo(() => editContext(items, inspection.call), [items, inspection.call]);
  const [selected, select] = useState(() => edits.find((c) => c.callId === inspection.call.id)?.key);
  const current = edits.find((c) => c.key === selected);
  const lines = current?.patch?.split('\n', 2501) ?? [];
  return (
    <Modal
      title="Recorded edits"
      width={980}
      className="ag-inspect"
      origin={inspection.origin}
      onClose={onClose}
      closeButton
      footer={
        <button
          className="btn pri"
          type="button"
          disabled={!current}
          onClick={() => {
            if (current) {
              onClose();
              onReview([current.path]);
            }
          }}
        >
          Open in review
        </button>
      }
    >
      {current ? (
        <div className="inspect-split">
          <div className="inspect-files">
            {prompt && <blockquote>{prompt}</blockquote>}
            {edits.map((change) => (
              <button
                type="button"
                className="it"
                key={change.key}
                aria-pressed={change === current}
                title={rel(change.path)}
                onClick={() => select(change.key)}
              >
                <span className="ell mono">{rel(change.path)}</span>
                <span className="sp" />
                <span className="add-t">+{change.additions}</span>
                <span className="del-t">−{change.deletions}</span>
                {change.reverted ? ' · reverted' : ''}
              </button>
            ))}
          </div>
          <div className="inspect-patch" key={selected}>
            <b className="sm">{rel(current.path)}</b>
            <pre>
              {lines.slice(0, 2500).map((line, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: lines in this recorded patch
                <span key={i} className={line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : ''}>
                  {line}
                  {'\n'}
                </span>
              ))}
            </pre>
            {lines.length > 2500 && <div className="t2 sm">Showing the first 2,500 lines of this patch.</div>}
          </div>
        </div>
      ) : (
        <p>This edit is no longer available.</p>
      )}
    </Modal>
  );
}
