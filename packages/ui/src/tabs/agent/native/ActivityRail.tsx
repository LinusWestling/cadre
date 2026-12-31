import {
  type PermissionRequest,
  type SessionSummary,
  sessionChangedFiles,
  type ToolCall,
} from '@aieditor/shared';
import { useState } from 'react';
import { Dot, type DotTone } from '../../../design/Dot.tsx';
import { Icon } from '../../../design/Icon.tsx';
import { ConfirmModal } from '../../../design/Modal.tsx';
import { Pane } from '../../../design/Pane.tsx';
import {
  KindLabel,
  PermissionButtons,
  usePermissionAnswer,
} from '../../../domains/sessions/components/index.ts';
import { useSessionActions } from '../../../domains/sessions/data.ts';
import { isQuestionRequest, stateDot } from '../../../domains/sessions/logic.ts';

/**
 * The native view's right rail: pending approvals (answering Claude's own prompt through the hook), tool calls
 * now and recent, sub-agents and changed files. Read-only apart from approvals and Revert.
 */
export function ActivityRail({
  s,
  tools,
  perms,
  subs,
  wide,
  onSelect,
  onReview,
}: {
  s: SessionSummary;
  tools: ToolCall[];
  perms: PermissionRequest[];
  subs: SessionSummary[];
  wide: boolean;
  onSelect?: ((id: string) => void) | undefined;
  onReview: () => void;
}) {
  const actions = useSessionActions(s.id);
  const [asking, setAsking] = useState(false);
  const now = tools.filter((t) => t.status === 'running' || t.status === 'pending');
  const recent = tools.slice(-40).reverse();
  const files = sessionChangedFiles(tools);
  const lastRevertible = [...tools].reverse().find((t) => t.changes?.some((c) => c.revertible && c.patch));

  return (
    <Pane as="aside" className={`rail native-rail${wide ? ' wide' : ''}`} data-testid="native-rail">
      <div className="ph">
        <span className="cap">Activity</span>
        <span className="sp" />
        <span className="t3 xs">hooks + transcript</span>
      </div>
      <div className="fill">
        <div className="list gap-1">
          {perms
            .filter((p) => !isQuestionRequest(p))
            .map((p) => (
              <ApprovalCard key={p.id} p={p} />
            ))}
          {now.length > 0 && (
            <>
              <div className="cap native-cap">Now</div>
              {now.map((t) => (
                <ToolRow key={t.id} t={t} />
              ))}
            </>
          )}
          <div className="cap native-cap">Tool calls</div>
          {recent.length === 0 ? (
            <div className="t3 xs native-none">Nothing yet. Type in the terminal to start.</div>
          ) : (
            recent.map((t) => <ToolRow key={t.id} t={t} />)
          )}
          {subs.length > 0 && (
            <>
              <div className="cap native-cap">Sub-agents</div>
              {subs.map((c) => (
                <button type="button" key={c.id} className="frow native-btn" onClick={() => onSelect?.(c.id)}>
                  <span className={`dot ${stateDot(c.state)}`} />
                  <span className="nm sm">{c.title}</span>
                  {c.statusLine && <span className="t3 xs ell native-sl">{c.statusLine}</span>}
                </button>
              ))}
            </>
          )}
          {files.length > 0 && (
            <>
              <div className="cap native-cap">Changed files</div>
              {files.map((f) => (
                <button
                  type="button"
                  key={f.path}
                  className="frow native-btn"
                  title="Open in Code review"
                  onClick={onReview}
                >
                  <span className={`gst ${f.added ? 'A' : 'M'}`}>{f.added ? 'A' : 'M'}</span>
                  <span className={`nm mono xs${f.reverted ? ' native-reverted' : ''}`}>{f.path}</span>
                  {f.reverted ? (
                    <span className="t3 xs">reverted</span>
                  ) : (
                    <span className="n">
                      <span className="a">+{f.additions}</span> <span className="d">−{f.deletions}</span>
                    </span>
                  )}
                </button>
              ))}
              <div className="row native-acts">
                <button
                  type="button"
                  className="btn sm ghost"
                  disabled={!lastRevertible}
                  title={
                    lastRevertible
                      ? 'Revert Claude’s last edit'
                      : 'Nothing to revert from here: use Code review'
                  }
                  onClick={() => setAsking(true)}
                >
                  <Icon name="undo" size="s" />
                  Revert
                </button>
                <button type="button" className="btn sm" onClick={onReview}>
                  Review
                </button>
              </div>
            </>
          )}
        </div>
      </div>
      {asking && lastRevertible && (
        <ConfirmModal
          title="Revert Claude’s last edit?"
          glyph="undo"
          body={`Reverts its last edit to ${(lastRevertible.changes ?? []).map((c) => c.path).join(', ')}. Claude is told on its next turn.`}
          confirmLabel="Revert edit"
          onCancel={() => setAsking(false)}
          onConfirm={() => {
            setAsking(false);
            void actions.revertEdit(lastRevertible.id);
          }}
          testId="native-revert-confirm"
        />
      )}
    </Pane>
  );
}

/** A pending approval: the shared permission buttons (plan approval keeps the CLI's wording), no key hints. */
function ApprovalCard({ p }: { p: PermissionRequest }) {
  const state = usePermissionAnswer(p);
  const what = p.detail.command ?? p.detail.url ?? p.detail.paths?.join(', ') ?? p.detail.tool ?? '';
  return (
    <div className="tc ask native-approval" data-testid="native-approval">
      <div className="h">
        <Dot tone="wait" />
        <span className="ttl">{p.title || 'Approval needed'}</span>
        {p.agentId && <span className="t3 xs">sub-agent</span>}
      </div>
      {what && <div className="cmd">{what}</div>}
      <div className="bd stack gap-1">
        <PermissionButtons req={p} state={state} layout="inline" hints={false} />
        <span className="t3 xs">answers Claude’s own prompt</span>
      </div>
    </div>
  );
}

const toolDot = (t: ToolCall): DotTone =>
  t.status === 'awaiting-permission'
    ? 'wait'
    : t.status === 'running' || t.status === 'pending'
      ? 'run'
      : t.status === 'failed'
        ? 'err'
        : 'done';

function ToolRow({ t }: { t: ToolCall }) {
  const ch = t.changes?.[0];
  return (
    <div className="frow native-tool" title={t.title}>
      <Dot tone={toolDot(t)} />
      <KindLabel kind={t.kind} />
      <span className="nm mono xs">{t.title}</span>
      {ch && (
        <span className="n">
          <span className="a">+{ch.additions}</span> <span className="d">−{ch.deletions}</span>
        </span>
      )}
    </div>
  );
}
