import type { ChatItem, PermissionRequest, SessionSummary } from '@aieditor/shared';
import { type ReactNode, useId, useMemo, useRef } from 'react';
import { useAction } from '../../api/action.ts';
import { useNow } from '../../design/hooks/useNow.ts';
import { useAgents } from '../agents/data.ts';
import { subsTarget } from '../sessions/lanes.ts';
import { buildTree, subCounts } from '../sessions/list.ts';
import { ActivityView } from './ActivityView.tsx';
import { ChatUsageMeters } from './ChatUsageMeters.tsx';
import { useUsage } from './data.ts';
import { atPlanLimit, sessionReading } from './inspector.ts';
import { installedUsageRows, planProgress } from './logic.ts';
import {
  cacheInfo,
  deriveActivity,
  fmtElapsed,
  orbShape,
  stripActivity,
  turnStart,
  withChildren,
} from './statusbar.ts';
import { UsageInspector } from './UsageInspector.tsx';
import { useUsageWarn } from './UsageWarn.tsx';
import type { useUsageInspector } from './useUsageInspector.ts';
import './inspector.css';

interface Props {
  session: SessionSummary;
  inspector: ReturnType<typeof useUsageInspector>;
  /** The session's transcript: the plan, the running tool and how long the last turn took come from it. */
  items: readonly ChatItem[];
  result?: { outcome: 'Error' | 'Interrupted' | 'Finished'; showChecks: boolean } | null;
  changes: (showChecks: boolean) => ReactNode;
  preview?: ReactNode;
  onApproval?: (() => void) | undefined;
  onResume?: (() => void) | undefined;
  firstResult?: string | false | null;
  /** Pending approvals (any session): this session’s, and sub-agents needing you count. */
  perms?: readonly PermissionRequest[];
  onSelect?: (id: string) => void;
  onLanes?: (id: string) => void;
}

export function UsageStrip({
  session,
  inspector,
  items,
  result,
  changes,
  preview,
  onApproval,
  onResume,
  firstResult,
  perms = [],
  onSelect,
  onLanes,
}: Props) {
  const snap = useUsage();
  const { agents } = useAgents();
  const { open, wide, onOpenChange, overlayHost } = inspector;
  const panelId = useId();
  const usageButton = useRef<HTMLButtonElement>(null);
  const [refresh, refreshing] = useAction(snap.refresh);
  const warn = useUsageWarn();
  const { id, provider, state } = session;

  const usage = snap.usage.find((x) => x.provider === provider);
  const rows = installedUsageRows(agents, snap.usage, warn.pct);
  const reading = sessionReading(usage, id);
  const working = state === 'running' || state === 'starting';
  const now = useNow(working || (open && reading?.cache === 'warm') ? 1000 : 60_000);
  const cache = cacheInfo(reading, now);

  const plan = useMemo(() => planProgress(items), [items]);
  const tree = useMemo(() => buildTree(snap.sessions), [snap.sessions]);
  const subs = useMemo(() => subCounts(tree, id, new Set(perms.map((p) => p.sessionId))), [tree, id, perms]);
  const activity = stripActivity(
    withChildren(
      deriveActivity({
        state,
        items,
        statusLine: session.statusLine,
        plan,
        approval: perms.some((p) => p.sessionId === id),
        limitHit: state === 'paused' && session.usagePause ? session.usagePause : usage?.limitHit,
        filesChanged: 0,
      }),
      subs,
      session.archived ? 0 : session.background,
    ),
    result,
    !!onApproval,
    atPlanLimit(usage),
  );
  const toggle = () => onOpenChange(!open);
  const startedAt = working ? turnStart(items) : undefined;
  const chipTarget = subsTarget(snap.sessions, id, !!onLanes);
  const openSubs = () => {
    if (chipTarget) (chipTarget.opens === 'lane' ? onLanes : onSelect)?.(chipTarget.id);
  };

  return (
    <>
      <UsageInspector
        id={panelId}
        open={open}
        wide={wide}
        overlayHost={overlayHost}
        onClose={() => onOpenChange(false)}
        provider={provider}
        rows={rows}
        session={reading}
        plan={plan}
        cache={cache}
        warn={warn}
        refreshing={refreshing}
        onRefresh={() => void refresh()}
      />
      <div className="sb-wrap usage-chat-strip" data-testid="usage-strip" data-state={activity.kind}>
        <div className="sb" data-tone={activity.kind}>
          <ActivityView
            activity={activity}
            shape={orbShape(activity, items, working ? session.statusLine : undefined)}
            elapsed={startedAt ? fmtElapsed(now - Date.parse(startedAt)) : ''}
            onToggle={toggle}
            firstResult={firstResult}
            action={
              activity.kind === 'approval'
                ? onApproval
                : activity.kind === 'stopped' || activity.kind === 'failed'
                  ? onResume
                  : undefined
            }
            usage={{
              expanded: open,
              controls: open ? panelId : undefined,
              popup: wide ? undefined : 'dialog',
            }}
            subs={
              subs && subs.total > 0
                ? {
                    active: subs.active,
                    total: subs.total,
                    needs: subs.needs,
                    onClick: onSelect ? openSubs : undefined,
                    hint:
                      chipTarget?.opens === 'lane'
                        ? 'Show them in the chat'
                        : chipTarget?.opens === 'transcript'
                          ? 'Open the transcript'
                          : 'Open the sub-session',
                  }
                : undefined
            }
            now={now}
          />
          {changes(activity.kind === 'ready' && !!result?.showChecks)}
          <span className="sp" />
          {preview}
          <ChatUsageMeters
            provider={provider}
            usage={usage}
            context={reading?.context}
            sessionSpend={reading?.spend}
            level={warn.level}
            now={now}
            button={usageButton}
            open={open}
            wide={wide}
            panelId={panelId}
            toggle={toggle}
          />
        </div>
      </div>
    </>
  );
}
