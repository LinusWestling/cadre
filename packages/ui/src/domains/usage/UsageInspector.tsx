import { PROVIDERS, type ProviderId, type SessionUsage } from '@aieditor/shared';
import { type CSSProperties, type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { IconButton } from '../../design/controls.tsx';
import { useEscape } from '../../design/hooks/useEscape.ts';
import { useFocusReturn } from '../../design/hooks/useFocusReturn.ts';
import { useNow } from '../../design/hooks/useNow.ts';
import { Avatar, Icon } from '../../design/Icon.tsx';
import { Disclosure } from '../../design/layout.tsx';
import { Modal } from '../../design/Modal.tsx';
import { overlays } from '../../state/overlays.ts';
import { fmtAgo, fmtTokens, orderWindows, quotaReadingLabel, roundPct } from './format.ts';
import { atPlanLimit, CONTEXT_WARN_PCT, contextReading, inspectorRows } from './inspector.ts';
import type { InstalledUsageRow, PlanProgress } from './logic.ts';
import { type CacheInfo, fmtCache, fmtResetLong, fmtTtl, meterTone, windowShort } from './statusbar.ts';
import { UsageRing } from './stripParts.tsx';
import { backendName, loginLine, UsagePlan, UsageSpend } from './UsagePanel.tsx';

export function UsageInspector({
  id,
  open,
  wide,
  overlayHost,
  onClose,
  provider,
  rows,
  session,
  plan,
  cache,
  warnPct,
  refreshing,
  onRefresh,
  onHandoff,
  warning,
  onCompact,
}: {
  warning?: ReactNode;
  id: string;
  open: boolean;
  wide: boolean;
  overlayHost: RefObject<HTMLDivElement | null>;
  onClose: () => void;
  provider: ProviderId;
  rows: InstalledUsageRow[];
  session: SessionUsage | undefined;
  plan: PlanProgress | undefined;
  cache: CacheInfo | null;
  warnPct: number;
  refreshing: boolean;
  onRefresh: () => void;
  onHandoff: (() => void) | undefined;
  onCompact: (() => void) | undefined;
}) {
  const close = useRef<HTMLButtonElement>(null);
  const [folded, setFolded] = useState<Set<ProviderId>>(() => new Set());
  const now = useNow(30_000, open);
  useEscape(onClose, open && wide);
  useFocusReturn(open, '.usage-inspector');
  useLayoutEffect(() => {
    if (open && wide) close.current?.focus({ preventScroll: true });
  }, [open, wide]);

  if (!open) return null;
  const newest = rows
    .map(({ usage }) => usage?.windowsUpdatedAt)
    .filter(Boolean)
    .sort()
    .at(-1);
  const stale = rows.some((row) => row.usage?.windows.some((window) => window.stale));
  const allFolded = rows.every((row) => folded.has(row.provider));
  const toggle = (id: ProviderId) => {
    setFolded((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  };
  const contents = (
    <>
      <header className="usage-head row">
        <h2 className="grow">Usage</h2>
        <span className="xs t3" role="status">
          {refreshing ? 'Refreshing…' : newest ? `Updated ${fmtAgo(newest, now)}` : 'No readings yet'}
          {stale && !refreshing && <span className="warn-t"> · Stale</span>}
        </span>
        <IconButton icon="refresh" label="Refresh usage" ghost disabled={refreshing} onClick={onRefresh} />
        <IconButton ref={close} icon="x" label="Close usage" ghost onClick={onClose} data-autofocus />
      </header>
      <div className="usage-body stack gap-3">
        {warning}
        {plan && <UsagePlan plan={plan} />}
        <ContextCard context={session?.context} cache={cache} onCompact={onCompact} onHandoff={onHandoff} />
        <section>
          <div className="usage-plans-head row">
            <h3 className="grow">Plan limits</h3>
            {rows.length > 0 && (
              <button
                type="button"
                className="btn sm ghost"
                onClick={() => setFolded(new Set(allFolded ? [] : rows.map((row) => row.provider)))}
              >
                {allFolded ? 'Expand all' : 'Collapse all'}
              </button>
            )}
          </div>
          <div className="stack gap-2">
            {rows.length === 0 && <div className="t3 sm">No installed agents found.</div>}
            {inspectorRows(rows, provider).map((row) => (
              <ProviderCard
                key={row.provider}
                row={row}
                current={row.provider === provider}
                sessionSpend={row.provider === provider ? session?.spend : undefined}
                open={!folded.has(row.provider)}
                onToggle={() => toggle(row.provider)}
                warnPct={warnPct}
                now={now}
              />
            ))}
          </div>
        </section>
      </div>
      <footer className="usage-foot row">
        <span className="t3 xs grow">Warn at {warnPct}% used</span>
        <button
          type="button"
          className="btn sm ghost"
          onClick={() => {
            onClose();
            overlays.openSettings('agents');
          }}
        >
          <Icon name="plus" size="s" />
          Add agent
        </button>
      </footer>
    </>
  );
  if (wide)
    return (
      <aside className="usage-inspector usage-inline" id={id} aria-label="Usage" data-testid="usage-panel">
        {contents}
      </aside>
    );
  return (
    overlayHost.current &&
    createPortal(
      <Modal title="Usage" bare onClose={onClose} className="usage-inspector" testId="usage-overlay">
        <div className="usage-overlay-content" id={id} data-testid="usage-panel">
          {contents}
        </div>
      </Modal>,
      overlayHost.current,
    )
  );
}

function ContextCard({
  context,
  cache,
  onCompact,
  onHandoff,
}: {
  context: SessionUsage['context'];
  cache: CacheInfo | null;
  onCompact: (() => void) | undefined;
  onHandoff: (() => void) | undefined;
}) {
  const { pct, remaining } = contextReading(context);
  const tone = meterTone(pct, CONTEXT_WARN_PCT);
  return (
    <section className="usage-context stack gap-2" data-testid="usage-session-context" data-tone={tone}>
      <div className="usage-context-line row gap-3">
        <div className="usage-gauge" data-tone={tone} aria-hidden="true">
          <UsageRing pct={pct} />
          <b>{pct === null ? '—' : `${roundPct(pct)}%`}</b>
        </div>
        <div className="min0">
          <h3>Session context</h3>
          <div className="t2 sm">
            {context
              ? `${fmtTokens(context.usedTokens)}${context.limitTokens ? ` of ${fmtTokens(context.limitTokens)}` : ''} tokens used`
              : 'No context reading yet'}
          </div>
          {remaining !== null && (
            <div className="usage-remaining xs">{fmtTokens(remaining)} tokens remaining</div>
          )}
          {pct !== null && <span className="usage-sr">{roundPct(pct)}% used</span>}
        </div>
      </div>
      {cache && (
        <p className="usage-cache-note xs" data-cache={cache.state}>
          {cache.state === 'cold'
            ? 'Cold cache · Next send re-reads the context'
            : `Warm cache · Goes cold in ${fmtCache(cache.remainingMs)} (TTL ${fmtTtl(cache.ttlSec)}${cache.estimated ? ', estimate' : ''})`}
        </p>
      )}
      {(onHandoff || onCompact) && (
        <div className="usage-context-actions row gap-2">
          {onHandoff && (
            <button type="button" className="btn sm grow" onClick={onHandoff}>
              <Icon name="hub" size="s" />
              Plan a handoff
            </button>
          )}
          {onCompact && (
            <button type="button" className="btn sm" onClick={onCompact}>
              Compact
            </button>
          )}
        </div>
      )}
    </section>
  );
}

function ProviderCard({
  row,
  current,
  sessionSpend,
  open,
  onToggle,
  warnPct,
  now,
}: {
  row: InstalledUsageRow;
  current: boolean;
  sessionSpend: number | undefined;
  open: boolean;
  onToggle: () => void;
  warnPct: number;
  now: number;
}) {
  const [details, setDetails] = useState(false);
  const { provider, backends, usage } = row;
  const limited = atPlanLimit(usage);
  const windows = orderWindows(usage?.windows ?? []);
  const limitWindow = usage?.limitHit
    ? windows.find((w) => w.id === usage.limitHit?.windowId)
    : windows.find((w) => !w.stale && w.usedPct !== null && w.usedPct >= 100);
  const limitReset = fmtResetLong(usage?.limitHit?.resetsAt ?? limitWindow?.resetsAt, new Date(now));
  const currentBadge = current && <span className="usage-badge current">Current</span>;
  const badge = limited ? (
    <span className="usage-badge limit">Limit hit</span>
  ) : row.urgency === 'sign-in' ? (
    <span className="usage-badge warn">Needs sign-in</span>
  ) : windows.some((w) => !w.stale && w.usedPct !== null && w.usedPct >= warnPct) ? (
    <span className="usage-badge warn">Near limit</span>
  ) : null;
  const summary = windows
    .map(
      (w) =>
        `${w.id === 'monthly' ? 'Mo' : windowShort(w)} ${w.usedPct === null ? '—' : `${roundPct(w.usedPct)}%`}${w.stale ? ' (stale)' : ''}`,
    )
    .join(' · ');
  const spend = usage?.spend && {
    ...usage,
    spend: { ...usage.spend, session: sessionSpend },
  };

  return (
    <section
      className="usage-provider-card"
      data-testid={`usage-card-${provider}`}
      data-current={current || undefined}
      data-urgency={limited ? 'limit' : undefined}
    >
      <Disclosure
        label={
          <span className="usage-provider-label row gap-2">
            <Avatar provider={provider} size="l" />
            <span className="min0">
              <strong>{PROVIDERS[provider].label}</strong>
              {open && backends.length === 1 && <small className="t3">{loginLine(backends[0]!)}</small>}
            </span>
          </span>
        }
        meta={
          <>
            {currentBadge}
            {badge}
            {!open && !limited && summary && <span>{summary}</span>}
          </>
        }
        open={open}
        onToggle={onToggle}
        testId={`usage-fold-${provider}`}
      >
        {backends.length > 1 && (
          <div className="stack t3 xs">
            {backends.map((backend) => (
              <div key={backend.backend}>
                {backendName(backend)} · {loginLine(backend)}
              </div>
            ))}
          </div>
        )}
        {windows.length ? (
          <div className="usage-periods">
            {windows.map((w) => {
              const pct = w.usedPct;
              const reset = fmtResetLong(w.resetsAt, new Date(now));
              const tone = limited && w === limitWindow ? 'bad' : meterTone(pct, warnPct);
              return (
                <div className="usage-period min0" key={w.id} title={quotaReadingLabel(w)}>
                  <div className="usage-period-label row">
                    <span className="t2">{w.label}</span>
                    <b data-tone={tone}>{pct === null ? '—' : `${roundPct(pct)}%`}</b>
                  </div>
                  <span
                    aria-hidden="true"
                    className={`meter ${pct === null ? 'na' : tone}`}
                    data-stale={w.stale || undefined}
                    style={{ '--v': `${Math.min(100, Math.max(0, pct ?? 0))}%` } as CSSProperties}
                  />
                  <div className="t3 xs">
                    {pct === null
                      ? 'Not reported'
                      : w.stale
                        ? 'Stale reading'
                        : reset
                          ? `Resets ${reset}`
                          : 'Reset unavailable'}
                    {pct !== null && w.stale && reset && <div>Resets {reset}</div>}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="t3 sm">{usage?.unavailableReason ?? 'Plan usage unavailable'}</div>
        )}
        {spend &&
          (sessionSpend !== undefined ||
            spend.spend.today !== undefined ||
            spend.spend.month !== undefined) && <UsageSpend u={spend} />}
        {limited && (
          <div className="usage-limit-details">
            <Disclosure label="Limit details" open={details} onToggle={() => setDetails(!details)}>
              {usage?.limitHit?.message && <p className="pre-wrap">{usage.limitHit.message}</p>}
              {limitReset ? `Resets ${limitReset}` : 'Reset time unavailable'}
            </Disclosure>
          </div>
        )}
      </Disclosure>
    </section>
  );
}
