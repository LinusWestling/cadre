import type {
  AgentBackendInfo,
  BackendId,
  ProviderId,
  ProviderUsage,
  SessionSummary,
} from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { readAcpUsage } from '../src/modules/usage/acp.ts';
import { type Clock, isWindowStale, UsageStore, WINDOW_MAX_AGE_MS } from '../src/modules/usage/store.ts';

const T0 = Date.parse('2026-12-09T12:00:00Z');

function fakeClock(start = T0) {
  let now = start;
  let timers: Array<{ at: number; fn: () => void; id: number }> = [];
  let ids = 0;
  const clock: Clock = {
    now: () => now,
    setTimeout: (fn, ms) => {
      ids += 1;
      timers.push({ at: now + ms, fn, id: ids });
      return ids;
    },
    clearTimeout: (h) => {
      timers = timers.filter((t) => t.id !== h);
    },
  };
  const advance = (ms: number) => {
    const end = now + ms;
    for (;;) {
      const due = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      timers = timers.filter((t) => t !== due);
      now = due.at;
      due.fn();
    }
    now = end;
  };
  return { clock, advance };
}

function setup(login: Partial<Record<BackendId, AgentBackendInfo['login']>> = {}) {
  const sessions = new Map<string, SessionSummary>();
  const reg = {
    get: (id: string) => sessions.get(id),
    probeAll: async () =>
      Object.entries(login).map(
        ([backend, l]) => ({ backend, login: l, installed: true }) as AgentBackendInfo,
      ),
  };
  const events: ProviderUsage[] = [];
  const { clock, advance } = fakeClock();
  const store = new UsageStore(reg, { emit: (_t, d) => events.push(d as ProviderUsage) }, clock);
  const add = (id: string, provider: ProviderId, backend: BackendId) =>
    sessions.set(id, { id, provider, backend } as SessionSummary);
  const byId = (p: ProviderId) => store.snapshot().find((u) => u.provider === p)!;
  return { store, events, advance, add, byId, sessions };
}

