import type { SessionUsage, UsageWindow } from '@aieditor/shared';
import type { CSSProperties, ReactNode } from 'react';
import { fmtTokens, quotaReadingLabel, roundPct } from './format.ts';
import { contextReading } from './inspector.ts';
import { usageWindowText } from './logic.ts';
import { type CacheInfo, fmtCache, fmtIn, fmtResetLong, fmtTtl } from './statusbar.ts';

/* The status bar's small pieces: the ring meter, the hover tip and its rows, the cache meter. */

const pctStyle = (p: number): CSSProperties => ({ ['--p' as string]: Math.min(100, Math.max(0, p)) });

export function UsageRing({ pct }: { pct: number | null }) {
  return <span className="sb-ring" style={pctStyle(pct ?? 0)} aria-hidden="true" />;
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

export function ReadingTip({
  windows = [],
  context,
  cache,
  now,
}: {
  windows?: UsageWindow[];
  context?: SessionUsage['context'];
  cache?: CacheInfo | null;
  now: number;
}) {
  if (!windows.length && !context && !cache) return null;
  const { pct } = contextReading(context);
  return (
    <Tip>
      {windows.map((w, index) => {
        const reset = fmtResetLong(w.resetsAt, new Date(now));
        return (
          <div key={w.id}>
            {index > 0 && <hr />}
            <Row k={w.label} v={usageWindowText(w)} strong />
            {w.asOf && <Row k="Reading" v={quotaReadingLabel(w) ?? ''} />}
            <Row
              k="Resets"
              v={
                reset && w.resetsAt && (w.usedPct !== null || !w.stale)
                  ? `${reset} · in ${fmtIn(Date.parse(w.resetsAt) - now)}`
                  : 'not reported'
              }
            />
          </div>
        );
      })}
      {!!windows.length && (context || cache) && <hr />}
      {context && (
        <>
          <Row
            k="Context"
            v={`${fmtTokens(context.usedTokens)}${context.limitTokens ? ` / ${fmtTokens(context.limitTokens)}` : ''}`}
            strong
          />
          {pct !== null && <Row k="Used" v={`${roundPct(pct)}%`} />}
        </>
      )}
      {context && cache && <hr />}
      {cache && <CacheTip cache={cache} />}
    </Tip>
  );
}
