import type { ProviderId } from '@aieditor/shared';
import { providerVar } from './Icon.tsx';

/**
 * One usage-limit line: label, a bar in the provider's hue (warn from the configured threshold), the
 * percentage and the reset time. `pct: null` shows "unknown · not reported".
 */
export function Meter({
  label,
  pct,
  resetLabel,
  title,
  provider,
  warnAt,
}: {
  label: string;
  pct: number | null;
  resetLabel?: string;
  title?: string | undefined;
  provider: ProviderId;
  warnAt: number;
}) {
  if (pct === null)
    return (
      <div className="mline" title={title}>
        <span>{label}</span>
        <span className="meter na" />
        <b className="t3">unknown</b>
        <span className="rs">not reported</span>
      </div>
    );
  return (
    <div className="mline" title={title}>
      <span>{label}</span>
      <span
        className={`meter ${pct >= warnAt ? 'warn' : 'p'}`}
        style={{ ['--v' as string]: `${pct}%`, ['--pc' as string]: providerVar(provider) }}
      />
      <b>{Math.max(0, Math.round(pct))}%</b>
      <span className="rs">{resetLabel ? `↻ ${resetLabel}` : ''}</span>
    </div>
  );
}
