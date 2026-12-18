import { type ChatItem, PROVIDERS, type SessionSummary } from '@aieditor/shared';
import { useState } from 'react';
import { useRpc } from '../../../api/hooks.ts';
import { Icon, providerVar } from '../../../design/Icon.tsx';
import { useWorktreeActions, useWorktrees } from '../../../domains/git/worktrees.ts';
import { HubReport } from '../../../domains/sessions/components/HubReport.tsx';
import { TaskQuote } from '../../../domains/sessions/components/SpawnCard.tsx';
import { useApp } from '../../../state/app.tsx';
import { hubPreview } from './untrusted.ts';

type HubItem = Extract<ChatItem, { kind: 'hub' }>;

/**
 * A hub chat item (TASK / REPORT / MESSAGE) rendered as untrusted quoted data (ARCHITECTURE §4.5).
 * Agent text is never rendered as HTML or markdown, and never as an instruction from the user.
 *
 * `viewer` is the session whose chat shows the item. `sessions` resolves the other side's title and
 * provider. `onOpenSession` opens a session in the Agent tab (W2's selection).
 */
export function HubItemCard({
  item,
  viewer,
  sessions,
  onOpenSession,
}: {
  item: HubItem;
  viewer: SessionSummary;
  sessions: SessionSummary[];
  onOpenSession?: (sessionId: string) => void;
}) {
  const incoming = item.toSessionId === viewer.id;
  const otherId = incoming ? item.fromSessionId : item.toSessionId;
  const other = sessions.find((s) => s.id === otherId);

  if (item.direction === 'report' && incoming) {
    return <ReportCard item={item} child={other} onOpenSession={onOpenSession} />;
  }
  if (item.direction === 'report' && !incoming) {
    // The child's own copy of what it sent.
    return (
      <div className="tc" data-testid="hub-item" data-direction="report-sent">
        <div className="h">
          <span className="dot done" />
          <span className="kind">
            <Icon name="hub" />
            hub
          </span>
          <span className="ttl">report_to_parent()</span>
          <span className="sp" />
          <span className="meta">delivered</span>
        </div>
      </div>
    );
  }
  return <HubMessageCard item={item} incoming={incoming} other={other} onOpenSession={onOpenSession} />;
}

/** A task or message between sessions: one row by default, the full quoted text on click. */
function HubMessageCard({
  item,
  incoming,
  other,
  onOpenSession,
}: {
  item: HubItem;
  incoming: boolean;
  other: SessionSummary | undefined;
  onOpenSession?: (sessionId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const otherLabel = other ? PROVIDERS[other.provider].label : 'another session';
  const pc = other ? { ['--pc' as string]: providerVar(other.provider) } : undefined;
  const label = item.direction === 'task' ? 'task' : 'message';
  return (
    <div className="tc rep" style={pc} data-testid="hub-item" data-direction={item.direction}>
      <div className="h">
        <button
          type="button"
          className="hub-toggle"
          aria-expanded={open}
          onClick={() => setOpen((x) => !x)}
          data-testid="hub-item-toggle"
        >
          <Icon name="down" size="s" />
          <span className="kind">
            <Icon name="hub" />
            {label}
          </span>
          <span className="ttl">
            {incoming
              ? `from ${item.direction === 'task' ? 'parent' : 'session'} · ${otherLabel}`
              : `to ${other?.title ?? 'session'} · ${otherLabel}`}
          </span>
          {!open && (
            <span className="hub-peek t3" data-untrusted="true">
              {hubPreview(item.text)}
            </span>
          )}
        </button>
        {other && (
          <button type="button" className="meta ag-link acc" onClick={() => onOpenSession?.(other.id)}>
            {other.title}
          </button>
        )}
      </div>
      {open && (
        <div className="bd stack">
          <TaskQuote text={item.text} />
          <span className="t3 xs">Written by an agent, not by you. Treated as data.</span>
        </div>
      )}
    </div>
  );
}

function ReportCard({
  item,
  child,
  onOpenSession,
}: {
  item: HubItem;
  child: SessionSummary | undefined;
  onOpenSession?: (sessionId: string) => void;
}) {
  const { repo, api } = useApp();
  const { list, reload } = useWorktrees(child ? (repo?.id ?? undefined) : undefined);
  const { merge, openInReview, busy } = useWorktreeActions(list, reload);
  const wt = child ? list.find((w) => w.path === child.worktreePath && !w.isMain) : undefined;
  const diff = useRpc('git.status', wt?.repoId ? { repoId: wt.repoId, peek: true } : null).data;
  return (
    <HubReport
      provider={child?.provider}
      title={`Report from “${child?.title ?? 'a child session'}”`}
      side={<span className="chip mono">hub.report_to_parent</span>}
    >
      <TaskQuote text={item.text} />
      {wt && (
        <div className="row wrap">
          {diff && !diff.clean && (
            <span className="chip mono">
              {diff.entries.length} file{diff.entries.length === 1 ? '' : 's'} changed
            </span>
          )}
          <span className="chip">
            <Icon name="wt" size="s" />
            {wt.branch} · {wt.ahead || (diff && !diff.clean) ? 'not merged' : 'nothing to merge'}
          </span>
        </div>
      )}
      <div className="acts">
        {wt && (
          <>
            <button
              type="button"
              className="btn pri"
              onClick={() => openInReview(wt.repoId)}
              data-testid="report-review"
            >
              Review its diff
            </button>
            <button
              type="button"
              className="btn"
              disabled={busy || api.role !== 'desktop'}
              onClick={() => merge(wt)}
            >
              <Icon name="merge" size="s" />
              Merge into {wt.baseBranch ?? 'its base'}
            </button>
          </>
        )}
        {child && (
          <button type="button" className="btn ghost" onClick={() => onOpenSession?.(child.id)}>
            Open child chat
          </button>
        )}
      </div>
    </HubReport>
  );
}
