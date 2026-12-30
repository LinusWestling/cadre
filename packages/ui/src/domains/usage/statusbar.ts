import {
  type ChatItem,
  formatTool,
  type ProviderUsage,
  type SessionState,
  type SessionSummary,
} from '@aieditor/shared';
import type { OrbShape } from '../../design/orb.ts';
import { backgroundLabel } from '../sessions/list.ts';
import { roundPct } from './format.ts';
import { highestWindow, type PlanProgress, planStepText } from './logic.ts';

/** Pure parts of the status bar. Nothing here invents a number. */

/* ---------------- meters ---------------- */

export type MeterTone = 'ok' | 'warn' | 'bad' | 'none';

/**
 * How much is left, not which provider it is: green while there is plenty, amber from two thirds of the
 * configured warning (60 at the default 90), red from the warning itself. A reading that is not reported
 * stays neutral grey ('none'), never green.
 */
export function meterTone(pct: number | null | undefined, warnPct: number): MeterTone {
  if (pct === null || pct === undefined) return 'none';
  return pct >= warnPct ? 'bad' : pct >= (warnPct * 2) / 3 ? 'warn' : 'ok';
}

/**
 * The reset time is shown inline next to a window only once it reaches the configured warning: the amber
 * tone starts earlier, but it does not bring the reset time with it.
 */
export const showsResetInline = (pct: number | null | undefined, warnPct: number): boolean =>
  pct !== null && pct !== undefined && pct >= warnPct;

/** Short label for a window: the 5-hour and weekly windows read "5h" / "7d", others keep a short form of their own. */
export function windowShort(w: { id: string; label: string }): string {
  if (w.id === 'session') return '5h';
  if (w.id === 'weekly') return '7d';
  const l = w.label.trim();
  return l.length <= 4 ? l : (l.split(/[\s-]/)[0] ?? l).slice(0, 4).toLowerCase();
}

/**
 * A single quota reading for the session's provider, with an explicit limit notice taking precedence.
 * The tone follows how much is left, but "Limit · resets …" is said only for a limit that is really
 * reached (a reported hit or 100%), never from the warning threshold.
 */
export function usagePill(
  usage: Pick<ProviderUsage, 'windows' | 'limitHit'> | undefined,
  warnAt: number,
  now: Date,
): { text: string; tone: MeterTone } {
  const window = highestWindow(usage);
  const pct = window?.usedPct;
  const hit = usage?.limitHit;
  const reached = !!hit || (pct !== null && pct !== undefined && pct >= 100);
  const tone: MeterTone = reached ? 'bad' : meterTone(pct, warnAt);
  if (reached) {
    const limited = hit ? usage?.windows.find((w) => w.id === hit.windowId) : window;
    const reset = fmtResetLong(
      hit?.resetsAt ?? (limited?.stale && limited.usedPct === null ? undefined : limited?.resetsAt),
      now,
    );
    return { text: reset ? `Limit · resets ${reset}` : 'Limit', tone };
  }
  return { text: window && pct != null ? `${roundPct(pct)}% · ${windowShort(window)}` : 'Usage', tone };
}

/* ---------------- cache ---------------- */

/** Anthropic's default prompt-cache lifetime when the CLI does not say. */
export const DEFAULT_CACHE_TTL_SEC = 300;

export interface CacheInfo {
  state: 'warm' | 'cold';
  /** Time until it goes cold; 0 when cold. */
  remainingMs: number;
  ttlSec: number;
  /** True when the expiry was worked out from the last report plus a TTL, not reported by the CLI. */
  estimated: boolean;
}

/**
 * Warm/cold plus the countdown. The expiry is the CLI's own `expires_at` when it reports one; otherwise
 * last request (the report time) + TTL, where the TTL is the CLI's `ttl` or the 5-minute default.
 * No cache report at all → null (the bar shows nothing rather than a guess).
 */
export function cacheInfo(
  c:
    | { cache?: 'warm' | 'cold'; cacheExpiresAt?: string; cacheTtlSec?: number; updatedAt?: string }
    | undefined,
  now: number,
): CacheInfo | null {
  if (!c?.cache) return null;
  const ttlSec = c.cacheTtlSec && c.cacheTtlSec > 0 ? c.cacheTtlSec : DEFAULT_CACHE_TTL_SEC;
  const reported = c.cacheExpiresAt ? Date.parse(c.cacheExpiresAt) : Number.NaN;
  const base = c.updatedAt ? Date.parse(c.updatedAt) : Number.NaN;
  const expires = !Number.isNaN(reported) ? reported : Number.isNaN(base) ? Number.NaN : base + ttlSec * 1000;
  const estimated = Number.isNaN(reported);
  if (c.cache === 'cold') return { state: 'cold', remainingMs: 0, ttlSec, estimated };
  if (Number.isNaN(expires)) return { state: 'warm', remainingMs: ttlSec * 1000, ttlSec, estimated: true };
  const remainingMs = expires - now;
  if (remainingMs <= 0) return { state: 'cold', remainingMs: 0, ttlSec, estimated };
  return { state: 'warm', remainingMs, ttlSec, estimated };
}

