import type { CSSProperties } from 'react';

const pctStyle = (p: number): CSSProperties => ({ ['--p' as string]: Math.min(100, Math.max(0, p)) });

/** The status bar's ring meter. */
export function UsageRing({ pct }: { pct: number | null }) {
  return <span className="sb-ring" style={pctStyle(pct ?? 0)} aria-hidden="true" />;
}
