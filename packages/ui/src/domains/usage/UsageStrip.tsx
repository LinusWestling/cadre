import {
  type ChatItem,
  type PermissionRequest,
  PROVIDERS,
  type ProviderId,
  type SessionSummary,
} from '@aieditor/shared';
import { useEffect, useMemo, useState } from 'react';
import { useAction } from '../../api/action.ts';
import { useNow } from '../../design/hooks/useNow.ts';
import { Icon } from '../../design/Icon.tsx';
import { RollingNumber } from '../../design/RollingNumber.tsx';
import { useApp } from '../../state/app.tsx';
import { useAgents } from '../agents/data.ts';
import { isLive } from '../sessions/archive.ts';
import { isSubagent } from '../sessions/lanes.ts';
import { buildTree, subCounts } from '../sessions/list.ts';
import { ActivityView } from './ActivityView.tsx';
import { useUsage } from './data.ts';
import { fmtMoney, fmtReset, fmtTokens, quotaReadingLabel, roundPct } from './format.ts';
import { HandoffConfirm, useHandoff } from './handoff.tsx';
import {
  compactWindows,
  installedUsageRows,
  otherProviderAlert,
  planProgress,
  selectUsageProvider,
  usageWindowText,
} from './logic.ts';
import {
  cacheInfo,
  deriveActivity,
  fmtElapsed,
  fmtIn,
  fmtResetLong,
  meterTone,
  orbShape,
  rereadWarning,
  showsResetInline,
  turnStart,
  windowShort,
  withChildren,
} from './statusbar.ts';
import { CacheMeter, CacheTip, RingMeter, Row, Tip } from './stripParts.tsx';
import { UsagePanel } from './UsagePanel.tsx';

interface Props {
  /** The session whose composer this sits above. */
  sessionId?: string;
  provider?: ProviderId;
  /** The session's transcript: the plan, the running tool and how long the last turn took come from it. */
  items?: readonly ChatItem[];
  /** Files the agent changed, for "Done in 12m · 9 files changed". */
  files?: number;
  /** Pending approvals (any session): the one for this session names the command; sub-agents needing you count. */
  perms?: readonly PermissionRequest[];
  /** Selects a session in the sidebar (the sub-agents chip). */
  onSelect?: (id: string) => void;
  /** Brings the lanes of this sub-agent into view in the chat (the sub-agents chip); without it the chip opens its transcript. */
  onLanes?: (id: string) => void;
}

/**
 * The status bar above the composer: what the agent is doing on the
 * left; on the right the provider's two plan windows, context and (when it is not working) the prompt cache.
 * Hover or focus a meter for exact figures; click the bar for the installed-provider detail list.
 */
