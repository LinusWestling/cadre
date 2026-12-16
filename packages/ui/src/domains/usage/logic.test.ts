import type {
  AgentBackendInfo,
  BackendId,
  ChatItem,
  ProviderId,
  ProviderUsage,
  SessionSummary,
} from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import {
  compactWindows,
  installedUsageRows,
  otherProviderAlert,
  planProgress,
  planStepText,
  selectUsageProvider,
  usageWindowText,
  withLastReading,
} from './logic.ts';

const backendFor: Record<ProviderId, BackendId> = {
  claude: 'claude-native',
  codex: 'codex-acp',
  gemini: 'gemini-cli-acp',
  kimi: 'kimi-acp',
  minimax: 'minimax-acp',
};

function agent(provider: ProviderId, over: Partial<AgentBackendInfo> = {}): AgentBackendInfo {
  return {
    backend: backendFor[provider],
    provider,
    installed: true,
    login: { status: 'signed-in', method: 'subscription' },
    modes: [],
    capabilities: { nestedSubagents: false, resume: true, list: true, fork: true, hub: true },
    ...over,
  };
}

function usage(provider: ProviderId, over: Partial<ProviderUsage> = {}): ProviderUsage {
  return {
    provider,
    backend: backendFor[provider],
    source: 'acp-quota',
    available: true,
    login: { status: 'signed-in', method: 'subscription' },
    windows: [],
    updatedAt: '2026-12-09T10:00:00Z',
    ...over,
  };
}

function session(provider: ProviderId, updatedAt: string): SessionSummary {
  return {
    id: `${provider}-${updatedAt}`,
    repoId: 'r',
    worktreePath: '/repo',
    provider,
    backend: backendFor[provider],
    title: provider,
    state: 'idle',
    mode: 'ask',
    origin: 'user',
    depth: 0,
    autoDelegate: false,
    createdAt: updatedAt,
    updatedAt,
  };
}

const window = (id: string, usedPct: number | null, resetsAt?: string) => ({
  id,
  label: id,
  usedPct,
  ...(resetsAt ? { resetsAt } : {}),
});

describe('provider selection', () => {
  it('follows the open session, then the most recently active session', () => {
    const sessions = [
      session('claude', '2026-12-09T10:00:00Z'),
      session('codex', '2026-12-09T11:00:00Z'),
      session('kimi', '2026-12-09T12:00:00Z'),
    ];
    expect(selectUsageProvider({ sessionId: sessions[0]!.id, sessions, usage: [] })).toBe('claude');
    expect(selectUsageProvider({ sessions, usage: [], provider: 'claude' })).toBe('kimi');
    expect(selectUsageProvider({ sessionId: 'loading', sessions, usage: [], provider: 'codex' })).toBe(
      'codex',
    );
  });

  it('uses recent usage only when there are no sessions', () => {
    const usageList = [
      usage('claude', { updatedAt: '2026-12-09T10:00:00Z' }),
      usage('codex', { updatedAt: '2026-12-09T11:00:00Z' }),
    ];
    expect(selectUsageProvider({ sessions: [], usage: usageList })).toBe('codex');
    expect(selectUsageProvider({ sessions: [], usage: [] })).toBe('claude');
  });
});

describe('compact windows', () => {
  it('keeps session and weekly together without duplicating weekly', () => {
    const u = usage('codex', { windows: [window('weekly', 48), window('session', 24)] });
    expect(compactWindows(u).map((w) => w.id)).toEqual(['session', 'weekly']);
  });

  it('uses monthly as the second window when a provider has no weekly window', () => {
    const u = usage('kimi', { windows: [window('monthly', 27), window('session', 16)] });
    expect(compactWindows(u).map((w) => w.id)).toEqual(['session', 'monthly']);
  });

  it('keeps unavailable percentages distinct from zero', () => {
    const u = usage('kimi', { windows: [window('monthly', null)] });
    expect(compactWindows(u)[0]?.usedPct).toBeNull();
    expect(usageWindowText(u.windows[0]!)).toBe('unknown');
    expect(usageWindowText(window('monthly', 0))).toBe('0%');
    expect(compactWindows(usage('kimi'))).toEqual([]);
  });
});

