import type { ProviderId } from '@aieditor/shared';
import { providerVar } from './Icon.tsx';
import { RollingNumber } from './RollingNumber.tsx';

/**
 * One usage-limit line: label, a bar in the provider's hue (warn from the configured threshold), the
 * percentage and the reset time. `pct: null` shows "not reported"; `old` dims a reading that is not recent.
 */
export function Meter({
  label,
  pct,
  resetLabel,
  title,
  provider,
  warnAt,
  old = false,
}: {
  label: string;
  pct: number | null;
  resetLabel?: string;
  title?: string | undefined;
  provider: ProviderId;
  warnAt: number;
  old?: boolean | undefined;
}) {
  if (pct === null)
    return (
      <div className="mline" title={title}>
        <span>{label}</span>
        <span className="meter na" />
        <span className="rs missing">not reported</span>
      </div>
    );
  return (
    <div className={`mline${old ? ' old' : ''}`} title={title}>
      <span>{label}</span>
      <span
        className={`meter ${pct >= warnAt ? 'warn' : 'p'}`}
        style={{ ['--v' as string]: `${pct}%`, ['--pc' as string]: providerVar(provider) }}
      />
      <b>
        <RollingNumber value={`${Math.max(0, Math.round(pct))}%`} />
      </b>
      <span className="rs">{resetLabel ? `↻ ${resetLabel}` : ''}</span>
    </div>
  );
}
