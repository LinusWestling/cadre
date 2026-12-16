import type { UsageWindow } from '@aieditor/shared';
import { clockReset } from './limit.ts';
import { isObj, type UsageReport } from './report.ts';

const WINDOWS = [
  ['session', '5-hour', /^Current session:\s*(\d+(?:\.\d+)?)% used(.*)$/m],
  ['weekly', '7-day', /^Current week(?: \(all models\))?:\s*(\d+(?:\.\d+)?)% used(.*)$/m],
] as const;

/**
 * The plan windows in the answer of `claude -p /usage --output-format json`, whose `result` has lines like
 * `Current session: 46% used · 4h 55m of 5h · resets Dec 16 at 7:30pm (Europe/Stockholm)`.
 * Null when there are none: API-key login, signed out, or the CLI could not ask.
 */
export function readClaudeUsage(stdout: string, now = Date.now()): UsageReport | null {
  let body: unknown;
  try {
    body = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!isObj(body) || body.is_error === true || typeof body.result !== 'string') return null;
  const text = body.result;
  const windows = WINDOWS.flatMap(([id, label, line]): UsageWindow[] => {
    const m = text.match(line);
    if (!m) return [];
    const reset = m[2]?.match(/\bresets (.+)$/)?.[1];
    const resetsAt = reset ? clockReset(reset, now) : undefined;
    return [{ id, label, usedPct: Number(m[1]), ...(resetsAt ? { resetsAt } : {}) }];
  });
  return windows.length ? { source: 'cli-command', windows } : null;
}
