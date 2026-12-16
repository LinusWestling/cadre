import {
  type AgentBackendInfo,
  APP_NAME,
  type BackendId,
  PROVIDERS,
  type ProviderId,
  type ProviderUsage,
} from '@aieditor/shared';
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { useAction } from '../../api/action.ts';
import { IconButton } from '../../design/controls.tsx';
import { Dot } from '../../design/Dot.tsx';
import { Avatar, Icon } from '../../design/Icon.tsx';
import { Meter } from '../../design/Meter.tsx';
import { RollingNumber } from '../../design/RollingNumber.tsx';
import { overlays } from '../../state/overlays.ts';
import { useAgents } from '../agents/data.ts';
import { useUsage } from './data.ts';
import {
  fmtAgo,
  fmtMoney,
  fmtResetAt,
  fmtTokens,
  orderWindows,
  quotaReadingLabel,
  roundPct,
} from './format.ts';
import { type InstalledUsageRow, installedUsageRows, type PlanProgress } from './logic.ts';
import { type CacheInfo, fmtCache, fmtTtl } from './statusbar.ts';

const BACKEND_NAMES: Partial<Record<BackendId, string>> = {
  'claude-native': 'Native CLI',
  'claude-acp': 'ACP adapter',
  'antigravity-acp': 'Antigravity',
  'gemini-cli-acp': 'Gemini CLI',
};

function backendName(info: AgentBackendInfo): string {
  return BACKEND_NAMES[info.backend] ?? info.backend.replace(/-acp$/, '');
}

function loginLine(info: AgentBackendInfo): string {
  const { status, plan } = info.login;
  if (status === 'signed-in') return plan ? `Signed in · ${plan}` : 'Signed in';
  if (status === 'expired') return 'Login expired · Needs sign-in';
  if (status === 'signed-out') return 'Needs sign-in';
  return 'Sign-in status unknown';
}

function Spend({ u }: { u: ProviderUsage | undefined }) {
  if (!u?.spend) return null;
  const parts = [
    u.spend.session !== undefined && `${fmtMoney(u.spend.session, u.spend.currency)} this session`,
    u.spend.today !== undefined && `${fmtMoney(u.spend.today, u.spend.currency)} today`,
    u.spend.month !== undefined &&
      `${fmtMoney(u.spend.month, u.spend.currency)}${u.spend.budget ? ` of ${fmtMoney(u.spend.budget, u.spend.currency)}` : ''} this month`,
  ].filter(Boolean);
  return (
    <div className="us-spend xs t2">
      <Icon name="key" size="s" />
      <span>
        <b>API spend</b> · {parts.join(' · ')}
      </span>
    </div>
  );
}

