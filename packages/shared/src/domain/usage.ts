import type { BackendId, LoginMethod, LoginStatus, ProviderId } from './agents.ts';

/** Usage/limits strip (D30, D35). Only what a CLI reports; nothing is estimated. */
export interface UsageWindow {
  id: 'session' | 'weekly' | string;
  label: string;
  /** null = unavailable or stale. */
  usedPct: number | null;
  resetsAt?: string;
  /** When the quota window was read (ISO). */
  asOf?: string;
  stale?: boolean;
  /** Stale by age only, the window has not reset yet: the last percentage read, for display. */
  lastPct?: number;
}

export type UsageSource =
  | 'claude-statusline'
  | 'claude-hooks'
  | 'acp-quota'
  | 'acp-usage'
  | 'cli-command'
  | 'none';

export interface ProviderUsage {
  provider: ProviderId;
  backend: BackendId;
  source: UsageSource;
  /** false → plan windows render "unknown". */
  available: boolean;
  login: { status: LoginStatus; method: LoginMethod | null; plan?: string };
  /**
   * Every installed backend of this provider with its own login, set only when there are two or more
   * (Claude: native subscription and ACP API key; Gemini: Antigravity and Gemini CLI). `login` above is the
   * one in use; the profile shows all of them so a signed-in subscription never reads as "API key".
   */
  logins?: { backend: BackendId; status: LoginStatus; method: LoginMethod | null; plan?: string }[];
  windows: UsageWindow[];
  /** When the limits were read, independent of context updates or local expiry. */
  windowsUpdatedAt?: string;
  context?: { usedTokens: number; limitTokens?: number };
  cache?: 'warm' | 'cold';
  /** When the cache goes cold (ISO), if the CLI reports it; `cacheTtlSec` is the CLI's own TTL. */
  cacheExpiresAt?: string;
  cacheTtlSec?: number;
  /** API-key sessions only (ag-usage-api). `session` is the CLI's own figure for the active session. */
  spend?: { session?: number; today?: number; month?: number; budget?: number; currency: string };
  /** Set while a limit is hit (ag-limit). `message` is the CLI's own text, shown as-is. */
  limitHit?: { windowId: string; resetsAt?: string; message?: string };
  /** Why `available` is false, shown on hover in the strip (ag-usage-na). */
  unavailableReason?: string;
  /** Per-session context and cache; the strip reads its own session's entry (several sessions can share a provider). */
  bySession?: Record<string, SessionUsage>;
  updatedAt: string;
}

export interface SessionUsage {
  context?: { usedTokens: number; limitTokens?: number };
  cache?: 'warm' | 'cold';
  cacheExpiresAt?: string;
  cacheTtlSec?: number;
  /** API-key sessions: this session's spend, in the provider's currency. */
  spend?: number;
  updatedAt: string;
}