export function UsageStrip({
  sessionId,
  provider,
  items = [],
  files = 0,
  perms = [],
  onSelect,
  onLanes,
}: Props) {
  const snap = useUsage();
  const { agents } = useAgents();
  const { api } = useApp();
  const [open, setOpen] = useState(false);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const handoff = useHandoff();
  const [compact] = useAction(async () =>
    sessionId ? api.call('session.prompt', { sessionId, text: '/compact' }) : undefined,
  );
  // The command palette's "Usage: Show every provider".
  useEffect(() => {
    const on = (e: Event) => (e as CustomEvent<{ id: string }>).detail?.id === 'usage.open' && setOpen(true);
    window.addEventListener('app:command', on);
    return () => window.removeEventListener('app:command', on);
  }, []);

  const session: SessionSummary | undefined = snap.sessions.find((s) => s.id === sessionId);
  const prov = selectUsageProvider({ sessionId, provider, sessions: snap.sessions, usage: snap.usage });
  const u = snap.usage.find((x) => x.provider === prov);
  const warnPct = snap.settings?.usageWarnPct ?? 90;
  const installedRows = installedUsageRows(agents, snap.usage, warnPct);
  const otherAlert = otherProviderAlert(installedRows, prov);
  const sess = sessionId ? u?.bySession?.[sessionId] : undefined;
  const ctx = sess?.context ?? u?.context;
  const state = session?.state ?? 'idle';
  const working = state === 'running' || state === 'starting';
  const cacheSrc = sess ?? (u?.cache ? u : undefined);
  const cacheSrcAt = cacheSrc && 'updatedAt' in cacheSrc ? cacheSrc.updatedAt : undefined;
  const cacheRaw = cacheSrc
    ? {
        cache: cacheSrc.cache,
        cacheExpiresAt: cacheSrc.cacheExpiresAt,
        cacheTtlSec: cacheSrc.cacheTtlSec,
        updatedAt: cacheSrcAt,
      }
    : undefined;
  const warmNow = cacheRaw?.cache === 'warm';
  const now = useNow(1000, working || warmNow);
  const cache = useMemo(() => cacheInfo(cacheRaw, now), [cacheRaw, now]);

  const plan = useMemo(() => planProgress(items), [items]);
  const myPerm = perms.find((p) => p.sessionId === sessionId);
  const tree = useMemo(() => buildTree(snap.sessions), [snap.sessions]);
  const subs = useMemo(
    () => (sessionId ? subCounts(tree, sessionId, new Set(perms.map((p) => p.sessionId))) : null),
    [tree, sessionId, perms],
  );
  const own = deriveActivity({
    state,
    items,
    statusLine: session?.statusLine,
    plan,
    approval: myPerm ? { title: myPerm.title, command: myPerm.detail.command } : undefined,
    limitHit: u?.limitHit,
    filesChanged: files,
  });

  const activity = withChildren(own, subs);

  const warn = rereadWarning(cache, ctx);
  const warnKey = sessionId ?? '';
  // A warm cache again (the next message was sent) lifts a dismissal.
  useEffect(() => {
    if (cache?.state === 'warm') setDismissed(null);
  }, [cache?.state]);

  if (!snap.loaded) return null;

  const handoffTarget = installedRows.find(
    (row) =>
      row.provider !== prov &&
      !row.usage?.limitHit &&
      row.backends.some((backend) => backend.login.status === 'signed-in'),
  )?.provider;
  const native = session?.backend === 'claude-native';
  const toggle = () => setOpen((o) => !o);
  const planHandoff = () => sessionId && handoffTarget && handoff.request(sessionId, handoffTarget);

  const windows = compactWindows(u);
  const ctxPct = ctx?.limitTokens ? Math.min(100, (ctx.usedTokens / ctx.limitTokens) * 100) : null;
  const spendOnly = windows.length === 0 && u?.spend;
  const showWarn = warn && dismissed !== warnKey && !working;
  const startedAt = working ? turnStart(items) : undefined;
  const elapsed = startedAt ? fmtElapsed(now - Date.parse(startedAt)) : '';
  const subsOn = subs && subs.total > 0;

  // Working children first; sub-agents have their lanes in the chat, sub-sessions their row in the sidebar.
  const kids = snap.sessions.filter((s) => s.parentId === sessionId && !s.archived);
  const chipTarget = kids.find(isLive) ?? kids.at(-1);
  const openSubs = () => {
    if (!sessionId || !onSelect) return;
    if (!chipTarget) return;
    if (onLanes && isSubagent(chipTarget)) onLanes(chipTarget.id);
    else onSelect(chipTarget.id);
  };

  return (
    <>
      <div
        className="sb-wrap"
        data-testid="usage-strip"
        data-state={activity.kind}
        data-open={open ? '1' : undefined}
      >
        {open && (
          <UsagePanel
            activeProvider={prov}
            sessionId={sessionId}
            onClose={() => setOpen(false)}
            plan={plan}
            cache={cache}
            reread={warn}
            onCompact={native ? () => void compact() : undefined}
            onHandoff={handoffTarget && sessionId ? planHandoff : undefined}
          />
        )}
        {showWarn && warn && (
          <div className="sb-alert" role="alert" data-testid="reread-warning">
            <Icon name="warn" size="s" />
            <span>
              Next message re-reads <b>{fmtTokens(warn.tokens)}</b> tokens
            </span>
            <span className="sp" />
            {native ? (
              <button type="button" className="sb-btn" onClick={() => void compact()}>
                Compact
              </button>
            ) : (
              handoffTarget && (
                <button type="button" className="sb-btn" onClick={planHandoff}>
                  Plan a handoff…
                </button>
              )
            )}
            <button type="button" className="sb-btn g" onClick={() => setDismissed(warnKey)}>
              Dismiss
            </button>
          </div>
        )}
        <div className={`sb${showWarn ? ' attached' : ''}`} data-tone={activity.kind}>
          <ActivityView
            activity={activity}
            shape={orbShape(activity, items, working ? session?.statusLine : undefined)}
            elapsed={elapsed}
            onToggle={toggle}
            subs={
              subsOn && subs
                ? {
                    active: subs.active,
                    total: subs.total,
                    needs: subs.needs,
                    onClick: onSelect ? openSubs : undefined,
                    hint:
                      chipTarget && isSubagent(chipTarget)
                        ? onLanes
                          ? 'Show them in the chat'
                          : 'Open the transcript'
                        : 'Open the sub-session',
                  }
                : undefined
            }
            onSwitch={handoffTarget && sessionId ? planHandoff : undefined}
            now={now}
          />
          <div className="sb-meters" data-slot={working && cache ? cache.state : undefined}>
            {windows.length > 0 && (
              <div className="sb-grp" data-testid="usage-rate">
                {windows.map((w) => {
                  const pct = w.usedPct;
                  const near = showsResetInline(pct, warnPct) || u?.limitHit?.windowId === w.id;
                  return (
                    <RingMeter
                      key={w.id}
                      pct={pct}
                      tone={u?.limitHit?.windowId === w.id ? 'bad' : meterTone(pct, warnPct)}
                      label={windowShort(w)}
                      extra={
                        near
                          ? !w.stale && w.resetsAt
                            ? fmtReset(w.resetsAt)
                            : 'Reset unavailable'
                          : undefined
                      }
                      onClick={toggle}
                      testid={`meter-${w.id}`}
                      aria={`${w.label} limit ${pct === null ? 'unknown' : `${roundPct(pct)}% used`}`}
                    />
                  );
                })}
                <Tip>
                  {windows.map((w, i) => (
                    <div key={w.id}>
                      {i > 0 && <hr />}
                      <Row k={w.label} v={usageWindowText(w)} strong />
                      {w.asOf && <Row k="Reading" v={quotaReadingLabel(w) ?? ''} />}
                      {!w.stale && w.resetsAt ? (
                        <Row
                          k="Resets"
                          v={`${fmtResetLong(w.resetsAt)} · in ${fmtIn(Date.parse(w.resetsAt) - now)}`}
                        />
                      ) : (
                        <Row k="Resets" v="not reported" />
                      )}
                    </div>
                  ))}
                </Tip>
              </div>
            )}
            {spendOnly && u?.spend && (
              <div className="sb-grp">
                <button type="button" className="sb-m" onClick={toggle}>
                  <Icon name="key" size="s" />
                  <span className="sb-v">
                    <RollingNumber
                      value={fmtMoney(
                        u.spend.session ?? u.spend.today ?? u.spend.month ?? 0,
                        u.spend.currency,
                      )}
                    />
                  </span>
                  <span className="sb-k">
                    {u.spend.session !== undefined
                      ? 'session'
                      : u.spend.today !== undefined
                        ? 'today'
                        : 'month'}
                  </span>
                </button>
              </div>
            )}
            {(ctx || cache) && (
              <div className="sb-grp">
                {ctx && (
                  <RingMeter
                    pct={ctxPct ?? 0}
                    tone={meterTone(ctxPct, warnPct)}
                    label="ctx"
                    text={ctxPct === null ? fmtTokens(ctx.usedTokens) : undefined}
                    onClick={toggle}
                    testid="usage-ctx"
                    aria={`Context ${ctxPct === null ? fmtTokens(ctx.usedTokens) : `${roundPct(ctxPct)}% used`}`}
                  />
                )}
                {cache && !working && <CacheMeter cache={cache} onClick={toggle} />}
                <Tip>
                  {ctx && (
                    <>
                      <Row
                        k="Context"
                        v={`${fmtTokens(ctx.usedTokens)}${ctx.limitTokens ? ` / ${fmtTokens(ctx.limitTokens)}` : ''}`}
                        strong
                      />
                      {ctxPct !== null && <Row k="Used" v={`${roundPct(ctxPct)}%`} />}
                    </>
                  )}
                  {ctx && cache && <hr />}
                  {cache && <CacheTip cache={cache} />}
                </Tip>
              </div>
            )}
            {otherAlert && (
              <button
                type="button"
                className="sb-chip sb-other"
                data-tone={otherAlert.urgency}
                onClick={toggle}
                title={`${PROVIDERS[otherAlert.provider].label} is ${otherAlert.urgency === 'limit' ? 'at its limit' : 'over the warning threshold'}`}
                data-testid="other-provider-alert"
              >
                {PROVIDERS[otherAlert.provider].label}{' '}
                <RollingNumber
                  value={otherAlert.highestPct >= 0 ? `${roundPct(otherAlert.highestPct)}%` : 'limit'}
                />
              </button>
            )}
          </div>
          <button
            type="button"
            className="sb-chev"
            aria-expanded={open}
            aria-label={open ? 'Hide usage details' : 'Show usage details'}
            title={open ? 'Hide details' : 'Details'}
            onClick={toggle}
            data-testid="usage-toggle"
          >
            <Icon name={open ? 'cd' : 'cu'} size="s" />
          </button>
        </div>
      </div>
      <HandoffConfirm handoff={handoff} />
    </>
  );
}