describe('installed provider rows', () => {
  it('derives rows from the provider catalog, including MiniMax', () => {
    const rows = installedUsageRows(
      [agent('minimax')],
      [usage('minimax', { windows: [window('monthly', 94)] })],
      90,
    );
    expect(rows.map((r) => r.provider)).toEqual(['minimax']);
    expect(rows[0]?.urgency).toBe('warning');
  });

  it('shows both MiniMax plan windows from a usage snapshot', () => {
    const snapshot = usage('minimax', {
      source: 'cli-command',
      windows: [
        { id: 'session', label: '5-hour', usedPct: 75, resetsAt: '2026-12-09T15:00:00Z' },
        { id: 'weekly', label: '7-day', usedPct: 32, resetsAt: '2026-12-16T11:00:00Z' },
      ],
    });
    const [row] = installedUsageRows([agent('minimax')], [snapshot], 90);
    expect(row?.usage?.windows).toHaveLength(2);
    expect(compactWindows(row?.usage).map((w) => [w.label, w.usedPct])).toEqual([
      ['5-hour', 75],
      ['7-day', 32],
    ]);
  });

  it('filters missing providers and orders limit, warning, sign-in, then highest usage', () => {
    const rows = installedUsageRows(
      [
        agent('claude'),
        agent('codex'),
        agent('gemini', { login: { status: 'signed-out', method: null } }),
        agent('kimi', { installed: false }),
      ],
      [
        usage('claude', { windows: [window('session', 30)] }),
        usage('codex', { windows: [window('weekly', 93)] }),
        usage('kimi', { windows: [window('monthly', 100)] }),
      ],
      90,
    );
    expect(rows.map((r) => r.provider)).toEqual(['codex', 'gemini', 'claude']);
    expect(rows.some((r) => r.provider === 'kimi')).toBe(false);
  });

  it('puts a limit before warnings and uses earliest reset to break equal usage', () => {
    const rows = installedUsageRows(
      [agent('claude'), agent('codex'), agent('kimi')],
      [
        usage('claude', { windows: [window('weekly', 95, '2026-12-11T00:00:00Z')] }),
        usage('codex', { windows: [window('weekly', 95, '2026-12-10T00:00:00Z')] }),
        usage('kimi', {
          windows: [window('monthly', 20)],
          limitHit: { windowId: 'monthly', resetsAt: '2026-12-12T00:00:00Z' },
        }),
      ],
      90,
    );
    expect(rows.map((r) => r.provider)).toEqual(['kimi', 'codex', 'claude']);
  });

  it('retains every installed harness and alerts only for another provider over threshold', () => {
    const agents = [
      agent('claude'),
      agent('claude', { backend: 'claude-acp', login: { status: 'signed-out', method: null } }),
      agent('codex'),
      agent('gemini', { login: { status: 'signed-out', method: null } }),
    ];
    const rows = installedUsageRows(agents, [usage('codex', { windows: [window('weekly', 92)] })], 90);
    expect(rows.find((r) => r.provider === 'claude')?.backends).toHaveLength(2);
    expect(otherProviderAlert(rows, 'claude')?.provider).toBe('codex');
    expect(otherProviderAlert(rows, 'codex')).toBeUndefined();
  });
});

const plan = (...entries: [string, 'pending' | 'in_progress' | 'completed', string?][]): ChatItem => ({
  kind: 'plan',
  id: 'p',
  at: '2026-12-09T10:00:01Z',
  entries: entries.map(([content, status, activeForm]) => ({
    content,
    status,
    ...(activeForm ? { activeForm } : {}),
  })),
});

describe('plan progress', () => {
  it('uses the newest plan and labels its in-progress step', () => {
    const progress = planProgress([
      plan(['Old', 'in_progress']),
      plan(['Read code', 'completed'], ['Run tests', 'in_progress', 'Running tests'], ['Ship', 'pending']),
    ]);
    expect(progress).toMatchObject({ done: 1, total: 3, current: 1, title: 'Running tests' });
    expect(planStepText(progress)).toBe('Step 2/3 · Running tests');
  });

  it('falls back to the first pending step and handles empty or complete plans', () => {
    expect(planStepText(planProgress([plan(['Done', 'completed'], ['Next', 'pending'])]))).toBe(
      'Step 2/2 · Next',
    );
    expect(planStepText(planProgress([plan(['Done', 'completed'])]))).toBeUndefined();
    expect(planProgress([plan()])).toBeUndefined();
  });
});

describe('withLastReading', () => {
  const usage = (w: object) =>
    ({ provider: 'claude', windows: [{ id: 'session', label: '5-hour', ...w }] }) as never;

  it('shows the last number of an old reading, still marked stale', () => {
    expect(withLastReading(usage({ usedPct: null, stale: true, lastPct: 44 })).windows[0]).toMatchObject({
      usedPct: 44,
      stale: true,
    });
  });

  it('leaves current and unknown windows alone', () => {
    for (const w of [{ usedPct: 10 }, { usedPct: null, stale: true }]) {
      const u = usage(w);
      expect(withLastReading(u)).toBe(u);
    }
  });
});
