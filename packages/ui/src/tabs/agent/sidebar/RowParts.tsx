import type { PermissionRequest, SessionSummary } from '@aieditor/shared';
import { useState } from 'react';
import { RollingNumber } from '../../../design/RollingNumber.tsx';
import { isLive } from '../../../domains/sessions/archive.ts';
import {
  AnswerFailed,
  usePermissionAnswer,
} from '../../../domains/sessions/components/PermissionButtons.tsx';
import { useSessionActions } from '../../../domains/sessions/data.ts';
import { elapsedShort, formatAgo } from '../../../domains/sessions/list.ts';
import { permissionActions } from '../../../domains/sessions/logic.ts';

type Recent = NonNullable<SessionSummary['recent']>[number];

/** One command under a name: the current one with a timer, earlier ones with their outcome. */
export function RowCommand({
  s,
  c,
  prev,
  now,
}: {
  s: SessionSummary;
  c: Recent;
  prev: boolean;
  now: number;
}) {
  const running = ['running', 'pending', 'awaiting-permission'].includes(c.status);
  const live = running && isLive(s);
  const cls = live ? ' now' : c.status === 'failed' ? ' bad' : c.status === 'completed' ? ' ok' : '';
  return (
    <span className={`sx-cmd${c.mono ? ' mono' : ''}${cls}${prev ? ' prev' : ''}`} title={c.title}>
      <span className="tx">{c.title}</span>
      {live && <span className="el">{elapsedShort(c.at, now)}</span>}
    </span>
  );
}

/** Allow / Deny / Open on a sub-session row that waits for a permission (same option rule as the chat card). */
export function InlineAsk({ ask, onOpen }: { ask: PermissionRequest; onOpen: () => void }) {
  const { answer, sent, failed } = usePermissionAnswer(ask);
  const { allowKey, denyKey } = permissionActions(ask);
  return (
    <span className="sx-ask" data-testid="inline-ask">
      {allowKey && (
        <button
          type="button"
          className="go"
          disabled={!!sent}
          aria-busy={sent?.optionId === allowKey}
          onClick={() => answer(allowKey)}
        >
          {sent?.optionId === allowKey ? 'Allowing…' : 'Allow once'}
        </button>
      )}
      {denyKey && (
        <button
          type="button"
          disabled={!!sent}
          aria-busy={sent?.optionId === denyKey}
          onClick={() => answer(denyKey)}
        >
          {sent?.optionId === denyKey ? 'Denying…' : 'Deny'}
        </button>
      )}
      <button type="button" onClick={onOpen}>
        Open
      </button>
      <AnswerFailed failed={failed} />
    </span>
  );
}

export function RetrySession({ id }: { id: string }) {
  const { retry } = useSessionActions(id);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await retry();
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className="sx-ask">
      <button type="button" className="go" disabled={busy} onClick={() => void run()}>
        {busy ? 'Retrying…' : 'Retry'}
      </button>
    </span>
  );
}

const ICON_OF = { completed: '✓', failed: '✗', cancelled: '–' } as const;

/** A selected sub-session's earlier commands (the latest one is on the row itself). */
export function ChildHistory({
  hist,
  more,
  now,
  onOpen,
}: {
  hist: Recent[];
  more: number;
  now: number;
  onOpen: () => void;
}) {
  return (
    <div className="sx-hist" data-testid="child-history">
      {hist.map((h) => (
        <button
          type="button"
          key={h.id}
          className={h.status === 'failed' ? 'bad' : ''}
          onClick={onOpen}
          title={h.title}
        >
          <span className="mk">{ICON_OF[h.status as keyof typeof ICON_OF] ?? '·'}</span>
          <span className={`c${h.mono ? ' mono' : ''}`}>{h.title}</span>
          <span className="a">{formatAgo(h.at, now)}</span>
        </button>
      ))}
      {more > 0 && (
        <button type="button" className="more" onClick={onOpen}>
          <span className="mk" />
          <span className="c">{more} more · Open chat</span>
        </button>
      )}
    </div>
  );
}

/** "3 finished · Show · Archive" under a parent whose finished children are tucked away. */
export function FinishedFold({
  fin,
  open,
  onToggle,
  onArchive,
}: {
  fin: SessionSummary[];
  open: boolean;
  onToggle: () => void;
  onArchive: () => void;
}) {
  return (
    <div className="sx-fin" data-testid="finished-fold">
      <i className={`sx-dot ${fin.some((c) => c.state === 'error') ? 'bad' : 'done'}`} />
      <span className="n">
        <RollingNumber value={fin.length} /> finished
      </span>
      <span className="sp" />
      <button type="button" aria-expanded={open} data-testid="finished-toggle" onClick={onToggle}>
        {open ? 'Hide' : 'Show'}
      </button>
      <button type="button" data-testid="archive-finished" onClick={onArchive}>
        Archive<span className="vh"> finished ({fin.length})</span>
      </button>
    </div>
  );
}
