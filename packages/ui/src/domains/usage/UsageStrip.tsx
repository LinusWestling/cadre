import type { ChatItem, PermissionRequest, SessionSummary } from '@aieditor/shared';
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useAction } from '../../api/action.ts';
import { useNow } from '../../design/hooks/useNow.ts';
import { useApp } from '../../state/app.tsx';
import { useAgents } from '../agents/data.ts';
import { subsTarget } from '../sessions/lanes.ts';
import { buildTree, subCounts } from '../sessions/list.ts';
import { ActivityView } from './ActivityView.tsx';
import { ChatUsageMeters, ChatUsageWarning } from './ChatUsageMeters.tsx';
import { useUsage } from './data.ts';
import { HandoffConfirm, useHandoff } from './handoff.tsx';
import { atPlanLimit, contextReading, sessionReading, usageWarning } from './inspector.ts';
import { installedUsageRows, planProgress } from './logic.ts';
import {
  cacheInfo,
  deriveActivity,
  fmtElapsed,
  orbShape,
  rereadWarning,
  stripActivity,
  turnStart,
  withChildren,
} from './statusbar.ts';
import { UsageInspector } from './UsageInspector.tsx';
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
  const { api } = useApp();
  const { open, wide, onOpenChange, overlayHost } = inspector;
  const panelId = useId();
  const usageButton = useRef<HTMLButtonElement>(null);
  const [refresh, refreshing] = useAction(snap.refresh);
  const [dismissed, setDismissed] = useState<string>();
  const handoff = useHandoff();
  const { id, provider, backend, state } = session;
  const [compact, compacting] = useAction(() =>
    api.call('session.prompt', { sessionId: id, text: '/compact' }),
  );

  // The command palette's "Usage: Show every provider".
  useEffect(() => {
    const on = (e: Event) =>
      (e as CustomEvent<{ id: string }>).detail?.id === 'usage.open' && onOpenChange(true);
    window.addEventListener('app:command', on);
    return () => window.removeEventListener('app:command', on);
  }, [onOpenChange]);

  const usage = snap.usage.find((x) => x.provider === provider);
  const warnPct = snap.settings?.usageWarnPct ?? 90;
  const rows = installedUsageRows(agents, snap.usage, warnPct);
  const reading = sessionReading(usage, id);
  const context = contextReading(reading?.context);
  const working = state === 'running' || state === 'starting';
  const now = useNow(working || reading?.cache === 'warm' ? 1000 : 60_000);
  const cache = cacheInfo(reading, now);
  const reread = rereadWarning(cache, reading?.context);
  const warning = usageWarning(usage, context, reread, working);
  // Once the condition clears, a later occurrence can warn again.
  useEffect(() => {
    if (!warning) setDismissed(undefined);
  }, [warning]);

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
    warning === 'limit',
  );
  const handoffTarget =
    session.origin !== 'subagent' &&
    rows.find(
      (row) =>
        row.provider !== provider &&
        !atPlanLimit(row.usage) &&
        row.backends.some((agent) => agent.login.status === 'signed-in'),
    )?.provider;
  const planHandoff = handoffTarget
    ? () => {
        if (!wide && open) {
          usageButton.current?.focus();
          onOpenChange(false);
        }
        handoff.request(id, handoffTarget);
      }
    : undefined;
  const compactChat =
    backend === 'claude-native' && session.origin !== 'subagent'
      ? () => {
          if (!compacting) void compact();
        }
      : undefined;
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
        warnPct={warnPct}
        refreshing={refreshing}
        onRefresh={() => void refresh()}
        onHandoff={planHandoff}
        onCompact={compactChat}
        warning={
          warning &&
          (warning !== dismissed || warning === 'limit') && (
            <ChatUsageWarning
              warning={warning}
              provider={provider}
              usage={usage}
              context={context}
              rereadTokens={reread?.tokens}
              onDismiss={() => {
                usageButton.current?.focus();
                setDismissed(warning);
              }}
              onRefresh={() => void refresh(provider)}
              refreshing={refreshing}
              onCompact={compactChat}
              onHandoff={planHandoff}
            />
          )
        }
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
            cache={cache}
            sessionSpend={reading?.spend}
            working={working}
            warnPct={warnPct}
            now={now}
            warning={!!warning && warning !== dismissed && warning !== 'limit'}
            button={usageButton}
            open={open}
            wide={wide}
            panelId={panelId}
            toggle={toggle}
          />
        </div>
      </div>
      <HandoffConfirm handoff={handoff} />
    </>
  );
}