function InstalledProviderRow({ row, warnPct }: { row: InstalledUsageRow; warnPct: number }) {
  const { provider, usage: u, backends } = row;
  return (
    <section className="us-row" data-testid={`usage-card-${provider}`} data-urgency={row.urgency}>
      <div className="us-provider">
        <Avatar provider={provider} />
        <div className="grow min0">
          <div className="row gap-1h">
            <b className="sm">{PROVIDERS[provider].label}</b>
            {row.urgency === 'limit' && <span className="chip bad">Limit hit</span>}
            {row.urgency === 'warning' && <span className="chip warn">Near limit</span>}
            {row.urgency === 'sign-in' && <span className="chip warn">Needs sign-in</span>}
          </div>
          {backends.length === 1 ? (
            <div className="t3 xs">{loginLine(backends[0]!)}</div>
          ) : (
            <div className="us-backends xs t3">
              {backends.map((backend) => (
                <div key={backend.backend}>
                  {backendName(backend)} · {loginLine(backend)}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
      <div className="us-windows">
        {u?.windows.length ? (
          orderWindows(u.windows).map((w) => (
            <Meter
              key={w.id}
              label={w.label}
              pct={w.usedPct}
              title={quotaReadingLabel(w)}
              old={w.stale}
              resetLabel={
                (w.usedPct !== null && fmtResetAt(w.resetsAt)) ||
                (w.usedPct !== null && w.usedPct >= warnPct ? 'Reset unavailable' : '')
              }
              provider={provider}
              warnAt={warnPct}
            />
          ))
        ) : (
          <div className="t3 sm">Plan usage unavailable</div>
        )}
      </div>
      <Spend u={u} />
      {u?.limitHit?.message && <div className="out mono xs t2 pre-wrap">{u.limitHit.message}</div>}
    </section>
  );
}

function SessionContext({
  row,
  sessionId,
  liveCache,
  actions,
}: {
  row: InstalledUsageRow | undefined;
  sessionId: string | undefined;
  liveCache: CacheInfo | null | undefined;
  actions: ReactNode;
}) {
  const u = row?.usage;
  const session = sessionId ? u?.bySession?.[sessionId] : undefined;
  const context = session?.context ?? u?.context;
  const rawCache = session?.cache ?? u?.cache;
  const cache = liveCache === undefined ? rawCache : liveCache?.state;
  if (!context && !cache && !actions) return null;
  return (
    <section className="us-row us-session" data-testid="usage-session-context">
      <b className="sm">This session · Context</b>
      {context && (
        <div className="t2 sm">
          <RollingNumber value={fmtTokens(context.usedTokens)} />
          {context.limitTokens ? (
            <>
              {` of ${fmtTokens(context.limitTokens)} · `}
              <RollingNumber value={`${roundPct((context.usedTokens / context.limitTokens) * 100)}%`} /> used
            </>
          ) : (
            ' tokens used'
          )}
        </div>
      )}
      {cache && (
        <div className="row xs t2">
          <Dot tone={cache === 'warm' ? 'ok' : 'cold'} />
          Cache {cache}
          {liveCache?.state === 'warm' && (
            <span className="t3">
              · goes cold in {fmtCache(liveCache.remainingMs)} (TTL {fmtTtl(liveCache.ttlSec)}
              {liveCache.estimated ? ', estimate' : ''})
            </span>
          )}
          {cache === 'cold' && <span className="t3">· the next turn re-reads the context</span>}
        </div>
      )}
      {actions}
    </section>
  );
}

/** The same installed-provider detail list on desktop and phone. */
export function UsageDetails({
  rows,
  activeProvider,
  sessionId,
  warnPct,
  cache,
  onCompact,
  onHandoff,
  onNavigate,
  footer,
  compactPrimary,
}: {
  rows: InstalledUsageRow[];
  activeProvider: ProviderId;
  sessionId?: string | undefined;
  warnPct: number;
  cache?: CacheInfo | null | undefined;
  onCompact?: (() => void) | undefined;
  onHandoff?: (() => void) | undefined;
  onNavigate?: (() => void) | undefined;
  footer?: ReactNode;
  compactPrimary?: boolean | undefined;
}) {
  const addAgent = () => {
    onNavigate?.();
    overlays.openSettings('agents');
  };
  const actions = (onCompact || onHandoff) && (
    <div className="row us-act">
      {onCompact && (
        <button type="button" className={`btn sm${compactPrimary ? ' pri' : ''}`} onClick={onCompact}>
          Compact
        </button>
      )}
      {onHandoff && (
        <button type="button" className="btn sm ghost" onClick={onHandoff}>
          Plan a handoff…
        </button>
      )}
    </div>
  );
  return (
    <div className="us-list">
      {rows.length === 0 && <div className="t3 sm">No installed agents found.</div>}
      {rows.map((row) => (
        <InstalledProviderRow key={row.provider} row={row} warnPct={warnPct} />
      ))}
      <SessionContext
        row={rows.find((row) => row.provider === activeProvider)}
        sessionId={sessionId}
        liveCache={cache}
        actions={actions}
      />
      {footer}
      <button type="button" className="btn sm ghost us-add" onClick={addAgent}>
        Add agent…
      </button>
    </div>
  );
}

/** Desktop's upward popover; phone renders UsageDetails in its bottom sheet. */
export function UsagePanel({
  activeProvider,
  sessionId,
  onClose,
  plan,
  cache,
  reread,
  onCompact,
  onHandoff,
}: {
  activeProvider: ProviderId;
  sessionId?: string;
  onClose: () => void;
  plan?: PlanProgress | undefined;
  cache?: CacheInfo | null;
  /** The cold-and-big warning is active: Compact is the suggested action. */
  reread?: { tokens: number } | null;
  onCompact?: (() => void) | undefined;
  onHandoff?: (() => void) | undefined;
}) {
  const { usage, settings, refresh } = useUsage();
  const { agents } = useAgents();
  const [reload, busy] = useAction(refresh);
  const warnPct = settings?.usageWarnPct ?? 90;
  const rows = installedUsageRows(agents, usage, warnPct);
  const newest = usage
    .map((u) => u.updatedAt)
    .sort()
    .pop();
  // The panel opens upward from the strip: never taller than the room above it.
  const ref = useRef<HTMLDivElement>(null);
  const [maxH, setMaxH] = useState<number | undefined>();
  useLayoutEffect(() => {
    const fit = () => {
      const parent = ref.current?.parentElement;
      if (parent) setMaxH(Math.max(200, parent.getBoundingClientRect().top - 64));
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, []);
  return (
    <div ref={ref} className="pop us-panel" style={{ maxHeight: maxH }} data-testid="usage-panel">
      <div className="row">
        <b>Plan usage</b>
        <span className="t3 xs">installed agents{newest ? ` · updated ${fmtAgo(newest)}` : ''}</span>
        <span className="sp" />
        <IconButton
          icon="refresh"
          label="Refresh"
          size="s"
          ghost
          disabled={busy}
          onClick={() => void reload()}
        />
        <IconButton icon="cd" label="Close" size="s" ghost onClick={onClose} />
      </div>
      {plan && (
        <div className="sb-plan" data-testid="plan-steps">
          <div className="row xs t3">
            <b className="t2">Plan</b>
            <span>
              <RollingNumber value={`${plan.done}/${plan.total}`} /> done
            </span>
          </div>
          <ol>
            {plan.entries.map((entry, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: plan steps have no ids and are replaced as a whole
              <li key={index} className={entry.status}>
                <span className="mk" aria-hidden="true">
                  {entry.status === 'completed' ? '✓' : entry.status === 'in_progress' ? '›' : '·'}
                </span>
                {entry.status === 'in_progress' ? (entry.activeForm ?? entry.content) : entry.content}
              </li>
            ))}
          </ol>
        </div>
      )}
      <UsageDetails
        rows={rows}
        activeProvider={activeProvider}
        sessionId={sessionId}
        warnPct={warnPct}
        cache={cache}
        onCompact={onCompact}
        compactPrimary={!!reread}
        onHandoff={onHandoff}
        onNavigate={onClose}
        footer={
          <div className="row xs t2">
            Warning at {warnPct}% of any window
            <span className="sp" />
            <span className="t3">
              {APP_NAME} reads these numbers from the CLIs; it never sees your tokens.
            </span>
          </div>
        }
      />
    </div>
  );
}
