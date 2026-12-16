import type { ProviderUsage, SessionState, UsageWindow } from '@aieditor/shared';

/** Pure helpers for the usage strip and panel. Nothing here invents a number: a null stays null (D35). */

export const roundPct = (n: number): number => Math.max(0, Math.round(n));

/** Compact token count: 127k, 1.2M. */
export function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1000) return `${Math.round(n / 1000)}k`;
  return String(n);
}

export function fmtMoney(n: number, currency = 'USD'): string {
  const sym = currency === 'USD' ? '$' : `${currency} `;
  return `${sym}${n.toFixed(2)}`;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Reset time: "21:00" today, "Thu" within a week, else a short date. */
export function fmtReset(iso: string | undefined, now = new Date()): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (d.getTime() - now.getTime() < 6 * 86_400_000) return d.toLocaleDateString('en', { weekday: 'short' });
  return d.toLocaleDateString('en', { month: 'short', day: 'numeric' });
}

export function quotaReadingLabel(window: UsageWindow): string | undefined {
  if (!window.asOf) return undefined;
  const time = new Date(window.asOf).toLocaleString();
  return window.stale ? `Stale quota reading from ${time}` : `Quota as of ${time}`;
}

/** Session window first, then weekly, then whatever else the CLI reports; nothing is invented. */
export function orderWindows(windows: UsageWindow[]): UsageWindow[] {
  const rank = (w: UsageWindow) => (w.id === 'session' ? 0 : w.id === 'weekly' ? 1 : 2);
  return [...windows].sort((a, b) => rank(a) - rank(b));
}

/**
 * Reset time with its weekday: "14:30" when it resets today, else "Fri 14:30"; empty when not reported or
 * unparsable. (fmtReset is the strip's shorter form: a weekday alone, or a date.)
 */
export function fmtResetAt(iso: string | undefined, now: Date = new Date()): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return time;
  return `${d.toLocaleDateString([], { weekday: 'short' })} ${time}`;
}

/** `fmtResetAt` with the reset mark: "↻ 14:30", "↻ Fri 14:30", or empty. */
export function resetLabel(iso: string | undefined, now: Date = new Date()): string {
  const at = fmtResetAt(iso, now);
  return at ? `↻ ${at}` : '';
}

/** Countdown "1:42:10" (or "42:10" under an hour). Negative → "0:00". */
export function fmtCountdown(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

export function fmtMinutes(min: number): string {
  if (min < 90) return `${Math.max(1, Math.round(min))} min`;
  return `${(min / 60).toFixed(1).replace(/\.0$/, '')} h`;
}

export function fmtAgo(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 5) return 'just now';
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return `${Math.round(s / 3600)} h ago`;
}

/** The session window when reported with a percentage, else the first reported window. */
export function primaryWindow(u: ProviderUsage | undefined): UsageWindow | undefined {
  const w = u?.windows.filter((x) => x.usedPct !== null) ?? [];
  return w.find((x) => x.id === 'session') ?? w[0];
}

/** The strip leads with the short window when the plan has one. A weekly-only plan shows one meter. */
export function stripWindows(u: ProviderUsage | undefined): UsageWindow[] {
  const primary = primaryWindow(u);
  if (!primary) return [];
  const weekly = u?.windows.find((x) => x.id === 'weekly' && x.usedPct !== null);
  return weekly && weekly.id !== primary.id ? [primary, weekly] : [primary];
}

/** Highest reported percentage across windows of all providers (the profile ring, sh-profile). */
export function highestPct(all: ProviderUsage[]): number {
  let max = 0;
  for (const u of all) for (const w of u.windows) if (w.usedPct !== null) max = Math.max(max, w.usedPct);
  return max;
}

export type StripTone = 'normal' | 'warn' | 'limit';

export function stripTone(u: ProviderUsage | undefined, warnPct: number): StripTone {
  if (u?.limitHit) return 'limit';
  const hit = u?.windows.some((w) => w.usedPct !== null && w.usedPct >= warnPct);
  return hit ? 'warn' : 'normal';
}

/**
 * Time left at the current pace, from REAL samples of the same window only (never a guess):
 * needs two samples with a rising percentage. Returns minutes until 100%, or undefined.
 * Capped by the reset time: if the window resets first there is nothing to warn about.
 */
export interface Sample {
  at: number;
  pct: number;
}
export function minutesLeftAtPace(samples: Sample[], resetsAt: string | undefined): number | undefined {
  if (samples.length < 2) return undefined;
  const first = samples[0] as Sample;
  const last = samples[samples.length - 1] as Sample;
  const dt = (last.at - first.at) / 60_000;
  const dp = last.pct - first.pct;
  if (dt < 1 || dp <= 0) return undefined;
  const left = ((100 - last.pct) / dp) * dt;
  if (resetsAt) {
    const untilReset = (new Date(resetsAt).getTime() - last.at) / 60_000;
    if (untilReset > 0 && left > untilReset) return undefined;
  }
  return left;
}

export const SESSION_STATE_LABEL: Record<SessionState, string> = {
  starting: 'Starting',
  running: 'Working',
  waiting: 'Needs you',
  'login-needed': 'Login needed',
  paused: 'Paused · usage limit',

  idle: 'Idle',
  done: 'Finished',
  error: 'Error',
  stopped: 'Stopped',
};
