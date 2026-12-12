import { describe, expect, it } from 'vitest';
import { readAcpUsage } from '../src/modules/usage/acp.ts';
import { parseClaudeStatusLine } from '../src/modules/usage/claude-statusline.ts';
import type { UsageEnvelope } from '../src/modules/usage/envelope.ts';

const NOW = Date.parse('2026-12-09T12:00:00Z');
const sec = (iso: string) => Date.parse(iso) / 1000;

/** Real-shaped status-line JSON (field names from the 2.1.318 binary's spec). */
function statusLine(extra: Record<string, unknown> = {}) {
  return {
    hook_event_name: 'Status',
    session_id: 'abc',
    cwd: '/tmp/repo',
    model: { id: 'claude-opus', display_name: 'Opus' },
    workspace: { current_dir: '/tmp/repo', project_dir: '/tmp/repo' },
    version: '2.1.318',
    cost: { total_cost_usd: 0.42, total_duration_ms: 1000 },
    context_window: {
      total_input_tokens: 51200,
      total_output_tokens: 900,
      context_window_size: 200000,
      used_percentage: 31,
      current_usage: { input_tokens: 10 },
    },
    prompt_cache: { caching_observed: true, warm: true, ttl: 300 },
    ...extra,
  };
}

describe('Claude status line', () => {
  it('carries the cache expiry and TTL', () => {
    const r = parseClaudeStatusLine(
      statusLine({
        prompt_cache: {
          caching_observed: true,
          warm: true,
          ttl: 3600,
          expires_at: sec('2026-12-09T11:00:00Z'),
        },
      }),
    );
    expect(r?.cache).toBe('warm');
    expect(r?.cacheTtlSec).toBe(3600);
    expect(r?.cacheExpiresAt).toBe('2026-12-09T11:00:00.000Z');
  });
  it('subscriber with both windows', () => {
    const r = parseClaudeStatusLine(
      statusLine({
        rate_limits: {
          five_hour: { used_percentage: 42, resets_at: sec('2026-12-09T14:00:00Z') },
          seven_day: { used_percentage: 12.5, resets_at: sec('2026-12-14T00:00:00Z') },
        },
      }),
    );
    expect(r?.windows).toEqual([
      { id: 'session', label: '5-hour', usedPct: 42, resetsAt: '2026-12-09T14:00:00.000Z' },
      { id: 'weekly', label: '7-day', usedPct: 12.5, resetsAt: '2026-12-14T00:00:00.000Z' },
    ]);
    // tokens, not the auto-compact-relative used_percentage
    expect(r?.context).toEqual({ usedTokens: 51200, limitTokens: 200000 });
    expect(r?.cache).toBe('warm');
    expect(r?.spend).toEqual({ session: 0.42, currency: 'USD' }); // the store gates it by login method
  });

  it('subscriber with only five_hour: the other window is omitted, not 0', () => {
    const r = parseClaudeStatusLine(
      statusLine({
        rate_limits: { five_hour: { used_percentage: 99, resets_at: sec('2026-12-09T13:00:00Z') } },
      }),
    );
    expect(r?.windows).toHaveLength(1);
    expect(r?.windows?.[0]?.id).toBe('session');
  });

  it('API key: cost, no rate_limits ⇒ no windows reported', () => {
    const r = parseClaudeStatusLine(statusLine());
    expect(r?.windows).toBeUndefined();
    expect(r?.spend?.session).toBe(0.42);
  });

  it('before the first response: nulls stay unreported', () => {
    const r = parseClaudeStatusLine({
      session_id: 'abc',
      cost: { total_cost_usd: null },
      context_window: { total_input_tokens: null, context_window_size: 200000, used_percentage: null },
      prompt_cache: { caching_observed: false, warm: false },
      rate_limits: null,
    });
    expect(r).toEqual({ source: 'claude-statusline' });
  });

  it('passes the original reset through for store-level expiry', () => {
    const r = parseClaudeStatusLine({
      rate_limits: {
        five_hour: { used_percentage: 100, resets_at: sec('2026-12-09T11:00:00Z') },
        spend_limit: { used_pct: 50, used_usd: 5, limit_usd: 10, period: 'month' },
      },
    });
    expect(r?.windows).toEqual([
      { id: 'session', label: '5-hour', usedPct: 100, resetsAt: '2026-12-09T11:00:00.000Z' },
      { id: 'spend-limit', label: 'Spend limit (month)', usedPct: 50 },
    ]);
  });

  it('rejects non-objects', () => {
    expect(parseClaudeStatusLine('x')).toBeNull();
    expect(parseClaudeStatusLine(null)).toBeNull();
  });
});

