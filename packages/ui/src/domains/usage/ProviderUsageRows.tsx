import { PROVIDERS, type ProviderId, type ProviderUsage } from '@aieditor/shared';
import { Avatar } from '../../design/Icon.tsx';
import { Meter } from '../../design/Meter.tsx';
import { fmtResetAt, orderWindows, quotaReadingLabel } from './format.ts';

/** One provider's limits: each reported window as a Meter (session first), its spend, or "unknown". */
export function ProviderLimits({
  provider,
  u,
  warnAt,
}: {
  provider: ProviderId;
  u: ProviderUsage | undefined;
  warnAt: number;
}) {
  if (u?.spend)
    return (
      <div className="mline">
        <span>month</span>
        <span className="meter na" />
        <b>{u.spend.month !== undefined ? `${u.spend.currency}${u.spend.month.toFixed(2)}` : 'n/a'}</b>
        <span className="rs">
          {u.spend.today !== undefined ? `${u.spend.currency}${u.spend.today.toFixed(2)} today` : ''}
        </span>
      </div>
    );
  const ws = u?.available ? orderWindows(u.windows) : [];
  if (!ws.length) return <Meter label="limits" pct={null} provider={provider} warnAt={warnAt} />;
  return (
    <>
      {ws.map((w) => (
        <Meter
          key={w.id}
          label={w.label}
          pct={w.usedPct}
          title={quotaReadingLabel(w)}
          provider={provider}
          warnAt={warnAt}
          resetLabel={fmtResetAt(w.resetsAt)}
        />
      ))}
    </>
  );
}

/** Every provider with its plan and limits (phone profile and session list). Read-only. */
export function ProviderUsageRows({ usage, warnAt }: { usage: ProviderUsage[]; warnAt: number }) {
  return (
    <>
      {(Object.keys(PROVIDERS) as ProviderId[]).map((p) => {
        const u = usage.find((x) => x.provider === p);
        return (
          <div key={p} className="row" style={{ padding: '6px 0', alignItems: 'flex-start' }}>
            <Avatar provider={p} size="l" />
            <div className="grow stack min0" style={{ gap: 3 }}>
              <div className="row">
                <b className="sm">{PROVIDERS[p].label}</b>
                <span className="t3 xs ell">{u?.login.plan ?? ''}</span>
              </div>
              <ProviderLimits provider={p} u={u} warnAt={warnAt} />
            </div>
          </div>
        );
      })}
    </>
  );
}
