import { PROVIDERS, type ProviderId, type ProviderUsage, type SessionUsage } from '@aieditor/shared';
import type { RefObject } from 'react';
import { IconButton } from '../../design/controls.tsx';
import { Icon } from '../../design/Icon.tsx';
import { RollingNumber } from '../../design/RollingNumber.tsx';
import { fmtMoney, fmtReset, fmtTokens, roundPct } from './format.ts';
import { CONTEXT_WARN_PCT, contextReading, type usageWarning } from './inspector.ts';
import { compactWindows } from './logic.ts';
import {
  type CacheInfo,
  fmtCache,
  fmtResetLong,
  meterTone,
  showsResetInline,
  windowShort,
} from './statusbar.ts';
import { ReadingTip, UsageRing } from './stripParts.tsx';

export function ChatUsageMeters({
  provider,
  usage,
  context,
  cache,
  sessionSpend,
  working,
  warnPct,
  now,
  otherLimit,
  button,
  toggle,
  open,
  wide,
  panelId,
}: {
  provider: ProviderId;
  usage: ProviderUsage | undefined;
  context: SessionUsage['context'];
  cache: CacheInfo | null;
  sessionSpend: number | undefined;
  working: boolean;
  warnPct: number;
  now: number;
  otherLimit: ProviderId | undefined;
  button: RefObject<HTMLButtonElement | null>;
  toggle: () => void;
  open: boolean;
  wide: boolean;
  panelId: string;
}) {
  const windows = compactWindows(usage);
  const spend = usage?.spend;
  const spendAmount = spend && (sessionSpend ?? spend.today ?? spend.month);
  const spendLabel =
    sessionSpend !== undefined ? 'This session' : spend?.today !== undefined ? 'Today' : 'This month';
  const { pct } = contextReading(context);
  const quotas = windows.map(
    (w) =>
      `${w.label} ${w.usedPct === null ? 'unknown' : `${roundPct(w.usedPct)}% used`}${w.stale ? ' (stale)' : ''}`,
  );
  const summary = [
    PROVIDERS[provider].label,
    ...quotas,
    context &&
      `Context ${fmtTokens(context.usedTokens)}${context.limitTokens ? ` of ${fmtTokens(context.limitTokens)}` : ''} tokens used`,
    cache &&
      !working &&
      (cache.state === 'warm' ? `Cache warm, goes cold in ${fmtCache(cache.remainingMs)}` : 'Cache cold'),
    windows.length === 0 &&
      spend &&
      spendAmount !== undefined &&
      `${spendLabel} ${fmtMoney(spendAmount, spend.currency)}`,
    windows.length === 0 && spendAmount === undefined && usage?.unavailableReason,
  ]
    .filter(Boolean)
    .join(' · ');
  const known = windows.length > 0 || context || (cache && !working) || spendAmount !== undefined;
  return (
    <div className="usage-metrics row">
      {otherLimit && !open && (
        <button
          type="button"
          className="usage-other-limit"
          onClick={() => {
            button.current?.focus();
            toggle();
          }}
          aria-haspopup={wide ? undefined : 'dialog'}
          aria-expanded={false}
          data-testid="other-provider-alert"
        >
          <Icon name="warn" size="s" />
          {PROVIDERS[otherLimit].label} limit
        </button>
      )}
      <div className="sb-grp">
        <button
          ref={button}
          type="button"
          className="usage-metrics-toggle"
          aria-label={`${open ? 'Hide' : 'Show'} usage details · ${summary}`}
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          aria-haspopup={wide ? undefined : 'dialog'}
          onClick={toggle}
          data-testid="usage-toggle"
        >
          {windows.map((w) => (
            <span
              key={w.id}
              className="usage-metric usage-quota"
              data-testid={`meter-${w.id}`}
              data-stale={w.stale || undefined}
              data-tone={usage?.limitHit?.windowId === w.id ? 'bad' : meterTone(w.usedPct, warnPct)}
            >
              <UsageRing pct={w.usedPct} />
              <span className="usage-metric-label">{w.id === 'monthly' ? 'Mo' : windowShort(w)}</span>
              <RollingNumber value={w.usedPct === null ? '—' : `${roundPct(w.usedPct)}%`} />
              {showsResetInline(w.usedPct, warnPct) && (
                <span className="usage-metric-reset">
                  {fmtReset(w.resetsAt, new Date(now)) || 'Reset unavailable'}
                </span>
              )}
            </span>
          ))}
          {!windows.length && spend && spendAmount !== undefined && (
            <span className="usage-metric">
              <Icon name="key" size="s" />
              <RollingNumber value={fmtMoney(spendAmount, spend.currency)} />
            </span>
          )}
          {context && (
            <span
              className="usage-metric usage-context-metric"
              data-testid="usage-ctx"
              data-tone={meterTone(pct, CONTEXT_WARN_PCT)}
            >
              <UsageRing pct={pct} />
              <span className="usage-metric-label">Context</span>
              <RollingNumber value={pct === null ? fmtTokens(context.usedTokens) : `${roundPct(pct)}%`} />
            </span>
          )}
          {cache && !working && (
            <span
              className="usage-metric usage-cache-metric"
              data-testid="usage-cache"
              data-cache={cache.state}
            >
              <Icon name={cache.state === 'warm' ? 'flame' : 'snow'} size="s" />
              {cache.state === 'warm' && <span>{fmtCache(cache.remainingMs)}</span>}
            </span>
          )}
          {!known && <span>Usage</span>}
          <Icon name="panel" size="s" />
        </button>
        {!open && <ReadingTip windows={windows} context={context} cache={cache} now={now} />}
      </div>
    </div>
  );
}

