import type { UsageSource, UsageWindow } from '@aieditor/shared';

/**
 * One normalised usage report from one source (a status-line file or one ACP `usage` callback).
 * Every field is optional: absent means "this report says nothing about it", never 0.
 */
export interface UsageReport {
  source: UsageSource;
  /** undefined = this report carries no rate windows (keep the last known ones). */
  windows?: UsageWindow[];
  context?: { usedTokens: number; limitTokens?: number };
  cache?: 'warm' | 'cold';
  /** Cache expiry (ISO) and TTL in seconds, when the CLI reports them. */
  cacheExpiresAt?: string;
  cacheTtlSec?: number;
  spend?: { session?: number; today?: number; month?: number; budget?: number; currency: string };
  limitHit?: { windowId: string; resetsAt?: string; message?: string };
}

export function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** A finite number, else undefined. Strings are not coerced: a CLI that sends text did not send a number. */
export function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

/**
 * Reset time → ISO. Numbers below 1e11 are Unix seconds (Claude, Codex), larger ones milliseconds;
 * strings must parse as a date. Anything else → undefined.
 */
export function toIso(v: unknown): string | undefined {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
    return new Date(v < 1e11 ? v * 1000 : v).toISOString();
  }
  if (typeof v === 'string' && v.trim()) {
    const t = Date.parse(v);
    return Number.isNaN(t) ? undefined : new Date(t).toISOString();
  }
  return undefined;
}
