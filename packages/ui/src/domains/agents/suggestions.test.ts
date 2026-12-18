import { type AgentBackendInfo, PROVIDERS, type ProviderId, type ProviderUsage } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { agentChoices, type Preferences, parsePreferences } from './suggestions.ts';

const now = Date.parse('2026-01-15T12:00Z');
const expired = '2026-01-15T11:00Z';
const providers = ['claude', 'codex'] as const;
const prefs: Preferences = { preferred: { Review: 'codex' }, reserves: { codex: 20 } };

function ready(provider: ProviderId): AgentBackendInfo {
  return {
    provider,
    backend: PROVIDERS[provider].backends[0]!,
    installed: true,
    login: { status: 'signed-in', method: 'subscription' },
    modes: [],
    capabilities: { nestedSubagents: false, resume: false, list: false, fork: false, hub: true },
  };
}

function report(provider: ProviderId, usedPct: number | null): ProviderUsage {
  const { backend, login } = ready(provider);
  return {
    provider,
    backend,
    login,
    source: 'acp-quota',
    available: true,
    updatedAt: new Date(now).toISOString(),
    windows: [{ id: 'weekly', label: 'Weekly', usedPct }],
  };
}

describe('agent suggestions', () => {
  it('only honors a preference for its role, retaining the manual list and order through updates', () => {
    const usage = [report('claude', 10), report('codex', 26)];
    const build = agentChoices(providers, ready, usage, 'Build', prefs, now);
    const review = agentChoices(providers, ready, usage, 'Review', prefs, now);
    expect(build.map((r) => r.suggested)).toEqual([true, false]);
    expect(review.map((r) => r.provider)).toEqual(providers);
    expect(review[1]).toMatchObject({
      suggested: true,
      reason: 'Your review preference · 74% left · Weekly',
    });
    const updated = agentChoices(providers, ready, [report('codex', 92)], 'Review', prefs, now);
    expect(updated.map((r) => r.provider)).toEqual(providers);
    expect(updated[1]).toMatchObject({ suggested: false, below: true, left: 8 });
    expect(updated[1]?.reason).toContain('below your 20% reserve');
    expect(updated[0]).toMatchObject({
      suggested: true,
      left: null,
      reason: 'Signed in · usage unavailable',
    });
  });

  it('uses the tightest current window and allows the exact reserve', () => {
    const u = report('codex', 10);
    u.windows.push({ id: 'session', label: 'Session', usedPct: 80, resetsAt: '2026-01-15T15:00Z' });
    const row = agentChoices(providers, ready, [u], 'Review', prefs, now)[1];
    expect(row).toMatchObject({ suggested: true, left: 20, below: false });
    expect(row?.reason).toContain('20% left until');
  });

  it('never counts stale, reset, unavailable or missing readings as empty', () => {
    const stale = report('codex', 100);
    stale.windows[0]!.stale = true;
    const reset = report('codex', 100);
    reset.windows[0]!.resetsAt = expired;
    reset.limitHit = { windowId: 'weekly', resetsAt: expired };
    for (const usage of [
      [],
      [stale],
      [reset],
      [report('codex', null)],
      [{ ...report('codex', 100), available: false }],
    ]) {
      const row = agentChoices(providers, ready, usage, 'Review', prefs, now)[1];
      expect(row).toMatchObject({ left: null, below: false, suggested: true });
      expect(row?.reason).toContain('usage unavailable');
    }
  });

  it('does not apply the limits of a different backend to the manual backend', () => {
    const alternate = { ...ready('claude'), backend: 'claude-acp' as const };
    const [row] = agentChoices(['claude'], () => alternate, [report('claude', 100)], 'Plan', prefs, now);
    expect(row).toMatchObject({ suggested: true, left: null });
  });

  it('does not suggest a provider with an explicit limit or zero capacity, even without a reserve', () => {
    const hit = report('codex', null);
    hit.limitHit = { windowId: 'weekly' };
    const rows = agentChoices(providers, ready, [report('claude', 100), hit], 'Review', prefs, now);
    expect(rows.some((r) => r.suggested)).toBe(false);
    expect(rows[1]?.reason).toContain('Limit reached');
  });

  it('keeps unavailable agents out of recommendations, even when preferred', () => {
    for (const info of [
      undefined,
      { ...ready('codex'), installed: false },
      { ...ready('codex'), error: 'failed' },
      ...(['expired', 'signed-out', 'unknown'] as const).map((status) => ({
        ...ready('codex'),
        login: { status, method: null },
      })),
    ]) {
      const rows = agentChoices(
        providers,
        (p) => (p === 'codex' ? info : ready(p)),
        [report('codex', 5)],
        'Review',
        prefs,
        now,
      );
      expect(rows.map((r) => r.suggested)).toEqual([true, false]);
    }
  });

  it('does not rank several unknown quotas without a role preference', () => {
    expect(agentChoices(providers, ready, [], 'Plan', prefs, now).some((r) => r.suggested)).toBe(false);
  });

  it('validates device preferences', () => {
    expect(parsePreferences('bad json')).toEqual({ preferred: {}, reserves: {} });
    expect(
      parsePreferences(
        JSON.stringify({
          preferred: { Review: 'codex', Build: 'old', Other: 'claude' },
          reserves: { codex: 20, claude: -1, gemini: 101, kimi: '10' },
        }),
      ),
    ).toEqual(prefs);
  });
});