/** "3:12" (m:ss), "1:02:09" over an hour. */
export function fmtCache(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

/** "5 min", "1 h" */
export const fmtTtl = (sec: number): string =>
  sec >= 3600 ? `${Math.round(sec / 3600)} h` : `${Math.round(sec / 60)} min`;

/** The context size from which a cold cache is worth warning about: this many tokens or half the window. */
export const REREAD_TOKENS = 150_000;
export const REREAD_FRACTION = 0.5;

/** The one warning: the cache is cold and the next message has to re-read a big context. */
export function rereadWarning(
  cache: CacheInfo | null,
  ctx: { usedTokens: number; limitTokens?: number } | undefined,
): { tokens: number } | null {
  if (cache?.state !== 'cold' || !ctx) return null;
  const big =
    ctx.usedTokens >= REREAD_TOKENS ||
    (ctx.limitTokens ? ctx.usedTokens / ctx.limitTokens >= REREAD_FRACTION : false);
  return big ? { tokens: ctx.usedTokens } : null;
}

/* ---------------- activity ---------------- */

/** ISO time the current turn started: the newest user message. */
export function turnStart(items: readonly ChatItem[]): string | undefined {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it?.kind === 'user' && it.delivery !== 'queued') return it.sentAt ?? it.at;
  }
  return undefined;
}

/** Length of the last finished turn: its user message to the last thing the agent did after it. */
export function lastTurnMs(items: readonly ChatItem[]): number | undefined {
  let end: number | undefined;
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (!it) continue;
    if (it.kind === 'user') {
      if (end === undefined) return undefined;
      const start = Date.parse(it.sentAt ?? it.at);
      return Number.isNaN(start) || end < start ? undefined : end - start;
    }
    if (end === undefined && it.kind !== 'system') {
      const t = Date.parse(it.kind === 'tool' ? (it.toolCall.endedAt ?? it.toolCall.startedAt) : it.at);
      if (!Number.isNaN(t)) end = t;
    }
  }
  return undefined;
}

/** "12m", "45s", "1h 05m" */
export function fmtDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

/** Elapsed clock for the working row: "40s", "5m 52s", "1h 03m". */
export function fmtElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

/** Tool title → what a person reads: `Bash(npm test)` → "Running npm test", a bare path → "Editing …" is the kind's job. */
export function actionText(
  s: Pick<SessionSummary, 'statusLine'>,
  items: readonly ChatItem[],
): string | undefined {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it?.kind === 'user') break;
    if (it?.kind === 'tool' && (it.toolCall.status === 'running' || it.toolCall.status === 'pending')) {
      return toolPhrase(it.toolCall.kind, it.toolCall.title);
    }
  }
  const line = s.statusLine?.trim();
  return line && line !== 'running' && line !== 'working' ? line : undefined;
}

function toolPhrase(kind: string, title: string): string {
  const t = formatTool(kind, title).text;
  switch (kind) {
    case 'edit':
      return t.replace(/^(Edit|Write)\b/, (v) => (v === 'Edit' ? 'Editing' : 'Writing'));
    case 'read':
      return t.replace(/^Read\b/, 'Reading');
    case 'delete':
      return t.replace(/^Delete\b/, 'Deleting');
    case 'execute':
      return `Running ${t}`;
    case 'search':
      return t.replace(/^Search\b/, 'Searching');
    case 'fetch':
      return t.startsWith('Search') ? t.replace(/^Search\b/, 'Searching') : `Fetching ${t}`;
    default:
      return t || 'Working';
  }
}

export type Activity =
  | { kind: 'working'; text: string; detail?: string }
  | { kind: 'approval'; text: string }
  | { kind: 'paused'; until?: string }
  | { kind: 'done'; text: string }
  | { kind: 'stopped'; text: string }
  | { kind: 'failed'; text: string }
  | { kind: 'ready'; text: string };

