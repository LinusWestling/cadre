import { PROVIDERS, type ProviderId, type SessionUsage } from '@aieditor/shared';
import { type CSSProperties, type RefObject, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { IconButton } from '../../design/controls.tsx';
import { useEscape } from '../../design/hooks/useEscape.ts';
import { useFocusReturn } from '../../design/hooks/useFocusReturn.ts';
import { useNow } from '../../design/hooks/useNow.ts';
import { Avatar, Icon } from '../../design/Icon.tsx';
import { Modal } from '../../design/Modal.tsx';
import { overlays } from '../../state/overlays.ts';
import { fmtAgo, fmtTokens, orderWindows, quotaReadingLabel, roundPct } from './format.ts';
import { contextPct, inspectorRows, resetText, spendText, windowName, windowTone } from './inspector.ts';
import type { InstalledUsageRow, PlanProgress } from './logic.ts';
import { type CacheInfo, fmtCache, type MeterTone, meterTone } from './statusbar.ts';
import { UsageWarn, type useUsageWarn } from './UsageWarn.tsx';
import { UsageBar, UsagePlan } from './usageParts.tsx';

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
  warn,
  refreshing,
  onRefresh,
}: {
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
  warn: ReturnType<typeof useUsageWarn>;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const close = useRef<HTMLButtonElement>(null);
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
  const contents = (
    <>
      <header className="usage-head row">
        <h2 className="grow">Usage</h2>
        <IconButton
          icon="refresh"
          label="Refresh usage"
          title={newest ? `Updated ${fmtAgo(newest, now)}` : 'Refresh usage'}
          ghost
          className={refreshing ? 'usage-refreshing' : undefined}
          disabled={refreshing}
          onClick={onRefresh}
        />
        <IconButton ref={close} icon="x" label="Close usage" ghost onClick={onClose} data-autofocus />
      </header>
      <div className="usage-body">
        <div className="usage-grid">
          {warn.enabled && (
            <span className="usage-level" style={{ '--v': warn.pct } as CSSProperties} aria-hidden="true" />
          )}
          {session?.context && <ContextRow context={session.context} cache={cache} level={warn.level} />}
          {plan && <UsagePlan plan={plan} />}
          {inspectorRows(rows, provider).map((row, i) => (
            <AgentRows
              key={row.provider}
              row={row}
              first={i === 0}
              sessionSpend={row.provider === provider ? session?.spend : undefined}
              level={warn.level}
              now={now}
            />
          ))}
        </div>
      </div>
      <footer className="usage-foot row">
        <UsageWarn warn={warn} />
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

/** One reading: what it is, how full, and when it empties. The four columns line up through the whole panel. */
function Line({
  label,
  pct,
  tone,
  rest,
  stale,
  title,
}: {
  label: string;
  pct: number | null;
  tone: MeterTone;
  rest: string;
  stale?: boolean | undefined;
  title?: string | undefined;
}) {
  return (
    <div className="usage-line" data-tone={tone} data-stale={stale || undefined} title={title}>
      <span className="usage-line-label">{label}</span>
      <UsageBar pct={pct} />
      <b>{pct === null ? '—' : `${roundPct(pct)}%`}</b>
      <span className="usage-line-rest">
        {rest}
        {stale && <span className="vh"> {title}</span>}
      </span>
    </div>
  );
}

function ContextRow({
  context,
  cache,
  level,
}: {
  context: NonNullable<SessionUsage['context']>;
  cache: CacheInfo | null;
  level: number | null;
}) {
  const pct = contextPct(context);
  const used = fmtTokens(context.usedTokens);
  return (
    <section className="usage-context" data-testid="usage-session-context">
      <Line
        label="Context"
        pct={pct}
        tone={meterTone(pct, level)}
        rest={context.limitTokens ? `${used} of ${fmtTokens(context.limitTokens)}` : used}
      />
      {cache && (
        <div className="usage-cache" data-cache={cache.state}>
          {cache.state === 'cold' ? 'Cache cold' : `Cache ${fmtCache(cache.remainingMs)}`}
        </div>
      )}
    </section>
  );
}

function AgentRows({
  row,
  first,
  sessionSpend,
  level,
  now,
}: {
  row: InstalledUsageRow;
  first: boolean;
  sessionSpend: number | undefined;
  level: number | null;
  now: number;
}) {
  const { provider, usage, urgency } = row;
  const windows = orderWindows(usage?.windows ?? []);
  const spend = spendText(usage, sessionSpend);
  const date = new Date(now);
  // A limit the CLI named without a window of its own.
  const limit = usage?.limitHit && !windows.some((w) => w.id === usage.limitHit?.windowId) && usage.limitHit;
  return (
    <section className="usage-agent" data-testid={`usage-agent-${provider}`}>
      <h3 className="row">
        <Avatar provider={provider} />
        <span className="grow">{PROVIDERS[provider].label}</span>
        {first && windows.length > 0 && <small>Resets</small>}
      </h3>
      {windows.map((w) => (
        <Line
          key={w.id}
          label={windowName(w.label)}
          pct={w.usedPct}
          tone={windowTone(usage, w, level)}
          rest={resetText(w.resetsAt, date)}
          stale={w.stale}
          title={quotaReadingLabel(w)}
        />
      ))}
      {limit && <Line label="Limit" pct={100} tone="bad" rest={resetText(limit.resetsAt, date)} />}
      {spend && <p className="usage-note">{spend}</p>}
      {!windows.length && !limit && !spend && (
        <p className="usage-note" title={usage?.unavailableReason}>
          {urgency === 'sign-in' ? 'Not signed in' : 'No usage reported'}
        </p>
      )}
    </section>
  );
}
