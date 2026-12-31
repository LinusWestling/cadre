import { toIso, type UsageReport } from './report.ts';

/** Match CLI quota notices at the start of output, rather than mentions in an ordinary reply. */
export function parseUsageLimit(message: string, now = Date.now()): UsageReport['limitHit'] {
  const text = message.trim().replace(/^(?:API )?Error:\s*/i, '');
  if (/\b(?:HTTP|status)\s*:?\s*429\b/i.test(text)) return undefined;
  const notice = text.match(
    /^(?:You(?:['’]ve| have) (?:hit|reached) (?:your|the) (?:(\d+-hour|\d+-day|session|weekly|monthly) )?(?:usage limit|limit)|(?:Claude )?usage limit (?:exceeded|reached)|quota (?:exceeded|reached))\b/i,
  );
  if (!notice) return undefined;
  // "You've hit your session limit" also opens ordinary replies: alone or with its reset time it is the CLI's.
  const rest = text.slice(notice[0].length);
  if (/^session$/i.test(notice[1] ?? '') && !/^\W*(?:$|resets?\b|(?:please )?try again at\b)/i.test(rest))
    return undefined;
  const window = notice[1]?.toLowerCase();
  const windowId =
    window === 'monthly' ? 'monthly' : window === 'weekly' || window === '7-day' ? 'weekly' : 'session';
  const reset = text.match(/\b(?:try again at|resets?(?: at)?)\s+([^\n]+)/i)?.[1];
  const iso = reset?.match(/^\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:\d{2})/i)?.[0];
  const resetsAt = iso ? toIso(iso) : reset ? clockReset(reset, now) : undefined;
  return { windowId, message, ...(resetsAt ? { resetsAt } : {}) };
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/**
 * `7:30pm (Europe/Stockholm)` or `Dec 21 at 8am (Europe/Stockholm)` → ISO, in the CLI's local time unless a zone is
 * named. Without a date it is the next such time; a date has no year, so it is the coming one.
 */
export function clockReset(input: string, now: number): string | undefined {
  const date = input.match(/^([a-z]{3})[a-z]* (\d{1,2})(?:,? at|,) /i);
  const month = date ? MONTHS.indexOf(date[1]!.toLowerCase()) : -1;
  if (date && month < 0) return undefined;
  const day = Number(date?.[2]);
  const text = date ? input.slice(date[0].length) : input;
  const match = text.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b\s*(?:\(([^)]+)\))?/i);
  if (!match || (!match[2] && !match[3])) return undefined;
  const hour = Number(match[1]);
  const minute = Number(match[2] ?? 0);
  const meridiem = match[3]?.toLowerCase();
  if (minute > 59 || (meridiem ? hour < 1 || hour > 12 : hour > 23)) return undefined;
  const hours = meridiem ? (hour % 12) + (meridiem === 'pm' ? 12 : 0) : hour;
  const zone = match[4];
  if (!zone) {
    const at = new Date(now);
    if (date) at.setMonth(month, day);
    at.setHours(hours, minute, 0, 0);
    if (at.getTime() <= now) {
      if (date) at.setFullYear(at.getFullYear() + 1);
      else at.setDate(at.getDate() + 1);
    }
    return soon(at.getTime(), now);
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
    if (date) target.setUTCMonth(month, day);
    target.setUTCHours(hours, minute, 0, 0);
    if (target.getTime() <= wallTime(now)) {
      if (date) target.setUTCFullYear(target.getUTCFullYear() + 1);
      else target.setUTCDate(target.getUTCDate() + 1);
    }
    let at = target.getTime();
    at += target.getTime() - wallTime(at);
    at += target.getTime() - wallTime(at);
    return wallTime(at) === target.getTime() && at > now ? soon(at, now) : undefined;
  } catch {
    return undefined;
  }
}

/** No plan window is longer than a month: a date further away is one that has just passed. */
function soon(at: number, now: number): string | undefined {
  return at - now < 60 * 86_400_000 ? new Date(at).toISOString() : undefined;
}