describe('ACP readers', () => {
  it('usage_update → context and cost', () => {
    const r = readAcpUsage(
      { sessionUpdate: 'usage_update', used: 1000, size: 128000, cost: { amount: 0.1, currency: 'USD' } },
      'claude-acp',
      NOW,
    );
    expect(r).toEqual({
      source: 'acp-usage',
      context: { usedTokens: 1000, limitTokens: 128000 },
      spend: { session: 0.1, currency: 'USD' },
    });
    expect(
      readAcpUsage({ update: { sessionUpdate: 'usage_update', used: 5 } }, 'codex-acp')?.context,
    ).toEqual({
      usedTokens: 5,
    });
  });

  it('Codex rate limits, wrapped or not, seconds or ISO', () => {
    const limits = {
      primary: { usedPercent: 30, windowDurationMins: 300, resetsAt: sec('2026-12-09T15:00:00Z') },
      secondary: { usedPercent: 5, windowDurationMins: 10080, resetsAt: '2026-12-15T00:00:00Z' },
    };
    const want = [
      { id: 'session', label: '5-hour', usedPct: 30, resetsAt: '2026-12-09T15:00:00.000Z' },
      { id: 'weekly', label: '7-day', usedPct: 5, resetsAt: '2026-12-15T00:00:00.000Z' },
    ];
    expect(readAcpUsage({ rateLimits: limits }, 'codex-acp')?.windows).toEqual(want);
    expect(readAcpUsage(limits, 'codex-acp')?.windows).toEqual(want);
  });

  it('Codex windows ride in usage_update._meta.codex.rateLimits (windowMinutes), as the mock sends them', () => {
    const r = readAcpUsage(
      {
        sessionUpdate: 'usage_update',
        used: 138400,
        size: 272000,
        _meta: {
          codex: {
            rateLimits: {
              primary: { usedPercent: 56, windowMinutes: 300, resetsAt: '2026-12-09T15:00:00Z' },
              secondary: { usedPercent: 31, windowMinutes: 10080, resetsAt: '2026-12-15T00:00:00Z' },
              planType: 'plus',
            },
          },
        },
      },
      'codex-acp',
      NOW,
    );
    expect(r?.context).toEqual({ usedTokens: 138400, limitTokens: 272000 });
    expect(r?.windows?.map((w) => [w.id, w.label, w.usedPct])).toEqual([
      ['session', '5-hour', 56],
      ['weekly', '7-day', 31],
    ]);
  });

  it('Gemini CLI: tokens only, windows and spend stripped', () => {
    expect(
      readAcpUsage({ usage: { promptTokenCount: 800, totalTokenCount: 900 } }, 'gemini-cli-acp'),
    ).toEqual({
      source: 'acp-usage',
      context: { usedTokens: 800 },
    });
    const env: UsageEnvelope = {
      kind: 'usage',
      windows: [{ id: 'session', label: 'x', usedPct: 10 }],
      spend: { session: 1, currency: 'USD' },
    };
    expect(readAcpUsage(env, 'gemini-cli-acp')).toBeNull();
  });

  it('Kimi: context only (from its /usage), never windows', () => {
    const r = readAcpUsage({ sessionUpdate: 'usage_update', used: 1, size: 2 }, 'kimi-acp');
    expect(r?.context).toBeTruthy();
    expect(r?.windows).toBeUndefined();
    expect(
      readAcpUsage({ kind: 'usage', windows: [{ id: '5h', label: '5h', usedPct: 3 }] }, 'kimi-acp'),
    ).toBeNull();
  });

  it('limit hit: explicit limit hits keep the CLI message and 429s are ignored', () => {
    expect(
      readAcpUsage(
        { limitHit: { windowId: 'weekly', message: 'Weekly limit reached', resetsAt: 1_800_000_000 } },
        'codex-acp',
      ),
    ).toEqual({
      source: 'acp-usage',
      limitHit: {
        windowId: 'weekly',
        message: 'Weekly limit reached',
        resetsAt: new Date(1.8e12).toISOString(),
      },
    });
    expect(
      readAcpUsage(
        { error: { code: 429, message: 'Rate limited, retry later', retryAfter: 60 } },
        'claude-acp',
        NOW,
      ),
    ).toBeNull();
  });

  it('generic envelope', () => {
    const env: UsageEnvelope = {
      kind: 'usage',
      windows: [{ id: 'session', label: '5-hour', usedPct: 91, resetsAt: '2026-12-09T15:00:00Z' }],
      context: { usedTokens: 10, limitTokens: 100 },
      cache: 'cold',
      spend: { month: 12, budget: 50, currency: 'USD' },
    };
    expect(readAcpUsage(env, 'codex-acp')).toEqual({
      source: 'acp-usage',
      windows: [{ id: 'session', label: '5-hour', usedPct: 91, resetsAt: '2026-12-09T15:00:00.000Z' }],
      context: { usedTokens: 10, limitTokens: 100 },
      cache: 'cold',
      spend: { month: 12, budget: 50, currency: 'USD' },
    });
  });

  it('unknown shapes are dropped, never guessed', () => {
    expect(readAcpUsage({ foo: 1 }, 'codex-acp')).toBeNull();
    expect(readAcpUsage({ kind: 'usage', windows: 'nope' }, 'codex-acp')).toBeNull();
    expect(readAcpUsage(42, 'codex-acp')).toBeNull();
  });
});
