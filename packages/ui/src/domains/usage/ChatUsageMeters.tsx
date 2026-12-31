import { PROVIDERS, type ProviderId, type ProviderUsage, type SessionUsage } from '@aieditor/shared';
import type { ReactNode, RefObject } from 'react';
import { Avatar } from '../../design/Icon.tsx';
import { RollingNumber } from '../../design/RollingNumber.tsx';
import { fmtMoney, fmtReset, fmtTokens, roundPct } from './format.ts';
import { contextPct, tightestWindow, windowName } from './inspector.ts';
import { type MeterTone, meterTone } from './statusbar.ts';
import { UsageBar } from './usageParts.tsx';

/** The two numbers worth a glance while chatting: this chat's context and the plan window closest to its end. */
export function ChatUsageMeters({
  provider,
  usage,
  context,
  sessionSpend,
  level,
  now,
  button,
  toggle,
  open,
  wide,
  panelId,
}: {
  provider: ProviderId;
  usage: ProviderUsage | undefined;
  context: SessionUsage['context'];
  sessionSpend: number | undefined;
  /** Where the bars turn amber; null when the user wants no warning. */
  level: number | null;
  now: number;
  button: RefObject<HTMLButtonElement | null>;
  toggle: () => void;
  open: boolean;
  wide: boolean;
  panelId: string;
}) {
  const plan = tightestWindow(usage);
  const planTone = meterTone(plan?.usedPct, level);
  const reset = plan && fmtReset(plan.resetsAt, new Date(now));
  // The status beside it already says until when a reported limit pauses the agent.
  const showReset = reset && (planTone === 'warn' || (planTone === 'bad' && !usage?.limitHit?.resetsAt));
  const spend = usage?.spend;
  const amount = plan ? undefined : (sessionSpend ?? spend?.today ?? spend?.month);
  const money = amount === undefined ? '' : fmtMoney(amount, spend?.currency);
  const pct = contextPct(context);
  const summary = [
    context &&
      (pct === null ? `Context ${fmtTokens(context.usedTokens)} tokens` : `Context ${roundPct(pct)}% used`),
    plan &&
      `${PROVIDERS[provider].label} ${plan.label} limit ${roundPct(plan.usedPct ?? 0)}% used${plan.stale ? ' (old reading)' : ''}${reset ? `, resets ${reset}` : ''}`,
    money && `${PROVIDERS[provider].label} ${money}`,
  ]
    .filter(Boolean)
    .join('. ');
  return (
    <button
      ref={button}
      type="button"
      className="usage-meters"
      aria-label={`Usage. ${summary}`}
      aria-expanded={open}
      aria-controls={open ? panelId : undefined}
      aria-haspopup={wide ? undefined : 'dialog'}
      onClick={toggle}
      data-testid="usage-toggle"
    >
      {context && (
        <Meter testId="usage-ctx" tone={meterTone(pct, level)} label="Context" pct={pct}>
          {pct === null && <RollingNumber value={fmtTokens(context.usedTokens)} />}
        </Meter>
      )}
      {plan && (
        <Meter
          testId={`meter-${plan.id}`}
          tone={planTone}
          label={windowName(plan.label)}
          pct={plan.usedPct}
          logo={provider}
          stale={plan.stale}
        >
          {showReset && <small>resets {reset}</small>}
        </Meter>
      )}
      {money && (
        <span className="usage-meter">
          <Avatar provider={provider} size="s" />
          <RollingNumber value={money} />
        </span>
      )}
      {!context && !plan && !money && <span className="usage-meter">Usage</span>}
    </button>
  );
}

function Meter({
  label,
  pct,
  tone,
  logo,
  stale,
  testId,
  children,
}: {
  label: string;
  pct: number | null;
  tone: MeterTone;
  logo?: ProviderId;
  stale?: boolean | undefined;
  testId: string;
  children?: ReactNode;
}) {
  return (
    <span className="usage-meter" data-tone={tone} data-stale={stale || undefined} data-testid={testId}>
      {logo && <Avatar provider={logo} size="s" />}
      <span className="usage-meter-label">{label}</span>
      {pct !== null && (
        <>
          <UsageBar pct={pct} />
          <b>
            <RollingNumber value={`${roundPct(pct)}%`} />
          </b>
        </>
      )}
      {children}
    </span>
  );
}
