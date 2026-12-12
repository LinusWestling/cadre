import { toIso, type UsageReport } from './report.ts';

/** Match CLI quota notices at the start of output, rather than mentions in an ordinary reply. */
export function parseUsageLimit(message: string, now = Date.now()): UsageReport['limitHit'] {
  const text = message.trim().replace(/^(?:API )?Error:\s*/i, '');
  if (/\b(?:HTTP|status)\s*:?\s*429\b/i.test(text)) return undefined;
  const notice = text.match(
    /^(?:You(?:['’]ve| have) (?:hit|reached) (?:your|the) (?:(\d+-hour|\d+-day|weekly|monthly) )?(?:usage limit|limit)|(?:Claude )?usage limit (?:exceeded|reached)|quota (?:exceeded|reached))\b/i,
  );
  if (!notice) return undefined;
  const window = notice[1]?.toLowerCase();
  const windowId =
    window === 'monthly' ? 'monthly' : window === 'weekly' || window === '7-day' ? 'weekly' : 'session';
  const reset = text.match(/\b(?:try again at|resets?(?: at)?)\s+([^\n]+)/i)?.[1];
  const iso = reset?.match(/^\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:\d{2})/i)?.[0];
  const resetsAt = iso ? toIso(iso) : reset ? clockReset(reset, now) : undefined;
  return { windowId, message, ...(resetsAt ? { resetsAt } : {}) };
}

/** A clock-only retry time refers to its next occurrence, in the CLI's local time unless named. */
function clockReset(text: string, now: number): string | undefined {
  const match = text.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b\s*(?:\(([^)]+)\))?/i);
  if (!match || (!match[2] && !match[3])) return undefined;
  const hour = Number(match[1]);
  const minute = Number(match[2] ?? 0);
  const meridiem = match[3]?.toLowerCase();
  if (minute > 59 || (meridiem ? hour < 1 || hour > 12 : hour > 23)) return undefined;
  const hours = meridiem ? (hour % 12) + (meridiem === 'pm' ? 12 : 0) : hour;
  const zone = match[4];
  if (!zone) {
    const date = new Date(now);
    date.setHours(hours, minute, 0, 0);
    if (date.getTime() <= now) date.setDate(date.getDate() + 1);
    return date.toISOString();
  }
  try {
    const wallClock = new Intl.DateTimeFormat('sv-SE', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    const wallTime = (at: number) => Date.parse(`${wallClock.format(at).replace(' ', 'T')}:00Z`);
    const target = new Date(wallTime(now));
    target.setUTCHours(hours, minute, 0, 0);
    if (target.getTime() <= wallTime(now)) target.setUTCDate(target.getUTCDate() + 1);
    let at = target.getTime();
    at += target.getTime() - wallTime(at);
    at += target.getTime() - wallTime(at);
    return wallTime(at) === target.getTime() && at > now ? new Date(at).toISOString() : undefined;
  } catch {
    return undefined;
  }
}
