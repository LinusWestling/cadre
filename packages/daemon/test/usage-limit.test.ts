import { describe, expect, it } from 'vitest';
import { classify } from '../src/modules/agents/acp/backend.ts';
import { JsonRpcError } from '../src/modules/agents/acp/jsonrpc.ts';
import { parseUsageLimit } from '../src/modules/usage/limit.ts';

const now = Date.parse('2026-12-12T07:00:00Z');

describe('provider plan limit notices', () => {
  it.each([
    ["You've reached your 5-hour usage limit", 'session', undefined],
    [
      "You've reached your 5-hour usage limit. Resets at 2026-12-12T12:23:33Z",
      'session',
      '2026-12-12T12:23:33.000Z',
    ],
    [
      "You've hit your usage limit. Please try again at 14:25.",
      'session',
      new Date(new Date(now).setHours(14, 25, 0, 0)).toISOString(),
    ],
    ["You've hit your limit · resets 4pm (Europe/Stockholm)", 'session', '2026-12-12T15:00:00.000Z'],
    ["You've hit your weekly usage limit", 'weekly', undefined],
    ["You've hit your session limit.", 'session', undefined],
    // Claude Code's own wording for the 5-hour window.
    ["You've hit your session limit · resets 4pm (Europe/Stockholm)", 'session', '2026-12-12T15:00:00.000Z'],
  ])('parses %s', (message, windowId, resetsAt) => {
    expect(parseUsageLimit(message, now)).toEqual({ message, windowId, ...(resetsAt ? { resetsAt } : {}) });
    expect(classify(new Error(message)).code).toBe('limit');
  });

  it.each(['429 Too Many Requests', 'Rate limit reached, retry later', 'Example: "You\'ve hit your limit"'])(
    'does not treat %s as plan exhaustion',
    (message) => expect(parseUsageLimit(message, now)).toBeUndefined(),
  );

  it.each([
    "You've hit your session limit in the test, so the mock returns 429.",
    "You've reached the session limit check: here is how it works",
  ])('does not take a reply that opens like a notice: %s', (message) =>
    expect(parseUsageLimit(message, now)).toBeUndefined(),
  );

  it('does not turn a 429 with quota wording into a plan limit', () => {
    expect(classify(new JsonRpcError(429, 'Quota exceeded')).code).toBe('rate-limited');
  });
});
