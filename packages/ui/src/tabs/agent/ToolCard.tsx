import type { FileChange, ToolCall } from '@aieditor/shared';
import { type ReactNode, useEffect, useState } from 'react';
import { Icon } from '../../design/Icon.tsx';
import { useFoldMotion } from '../../design/motion.ts';
import { KindLabel } from '../../domains/sessions/components/KindLabel.tsx';
import { toolMeta } from '../../domains/sessions/logic.ts';
import type { Inspection } from './InlineReview.tsx';

// The kind label lives in the sessions domain; re-exported for the old import path.
export { KindLabel };

/** Diff lines of a unified patch for the inline card (ag-chat) and the revert modal (ag-revert). */
export function patchRows(
  patch: string,
  max = 14,
): Array<{ t: ' ' | '+' | '-'; n: number | ''; text: string }> {
  const rows: Array<{ t: ' ' | '+' | '-'; n: number | ''; text: string }> = [];
  let a = 0;
  let b = 0;
  for (const line of patch.split('\n')) {
    const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (m) {
      a = Number(m[1]);
      b = Number(m[2]);
      continue;
    }
    if (line.startsWith('---') || line.startsWith('+++') || !line) continue;
    const t = line[0] as ' ' | '+' | '-';
    if (t === ' ') {
      rows.push({ t, n: b, text: line.slice(1) });
      a++;
      b++;
    } else if (t === '-') {
      rows.push({ t, n: a, text: line.slice(1) });
      a++;
    } else if (t === '+') {
      rows.push({ t, n: b, text: line.slice(1) });
      b++;
    }
  }
  // Keep the changed region visible: drop leading context beyond one line.
  const first = rows.findIndex((r) => r.t !== ' ');
  const start = Math.max(0, first - 1);
  return rows.slice(start, start + max);
}

export function DiffLines({ rows }: { rows: ReturnType<typeof patchRows> }) {
  return (
    <div className="code">
      {rows.map((r, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: static rows of one patch
        <div key={i} className={`ln${r.t === '+' ? ' add' : r.t === '-' ? ' del' : ''}`}>
          <i>{r.n}</i>
          <s>{r.t === '+' ? '+' : r.t === '-' ? '−' : ''}</s>
          <span>{r.text}</span>
        </div>
      ))}
    </div>
  );
}

