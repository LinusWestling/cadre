import type { UsageWindow } from '@aieditor/shared';
import { isObj, num, toIso, type UsageReport } from './report.ts';
import { ensureShim } from './statuslineShim.ts';

/**
 * Claude Code status-line stdin JSON → UsageReport.
 * Field names are verified against the binary's spec; live values are not. Missing → omitted.
 * `cost.total_cost_usd` is passed through as spend; the store shows it only for api-key logins.
 */
export function parseClaudeStatusLine(input: unknown): UsageReport | null {
  if (!isObj(input)) return null;
  const r: UsageReport = { source: 'claude-statusline' };

  // Rate windows: only for subscribers, only after the first response, each may be absent on its own.
  if (isObj(input.rate_limits)) {
    const rl = input.rate_limits;
    const windows: UsageWindow[] = [];
    const add = (w: unknown, id: string, label: string, pctKey: string) => {
      if (!isObj(w)) return;
      const resetsAt = toIso(w.resets_at);
      const out: UsageWindow = { id, label, usedPct: num(w[pctKey]) ?? null };
      if (resetsAt) out.resetsAt = resetsAt;
      windows.push(out);
    };
    add(rl.five_hour, 'session', '5-hour', 'used_percentage');
    add(rl.seven_day, 'weekly', '7-day', 'used_percentage');
    if (isObj(rl.spend_limit)) {
      const period = typeof rl.spend_limit.period === 'string' ? ` (${rl.spend_limit.period})` : '';
      add(rl.spend_limit, 'spend-limit', `Spend limit${period}`, 'used_pct');
    }
    r.windows = windows;
  }

  // Context: tokens, not `used_percentage` (that is relative to the auto-compact window since 2.1.336).
  if (isObj(input.context_window)) {
    const used = num(input.context_window.total_input_tokens);
    if (used !== undefined) {
      r.context = { usedTokens: used };
      const size = num(input.context_window.context_window_size);
      if (size && size > 0) r.context.limitTokens = size;
    }
  }

  if (isObj(input.prompt_cache) && input.prompt_cache.caching_observed === true) {
    const warm = input.prompt_cache.warm;
    if (typeof warm === 'boolean') r.cache = warm ? 'warm' : 'cold';
    const exp = toIso(input.prompt_cache.expires_at);
    if (exp) r.cacheExpiresAt = exp;
    const ttl = num(input.prompt_cache.ttl);
    if (ttl !== undefined && ttl > 0) r.cacheTtlSec = ttl;
  }

  if (isObj(input.cost)) {
    const usd = num(input.cost.total_cost_usd);
    if (usd !== undefined) r.spend = { session: usd, currency: 'USD' };
  }
  return r;
}

/** Quote one argument for the shell Claude runs the statusLine command with. */
function quote(s: string): string {
  if (process.platform === 'win32') return `"${s}"`;
  return `"${s.replace(/(["\\$`])/g, '\\$1')}"`;
}

/**
 * The `statusLine` object W3 merges into the session's `--settings` file. Writes the shim to
 * `<dataDir>/usage/bin/` if needed. `cwd` is accepted for symmetry; the shim takes the cwd from
 * Claude's JSON / its own process cwd, which Claude sets.
 */
export function claudeStatusLineSetting(opts: {
  sessionId: string;
  dataDir: string;
  cwd?: string;
  /** Node binary; default `node` on PATH. */
  node?: string;
}): { type: 'command'; command: string; padding: number } {
  const shim = ensureShim(opts.dataDir);
  const node = opts.node ? quote(opts.node) : 'node';
  return {
    type: 'command',
    command: `${node} ${quote(shim)} --data-dir ${quote(opts.dataDir)} --session ${quote(opts.sessionId)}`,
    padding: 0,
  };
}
