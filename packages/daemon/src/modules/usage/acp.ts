import type { BackendId, UsageWindow } from '@aieditor/shared';
import { usageEnvelopeSchema } from './envelope.ts';
import { parseUsageLimit } from './limit.ts';
import { isObj, num, toIso, type UsageReport } from './report.ts';

/**
 * Tolerant readers for what ACP backends forward through `BackendSink.usage(raw)` (ARCHITECTURE §6).
 * Field names for Codex/ACP come from research and are unverified with a real login, so every
 * reader accepts loosely and drops anything it does not recognise. Nothing is guessed.
 */
export function readAcpUsage(raw: unknown, backend: BackendId, now = Date.now()): UsageReport | null {
  const r = readAny(raw, now);
  if (!r) return null;
  // Gemini CLI: token counts only (D35: no windows, no spend estimate). A limit it reports is kept.
  // Kimi: context use only, read from its own `/usage` (harness usageCommand); it has no windows (§6).
  if (backend === 'gemini-cli-acp' || backend === 'kimi-acp') {
    const out: UsageReport = { source: r.source };
    if (r.context) out.context = r.context;
    if (r.limitHit) out.limitHit = r.limitHit;
    return out.context || out.limitHit ? out : null;
  }
  return r;
}

function readAny(raw: unknown, now: number): UsageReport | null {
  if (!isObj(raw)) return null;
  if (raw.kind === 'usage') return readEnvelope(raw);
  // The registry may pass a whole `session/update` params object.
  if (isObj(raw.update)) return readAny(raw.update, now);
  if (raw.sessionUpdate === 'usage_update') return readUsageUpdate(raw);
  if (isObj(raw.limitHit)) return limitReport(raw.limitHit, now);
  const err = isObj(raw.error) ? raw.error : raw;
  const tag = String(err.type ?? err.kind ?? err.code ?? '').toLowerCase();
  if (String(err.code) === '429' || String(err.status) === '429' || /rate.?limit/.test(tag)) return null;
  const hit = typeof err.message === 'string' ? parseUsageLimit(err.message, now) : undefined;
  if (hit || /^(?:usage.?limit|quota)$/.test(tag)) return limitReport(err, now, hit);
  const codex = readCodex(isObj(raw.rateLimits) ? raw.rateLimits : raw);
  if (codex) return codex;
  return readTokens(isObj(raw.usage) ? raw.usage : raw);
}

function readEnvelope(raw: unknown): UsageReport | null {
  const p = usageEnvelopeSchema.safeParse(raw);
  if (!p.success) return null;
  const e = p.data;
  const r: UsageReport = { source: 'acp-usage' };
  if (e.windows) {
    r.windows = e.windows.map((w) => {
      const out: UsageWindow = { id: w.id, label: w.label, usedPct: w.usedPct };
      const at = toIso(w.resetsAt);
      if (at) out.resetsAt = at;
      return out;
    });
  }
  if (e.context) r.context = e.context;
  if (e.cache) r.cache = e.cache;
  if (e.spend) r.spend = e.spend;
  if (e.limitHit) {
    r.limitHit = { windowId: e.limitHit.windowId ?? 'session' };
    const at = toIso(e.limitHit.resetsAt);
    if (at) r.limitHit.resetsAt = at;
    if (e.limitHit.message) r.limitHit.message = e.limitHit.message;
  }
  return r;
}

/** ACP `usage_update`: `{ used, size, cost?: { amount, currency } }`. */
function readUsageUpdate(raw: Record<string, unknown>): UsageReport | null {
  const r: UsageReport = { source: 'acp-usage' };
  const used = num(raw.used);
  if (used !== undefined) {
    r.context = { usedTokens: used };
    const size = num(raw.size);
    if (size && size > 0) r.context.limitTokens = size;
  }
  if (isObj(raw.cost)) {
    const amount = num(raw.cost.amount);
    if (amount !== undefined) {
      r.spend = {
        session: amount,
        currency: typeof raw.cost.currency === 'string' ? raw.cost.currency : 'USD',
      };
    }
  }
  // Codex has no stable ACP field for its rate windows; they ride along in `_meta.codex.rateLimits`.
  const meta = isObj(raw._meta) ? raw._meta : undefined;
  const codex =
    meta && isObj(meta.codex) && isObj(meta.codex.rateLimits) ? readCodex(meta.codex.rateLimits) : null;
  if (codex?.windows) {
    r.windows = codex.windows;
    r.source = 'acp-quota';
  }
  return r.context || r.spend || r.windows ? r : null;
}

/** Codex rate limits: `{ primary, secondary }` with `usedPercent`, `windowDurationMins`, `resetsAt`. */
function readCodex(raw: Record<string, unknown>): UsageReport | null {
  const windows: UsageWindow[] = [];
  for (const [key, id, fallback] of [
    ['primary', 'session', 'Primary'],
    ['secondary', 'weekly', 'Secondary'],
  ] as const) {
    const w = raw[key];
    if (!isObj(w)) continue;
    const used = num(w.usedPercent ?? w.used_percent);
    const mins = num(w.windowDurationMins ?? w.windowMinutes ?? w.window_minutes);
    const out: UsageWindow = { id, label: mins ? durationLabel(mins) : fallback, usedPct: used ?? null };
    const at = toIso(w.resetsAt ?? w.resets_at);
    if (at) out.resetsAt = at;
    windows.push(out);
  }
  return windows.length ? { source: 'acp-quota', windows } : null;
}

/** Token counts only (ACP turn `usage`, Gemini usage metadata): context used, no limit, no spend. */
function readTokens(raw: Record<string, unknown>): UsageReport | null {
  const used = num(
    raw.inputTokens ?? raw.promptTokenCount ?? raw.input_tokens ?? raw.totalTokens ?? raw.totalTokenCount,
  );
  return used === undefined ? null : { source: 'acp-usage', context: { usedTokens: used } };
}

/** `{ message, retryAfter (seconds) | resetsAt, windowId? }` → limitHit with the CLI's own message. */
function limitReport(
  e: Record<string, unknown>,
  now: number,
  parsed = typeof e.message === 'string' ? parseUsageLimit(e.message, now) : undefined,
): UsageReport {
  const hit: NonNullable<UsageReport['limitHit']> = {
    windowId: typeof e.windowId === 'string' ? e.windowId : (parsed?.windowId ?? 'session'),
  };
  const retry = num(e.retryAfter ?? e.retry_after);
  const at =
    toIso(e.resetsAt ?? e.resets_at) ?? (retry !== undefined ? toIso(now + retry * 1000) : parsed?.resetsAt);
  if (at) hit.resetsAt = at;
  if (typeof e.message === 'string' && e.message) hit.message = e.message;
  return { source: 'acp-usage', limitHit: hit };
}

function durationLabel(mins: number): string {
  if (mins % 1440 === 0) return `${mins / 1440}-day`;
  if (mins % 60 === 0) return `${mins / 60}-hour`;
  return `${mins}-min`;
}