const dur = (call: ToolCall, nowMs: number) => {
  const start = Date.parse(call.startedAt);
  const end = call.endedAt ? Date.parse(call.endedAt) : nowMs;
  const s = Math.max(0, Math.round((end - start) / 1000));
  return call.endedAt
    ? `${s < 10 ? (Math.max(0, end - start) / 1000).toFixed(1) : s} s`
    : `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};

function useTick(on: boolean) {
  const [n, setN] = useState(Date.now());
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setN(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return n;
}

/** What happened to an edit: only a completed call was applied. */
export function editState(status: ToolCall['status'], reverted: boolean, inWorktree: boolean): string {
  if (reverted) return 'reverted';
  switch (status) {
    case 'awaiting-permission':
      return 'needs your approval';
    case 'pending':
    case 'running':
      return 'applying…';
    case 'failed':
      return 'not applied';
    case 'cancelled':
      return 'cancelled';
    default:
      return inWorktree ? 'applied in worktree' : 'applied';
  }
}

/**
 * One tool call (ag-chat): kind label, title, meta; edits show their diff with hover Revert /
 * Open in review; a running command is the live card with streamed output (ag-output, read-only).
 */
export function ToolCard({
  call,
  inWorktree,
  onRevert,
  onInspect,
  onOpenReview,
  onOpenChild,
  rel = (s) => s,
}: {
  call: ToolCall;
  /** Display rewrite for paths (repo-relative). */
  rel?: (s: string) => string;
  inWorktree: boolean;
  onInspect?: ((i: Inspection) => void) | undefined;
  onRevert?: (call: ToolCall, change: FileChange) => void;
  onOpenReview?: () => void;
  onOpenChild?: (id: string) => void;
}) {
  const live = call.status === 'running' || call.status === 'pending';
  const [expanded, setExpanded] = useState(false);
  const fold = useFoldMotion(!expanded);
  const now = useTick(live);
  const changes = call.changes ?? [];
  let meta: ReactNode;
  let body: ReactNode = null;
  let hov: ReactNode = null;
  const failed = call.status === 'failed' ? <span className="bad-t">failed</span> : null;
  const cancelled = call.status === 'cancelled' ? <span className="t3">cancelled</span> : null;

  if (changes.length) {
    const { add: a, del: d } = toolMeta(call);
    const reverted = changes.length > 0 && changes.every((c) => c.reverted);
    meta = (
      <>
        <span className="add-t">+{a}</span> {d > 0 && <span className="del-t">−{d}</span>} ·{' '}
        {editState(call.status, reverted, inWorktree)}
      </>
    );
    const first = changes[0] as FileChange;
    const revertable = call.status === 'completed' ? changes.find((c) => c.revertible && c.patch) : undefined;
    body = first.patch ? <DiffLines rows={patchRows(first.patch, 10)} /> : null;
    hov = (
      <>
        {onInspect && call.status === 'completed' && changes.some((c) => c.patch) && (
          <button
            type="button"
            className="btn sm ghost"
            onClick={(e) =>
              onInspect({ call, origin: e.detail ? e.currentTarget.getBoundingClientRect() : null })
            }
          >
            Inspect
          </button>
        )}
        {revertable && onRevert && (
          <button type="button" className="btn sm ghost" onClick={() => onRevert(call, revertable)}>
            <Icon name="undo" size="s" />
            Revert
          </button>
        )}
        {onOpenReview && (
          <button type="button" className="btn sm ghost" onClick={onOpenReview}>
            Open in review
          </button>
        )}
      </>
    );
  } else if (call.kind === 'execute' || (call.output && live)) {
    meta = failed ?? cancelled ?? (
      <>
        {dur(call, now)}
        {live && expanded ? ' · read-only' : ''}
      </>
    );
    const out = call.output ?? '';
    const tail = out
      .split('\n')
      .slice(-(expanded ? 400 : live ? 4 : 0))
      .join('\n');
    if (out && (live || expanded)) {
      body = (
        <div className={`out${expanded ? ' ag-out-x' : ''}`}>
          {rel(tail)}
          {live && <b> █</b>}
        </div>
      );
    }
    if (out) {
      hov = (
        <button
          type="button"
          className="btn sm ghost"
          aria-expanded={expanded}
          onClick={(e) => {
            fold.prepare(e);
            setExpanded((x) => !x);
          }}
        >
          {expanded ? 'Collapse' : 'Expand'}
        </button>
      );
    }
  } else {
    const loc = call.locations?.[0];
    meta =
      failed ??
      cancelled ??
      (call.status === 'awaiting-permission' ? (
        <span className="acc">needs you</span>
      ) : loc?.line ? (
        `line ${loc.line}`
      ) : null);
    if (call.childSessionId && onOpenChild) {
      const id = call.childSessionId;
      hov = (
        <button type="button" className="btn sm ghost" onClick={() => onOpenChild(id)}>
          Open transcript
        </button>
      );
    }
  }

  const title = rel(
    call.kind === 'read' || call.kind === 'edit'
      ? (changes[0]?.path ?? call.locations?.[0]?.path ?? call.title)
      : call.title,
  );
  return (
    <div ref={fold.node} className={`tc${live ? ' live' : ''}`} data-testid="tool-card" data-kind={call.kind}>
      <div className="h">
        {live && <span className="dot run" />}
        {call.status === 'awaiting-permission' && <span className="dot wait" />}
        <KindLabel kind={call.kind} />
        <span className="ttl" title={title}>
          {title}
        </span>
        <span className="sp" />
        {hov && <span className="row hov">{hov}</span>}
        <span className="meta">{meta}</span>
      </div>
      {body}
    </div>
  );
}
