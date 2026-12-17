import { RollingNumber } from './RollingNumber.tsx';

/** How much is left, as the caller worked it out: green, amber, red; `none` when nothing is reported. */
export type MeterTone = 'ok' | 'warn' | 'bad' | 'none';

/**
 * One usage-limit line: label, a bar coloured by how much is left (the caller's tone, never the provider's
 * hue), the percentage and the reset time. `pct: null` shows "not reported"; `old` dims a reading that is
 * not recent.
 */
export function Meter({
  label,
  pct,
  resetLabel,
  title,
  tone,
  old = false,
}: {
  label: string;
  pct: number | null;
  resetLabel?: string;
  title?: string | undefined;
  tone: MeterTone;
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
      <span className={`meter ${tone}`} style={{ ['--v' as string]: `${pct}%` }} />
      <b>
        <RollingNumber value={`${Math.max(0, Math.round(pct))}%`} />
      </b>
      <span className="rs">{resetLabel ? `↻ ${resetLabel}` : ''}</span>
    </div>
  );
}