describe('UsageStore', () => {
  it('snapshot has all providers; nothing reported ⇒ n/a with a reason', () => {
    const { store } = setup();
    const snap = store.snapshot();
    expect(snap.map((u) => u.provider)).toEqual([
      'claude',
      'codex',
      'gemini',
      'kimi',
      'minimax',
      'grok',
      'muse',
      'copilot',
      'mistral',
    ]);
    for (const u of snap) {
      expect(u.available).toBe(false);
      expect(u.unavailableReason).toBeTruthy();
      expect(u.login).toEqual({ status: 'unknown', method: null });
    }
  });

  it('shows MiniMax session context separately from plan windows', () => {
    const { store, add, byId } = setup();
    add('mx', 'minimax', 'minimax-acp');
    store.report(
      { sessionId: 'mx', provider: 'minimax', backend: 'minimax-acp' },
      readAcpUsage({ sessionUpdate: 'usage_update', used: 15, size: 512_000 }, 'minimax-acp')!,
    );
    expect(byId('minimax')).toMatchObject({
      available: true,
      windows: [],
      bySession: { mx: { context: { usedTokens: 15, limitTokens: 512_000 } } },
    });
  });

  it('kimi: says why before its first reply, then shows the context it reported', () => {
    const { store, add, byId } = setup();
    add('k', 'kimi', 'kimi-acp');
    expect(byId('kimi').unavailableReason).toMatch(/has not reported usage yet/);
    store.report(
      { sessionId: 'k', provider: 'kimi', backend: 'kimi-acp' },
      { source: 'acp-usage', context: { usedTokens: 5 } },
    );
    expect(byId('kimi').available).toBe(true);
  });

  it('codex windows + per-session context; spend only for api-key login', async () => {
    const { store, add, byId } = setup({
      'codex-acp': { status: 'signed-in', method: 'subscription', plan: 'Plus' },
    });
    await store.refreshLogin();
    add('s1', 'codex', 'codex-acp');
    const s = { sessionId: 's1', provider: 'codex' as const, backend: 'codex-acp' as const };
    store.report(
      s,
      readAcpUsage({ rateLimits: { primary: { usedPercent: 40, windowDurationMins: 300 } } }, 'codex-acp')!,
    );
    store.report(
      s,
      readAcpUsage(
        { sessionUpdate: 'usage_update', used: 10, size: 100, cost: { amount: 2, currency: 'USD' } },
        'codex-acp',
      )!,
    );
    const u = byId('codex');
    expect(u.available).toBe(true);
    expect(u.login.plan).toBe('Plus');
    expect(u.windows).toEqual([
      { id: 'session', label: '5-hour', usedPct: 40, asOf: new Date(T0).toISOString() },
    ]);
    expect(u.bySession?.s1?.context).toEqual({ usedTokens: 10, limitTokens: 100 });
    expect(u.spend).toBeUndefined();
    expect(u.bySession?.s1?.spend).toBeUndefined();
  });

  it('api-key login surfaces spend', async () => {
    const { store, add, byId } = setup({ 'claude-native': { status: 'signed-in', method: 'api-key' } });
    await store.refreshLogin();
    add('c', 'claude', 'claude-native');
    store.report(
      { sessionId: 'c', provider: 'claude', backend: 'claude-native' },
      { source: 'claude-statusline', spend: { session: 0.5, currency: 'USD' } },
      { needsSession: true },
    );
    expect(byId('claude').spend).toEqual({ session: 0.5, currency: 'USD' });
    expect(byId('claude').bySession?.c?.spend).toBe(0.5);
  });

  it('probeAll throwing leaves login unknown', async () => {
    const store = new UsageStore(
      {
        get: () => undefined,
        probeAll: async () => {
          throw new Error('not_implemented');
        },
      },
      null,
    );
    await store.refreshLogin();
    expect(store.build('claude').login.status).toBe('unknown');
    store.dispose();
  });

  it('status-line files only count once the session exists', () => {
    const { store, add, byId } = setup();
    store.report(
      { sessionId: 'later', provider: 'claude', backend: 'claude-native' },
      { source: 'claude-statusline', context: { usedTokens: 3 } },
      { needsSession: true },
    );
    expect(byId('claude').available).toBe(false);
    add('later', 'claude', 'claude-native');
    expect(byId('claude').bySession?.later?.context).toEqual({ usedTokens: 3 });
  });

  it('limitHit from a full window is set, then cleared and the window becomes unknown when the reset passes', () => {
    const { store, add, byId, advance, events } = setup();
    add('s', 'codex', 'codex-acp');
    const resetsAt = new Date(T0 + 60_000).toISOString();
    store.report(
      { sessionId: 's', provider: 'codex', backend: 'codex-acp' },
      { source: 'acp-quota', windows: [{ id: 'session', label: '5-hour', usedPct: 100, resetsAt }] },
    );
    expect(byId('codex').limitHit).toEqual({ windowId: 'session', resetsAt });
    advance(61_000);
    const u = byId('codex');
    expect(u.limitHit).toBeUndefined();
    expect(u.windows).toEqual([
      {
        id: 'session',
        label: '5-hour',
        usedPct: null,
        resetsAt,
        asOf: new Date(T0).toISOString(),
        stale: true,
      },
    ]);
    expect(events.at(-1)?.windows).toEqual(u.windows);
    // the expiry timer announced the change by itself
    expect(events.at(-1)?.limitHit).toBeUndefined();
    expect(events.filter((e) => e.provider === 'codex' && e.limitHit)).toHaveLength(1);
  });

  it('a stale reading becomes unknown on its own even while session context updates', () => {
    const { store, add, byId, advance, events } = setup();
    add('k', 'kimi', 'kimi-acp');
    const session = { sessionId: 'k', provider: 'kimi', backend: 'kimi-acp' } as const;
    const window = { id: 'session', label: '5-hour', usedPct: 0 };
    store.report(session, { source: 'acp-quota', windows: [window] });
    advance(WINDOW_MAX_AGE_MS - 1000);
    store.report(session, { source: 'acp-usage', context: { usedTokens: 10 } });
    advance(1000);
    expect(byId('kimi').windows[0]).toMatchObject({
      usedPct: null,
      stale: true,
      asOf: new Date(T0).toISOString(),
    });
    expect(events.at(-1)?.windows).toEqual(byId('kimi').windows);
    store.report(session, { source: 'acp-quota', windows: [window] });
    expect(byId('kimi').windows[0]).toEqual({
      ...window,
      asOf: new Date(T0 + WINDOW_MAX_AGE_MS).toISOString(),
    });
  });

  it('keeps the last number of an old reading for display until its window resets', () => {
    const { store, add, byId, advance } = setup();
    add('s', 'claude', 'claude-native');
    const resetsAt = new Date(T0 + 60 * 60_000).toISOString();
    store.report(
      { sessionId: 's', provider: 'claude', backend: 'claude-native' },
      { source: 'claude-statusline', windows: [{ id: 'session', label: '5-hour', usedPct: 44, resetsAt }] },
    );
    advance(WINDOW_MAX_AGE_MS + 60_000);
    expect(byId('claude').windows[0]).toMatchObject({ usedPct: null, stale: true, lastPct: 44, resetsAt });
    advance(60 * 60_000);
    expect(byId('claude').windows[0]).toMatchObject({ usedPct: null, stale: true });
    expect(byId('claude').windows[0]).not.toHaveProperty('lastPct');
  });

  it('a Kimi limit notice overrides earlier quota and survives context-only updates', () => {
    const { store, add, advance, byId, events } = setup();
    add('k', 'kimi', 'kimi-acp');
    const session = { sessionId: 'k', provider: 'kimi', backend: 'kimi-acp' } as const;
    store.report(session, { source: 'acp-quota', windows: [{ id: 'session', label: '5-hour', usedPct: 0 }] });
    advance(1000);
    const message = "You've reached your 5-hour usage limit";
    store.report(session, readAcpUsage({ message }, 'kimi-acp')!);
    expect(events.at(-1)?.limitHit).toEqual({ windowId: 'session', message });
    expect(byId('kimi').windows[0]?.usedPct).toBeNull();
    advance(1000);
    store.report(session, { source: 'acp-usage', context: { usedTokens: 10 } });
    expect(byId('kimi').limitHit?.message).toBe(message);
    const windows = [{ id: 'session', label: '5-hour', usedPct: 0 }];
    store.report(session, { source: 'acp-quota', windows }, { at: T0 + 500 });
    expect(byId('kimi').limitHit?.message).toBe(message);
    store.report(session, { source: 'acp-quota', windows });
    expect(byId('kimi').limitHit).toBeUndefined();
    expect(byId('kimi').windows[0]?.usedPct).toBe(0);
  });

  it('explicit limitHit keeps the CLI message and clears on reset', () => {
    const { store, add, byId, advance } = setup();
    add('s', 'claude', 'claude-acp');
    store.report(
      { sessionId: 's', provider: 'claude', backend: 'claude-acp' },
      readAcpUsage(
        { error: { kind: 'usage_limit', message: 'Usage limit reached', retryAfter: 30 } },
        'claude-acp',
        T0,
      )!,
    );
    expect(byId('claude').limitHit?.message).toBe('Usage limit reached');
    expect(byId('claude').available).toBe(true);
    advance(31_000);
    expect(byId('claude').limitHit).toBeUndefined();
  });

  it('emits only on change, coalesced to ≤ 4/s', () => {
    const { store, add, events, advance } = setup();
    add('s', 'gemini', 'gemini-cli-acp');
    const s = { sessionId: 's', provider: 'gemini' as const, backend: 'gemini-cli-acp' as const };
    for (let i = 1; i <= 10; i++) store.report(s, { source: 'acp-usage', context: { usedTokens: i } });
    expect(events).toHaveLength(1);
    advance(250);
    expect(events).toHaveLength(2);
    expect(events.at(-1)?.context).toEqual({ usedTokens: 10 });
    store.changed('gemini');
    advance(1000);
    expect(events).toHaveLength(2);
  });
});

it('a reset or the maximum reading age independently makes a quota window stale', () => {
  const window = { id: 'session', label: '5-hour', usedPct: 0 };
  expect(isWindowStale(window, T0, T0 + WINDOW_MAX_AGE_MS - 1)).toBe(false);
  expect(isWindowStale(window, T0, T0 + WINDOW_MAX_AGE_MS)).toBe(true);
  expect(isWindowStale({ ...window, resetsAt: new Date(T0 + 1).toISOString() }, T0, T0 + 1)).toBe(true);
});