/** What the left group says. Words appear for the current step, an approval, a pause or the outcome, nothing else. */
export function deriveActivity(o: {
  state: SessionState;
  items: readonly ChatItem[];
  statusLine?: string | undefined;
  plan?: PlanProgress | undefined;
  approval?: boolean | undefined;
  limitHit?: ProviderUsage['limitHit'] | undefined;
  filesChanged: number;
}): Activity {
  const { state } = o;
  if (state === 'paused' || o.limitHit)
    return { kind: 'paused', ...(o.limitHit?.resetsAt ? { until: o.limitHit.resetsAt } : {}) };
  if (o.approval || state === 'waiting') {
    // What it asks is on the request's own card, right above.
    return { kind: 'approval', text: 'Waiting for your approval' };
  }
  if (state === 'login-needed') return { kind: 'approval', text: 'Login needed' };
  if (state === 'running' || state === 'starting') {
    const step = planStepText(o.plan);
    const action = actionText({ statusLine: o.statusLine }, o.items);
    return {
      kind: 'working',
      text: step ?? action ?? 'Working',
      ...(step && action ? { detail: action } : {}),
    };
  }
  if (state === 'error') {
    const why = o.statusLine && o.statusLine !== 'stopped with an error' ? `: ${o.statusLine}` : '';
    return { kind: 'failed', text: `Failed${why}` };
  }
  if (state === 'stopped') return { kind: 'stopped', text: 'Stopped' };
  const ms = lastTurnMs(o.items);
  if (ms === undefined) return { kind: 'ready', text: 'Ready' };
  const files =
    o.filesChanged > 0 ? ` · ${o.filesChanged} file${o.filesChanged === 1 ? '' : 's'} changed` : '';
  return { kind: 'done', text: `Done in ${fmtDuration(ms)}${files}` };
}

/**
 * A finished parent whose sub-agents still run is not done: Claude's background sub-agents outlive the
 * parent's turn. Only the calm outcomes (done, ready) are replaced; working, approval, failures stay.
 */
export function withChildren(
  a: Activity,
  subs: { active: number; waiting: number; activeKinds: string } | null | undefined,
  background = 0,
): Activity {
  if (a.kind !== 'done' && a.kind !== 'ready') return a;
  if (!subs || subs.active === 0)
    return background ? { kind: 'working', text: backgroundLabel(background) } : a;
  return subs.waiting > 0
    ? {
        kind: 'approval',
        text: `${subs.waiting} sub-agent${subs.waiting === 1 ? '' : 's'} need${subs.waiting === 1 ? 's' : ''} you`,
      }
    : { kind: 'working', text: `Waiting on ${subs.activeKinds}` };
}

/** A status line that names a tool: `Read(a.ts)`, `Grep`, `mcp__x__y(…)`; not "thinking" or "starting claude". */
const TOOL_LINE = /^([A-Z]\w*|mcp__\S+?)(\(|$)/;

/**
 * The orb's shape: for work, what the agent does right now (a tool, writing its reply, or thinking). A CLI that
 * lists its tools only once they are finished names the current one in `statusLine`.
 */
export function orbShape(a: Activity, items: readonly ChatItem[], statusLine?: string): OrbShape {
  switch (a.kind) {
    case 'approval':
      return 'wait';
    case 'done':
    case 'ready':
      return 'done';
    case 'failed':
      return 'failed';
    case 'paused':
    case 'stopped':
      return 'rest';
    case 'working': {
      // A message still queued belongs to the next turn.
      const seen = items.filter((it) => it.kind !== 'user' || it.delivery !== 'queued');
      const turn = seen.slice(seen.findLastIndex((it) => it.kind === 'user') + 1);
      const uses = (it: ChatItem) =>
        it.kind === 'tool' && (it.toolCall.status === 'running' || it.toolCall.status === 'pending');
      if (turn.some(uses)) return 'tool';
      const last = turn.at(-1);
      if (last?.kind === 'agent' && last.streaming) return 'write';
      return TOOL_LINE.test(statusLine ?? '') ? 'tool' : 'think';
    }
  }
}

/* ---------------- tooltip text ---------------- */

/** "Mon 09:00" (this week), "23:10" (today), "Dec 21 09:00". */
export function fmtResetLong(iso: string | undefined, now = new Date()): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (d.toDateString() === now.toDateString()) return hm;
  if (d.getTime() - now.getTime() < 6 * 86_400_000)
    return `${d.toLocaleDateString('en', { weekday: 'short' })} ${hm}`;
  return `${d.toLocaleDateString('en', { month: 'short', day: 'numeric' })} ${hm}`;
}

/** "2h 14m", "14m", "3d 2h", "<1m". */
export function fmtIn(ms: number): string {
  const m = Math.floor(ms / 60_000);
  if (m < 1) return '<1m';
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${String(m % 60).padStart(2, '0')}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

/** Keep one primary status. Requests and limits take precedence over a past turn. */
export function stripActivity(
  a: Activity,
  result?: { outcome: 'Error' | 'Interrupted' | 'Finished'; showChecks: boolean } | null,
  request = false,
  limit = false,
): Activity {
  if (request) return { kind: 'approval', text: 'Review request' };
  if (limit || a.kind === 'paused') return a.kind === 'paused' ? a : { kind: 'paused' };
  if (a.kind === 'approval' || a.kind === 'working') return a;
  if (result?.outcome === 'Interrupted') return { kind: 'stopped', text: 'Stopped' };
  if (result?.outcome === 'Error') return { kind: 'failed', text: a.kind === 'failed' ? a.text : 'Failed' };
  if (result?.showChecks) return { kind: 'ready', text: '' };
  if (result && a.kind === 'ready') return { kind: 'done', text: 'Done' };
  return a;
}