export function ChatUsageWarning({
  warning,
  provider,
  usage,
  context,
  rereadTokens,
  onDismiss,
  onRefresh,
  refreshing,
  onCompact,
  onHandoff,
}: {
  warning: NonNullable<ReturnType<typeof usageWarning>>;
  provider: ProviderId;
  usage: ProviderUsage | undefined;
  context: ReturnType<typeof contextReading>;
  rereadTokens: number | undefined;
  onDismiss: () => void;
  onRefresh: () => void;
  refreshing: boolean;
  onCompact: (() => void) | undefined;
  onHandoff: (() => void) | undefined;
}) {
  const hit = usage?.limitHit;
  const window = hit
    ? usage?.windows.find((w) => w.id === hit.windowId)
    : usage?.windows.find((w) => !w.stale && w.usedPct !== null && w.usedPct >= 100);
  const reset = fmtResetLong(hit?.resetsAt ?? window?.resetsAt);
  const text =
    warning === 'limit'
      ? `${PROVIDERS[provider].label} ${window ? `${window.label} ` : ''}limit reached${reset ? ` · Resets ${reset}` : ''}`
      : warning === 'context' && context.pct !== null && context.remaining !== null
        ? `Context at ${roundPct(context.pct)}% · ${fmtTokens(context.remaining)} tokens remaining`
        : warning === 'cache' && rereadTokens !== undefined
          ? `Cache expired · Next message re-reads ${fmtTokens(rereadTokens)} tokens`
          : 'Plan readings are stale';
  return (
    <div
      className="usage-warning row"
      data-tone={warning}
      data-testid={warning === 'cache' ? 'reread-warning' : 'usage-warning'}
    >
      <Icon name="warn" />
      <span className="grow" role={warning === 'limit' ? 'alert' : 'status'}>
        {text}
      </span>
      <span className="row gap-1">
        {warning === 'stale' ? (
          <button type="button" className="btn sm" onClick={onRefresh} disabled={refreshing}>
            {refreshing ? 'Refreshing…' : 'Refresh'}
          </button>
        ) : warning !== 'limit' && onCompact ? (
          <button type="button" className="btn sm" onClick={onCompact}>
            Compact
          </button>
        ) : (
          onHandoff && (
            <button type="button" className="btn sm" onClick={onHandoff}>
              Plan a handoff
            </button>
          )
        )}
        {warning !== 'limit' && (
          <IconButton icon="x" label="Dismiss warning" size="s" ghost onClick={onDismiss} />
        )}
      </span>
    </div>
  );
}
