import type { CSSProperties, ReactNode } from 'react';
import { Icon } from '../../design/Icon.tsx';
import { RollingNumber } from '../../design/RollingNumber.tsx';
import { roundPct } from './format.ts';
import { type CacheInfo, fmtCache, fmtTtl, type MeterTone } from './statusbar.ts';

/* The status bar's small pieces: the ring meter, the hover tip and its rows, the cache meter. */

const pctStyle = (p: number): CSSProperties => ({ ['--p' as string]: Math.min(100, Math.max(0, p)) });

/** One ring meter: a 16px ring, the number and a short label. Its caller supplies the tone (how much is left). */
export function RingMeter({
  pct,
  label,
  tone,
  extra,
  text,
  onClick,
  testid,
  aria,
}: {
  pct: number | null;
  label: string;
  tone: MeterTone;
  /** The reset time, inline once the window reaches the configured warning (not from amber). */
  extra?: string | undefined;
  text?: string | undefined;
  onClick: () => void;
  testid: string;
  aria: string;
}) {
  return (
    <button
      type="button"
      className="sb-m"
      data-tone={tone}
      onClick={onClick}
      data-testid={testid}
      aria-label={aria}
    >
      <span className="sb-ring" style={pctStyle(pct ?? 0)} />
      <span className="sb-v">
        <RollingNumber value={text ?? (pct === null ? 'unknown' : `${roundPct(pct)}%`)} />
      </span>
      <span className="sb-k">{label}</span>
      {extra && <span className="sb-k sb-x">· {extra}</span>}
    </button>
  );
}

export function Tip({ children }: { children: ReactNode }) {
  return (
    <div className="sb-tip" role="tooltip">
      {children}
    </div>
  );
}
export const Row = ({ k, v, strong, tone }: { k: string; v: string; strong?: boolean; tone?: string }) => (
  <div className="row">
    {strong ? <b>{k}</b> : <span>{k}</span>}
    <span className={tone}>{v}</span>
  </div>
);

/** Cache: flame + countdown while warm, snowflake when cold. Only when the agent is idle; while it works the space is kept as padding at the far left of the meters. */
export function CacheMeter({ cache, onClick }: { cache: CacheInfo; onClick: () => void }) {
  return (
    <button
      type="button"
      className={`sb-m sb-cache ${cache.state}`}
      onClick={onClick}
      data-testid="usage-cache"
      aria-label={
        cache.state === 'warm' ? `Cache warm, goes cold in ${fmtCache(cache.remainingMs)}` : 'Cache cold'
      }
    >
      <Icon name={cache.state === 'warm' ? 'flame' : 'snow'} size="s" />
      {cache.state === 'warm' && <span className="sb-v">{fmtCache(cache.remainingMs)}</span>}
    </button>
  );
}

export function CacheTip({ cache }: { cache: CacheInfo }) {
  return (
    <>
      <Row k="Cache" v={cache.state} strong tone={cache.state === 'warm' ? 'sb-warm' : 'sb-cold'} />
      {cache.state === 'warm' ? (
        <Row k="Goes cold in" v={fmtCache(cache.remainingMs)} />
      ) : (
        <Row k="Next message" v="re-reads the context" />
      )}
      <Row k="Lifetime (TTL)" v={`${fmtTtl(cache.ttlSec)}${cache.estimated ? ' (estimate)' : ''}`} />
    </>
  );
}
