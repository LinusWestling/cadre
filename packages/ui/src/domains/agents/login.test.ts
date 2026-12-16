import type { AgentBackendInfo, BackendId, ProviderId, SessionSummary } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import {
  type LoginNotice,
  loginExpiryKey,
  loginNoticeDismissed,
  loginNotices,
  loginNoticeText,
} from './login.ts';

const at = (hour: number, minute = 0) => new Date(2026, 11, 16, hour, minute);
const now = at(3);

const session = (id: string, over: Partial<SessionSummary> = {}): SessionSummary => ({
  id,
  repoId: 'r',
  worktreePath: '/r',
  provider: 'claude',
  backend: 'claude-native',
  title: id,
  state: 'login-needed',
  mode: 'ask',
  origin: 'user',
  depth: 0,
  autoDelegate: false,
  loginNeededAt: at(2).toISOString(),
  createdAt: at(1).toISOString(),
  updatedAt: at(2).toISOString(),
  ...over,
});

const agent = (
  backend: BackendId,
  provider: ProviderId,
  status: AgentBackendInfo['login']['status'],
  expiresAt?: string,
): AgentBackendInfo => ({
  backend,
  provider,
  installed: true,
  login: { status, method: 'subscription', ...(expiresAt ? { expiresAt } : {}) },
  modes: [],
  capabilities: {
    nestedSubagents: false,
    resume: true,
    list: true,
    fork: false,
    hub: false,
  },
});

describe('loginNotices', () => {
  it('groups active sessions by provider, ignores archived and CLI sub-agents, and keeps the earliest time', () => {
    const sessions = [
      session('later', { loginNeededAt: at(2, 30).toISOString() }),
      session('first'),
      session('archived', { archived: true }),
      session('subagent', { origin: 'subagent' }),
    ];
    const notices = loginNotices(sessions, [agent('claude-native', 'claude', 'signed-out')], now.getTime());
    expect(notices).toEqual([
      {
        kind: 'needed',
        provider: 'claude',
        backend: 'claude-native',
        count: 2,
        since: at(2).toISOString(),
      },
    ]);
    const needed = notices[0] as Extract<LoginNotice, { kind: 'needed' }>;
    expect(loginNoticeText(needed)).toBe('Claude Code needs you to log in. 2 sessions are paused.');
    expect(loginNoticeText({ ...needed, count: 1 })).toBe(
      'Claude Code needs you to log in. 1 session is paused.',
    );
  });

  it('warns only for a signed-in login that expires inside the next 24 hours', () => {
    const agents = [
      agent('claude-native', 'claude', 'signed-in', at(4, 25).toISOString()),
      agent('codex-acp', 'codex', 'signed-in', at(3).toISOString()),
      agent('gemini-cli-acp', 'gemini', 'signed-in', at(3, 1).toISOString()),
      agent('kimi-acp', 'kimi', 'signed-out', at(4).toISOString()),
    ];
    const notices = loginNotices([], agents, now.getTime());
    expect(notices.map((n) => n.provider)).toEqual(['gemini', 'claude']);
    expect(loginNoticeText(notices[1] as LoginNotice, now)).toBe(
      `Claude Code's login runs out today at ${at(4, 25).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })}. Log in now so your agents are not interrupted.`,
    );
    const exactDay = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();
    expect(
      loginNotices([], [agent('claude-native', 'claude', 'signed-in', exactDay)], now.getTime()),
    ).toEqual([]);
  });

  it('suppresses expiry warnings while any session of that provider needs login', () => {
    const agents = [agent('claude-native', 'claude', 'signed-in', at(4).toISOString())];
    expect(loginNotices([session('archived', { archived: true })], agents, now.getTime())).toEqual([]);
    expect(loginNotices([session('subagent', { origin: 'subagent' })], agents, now.getTime())).toEqual([]);
  });

  it('uses one notice per provider when several backends expire', () => {
    const agents = [
      agent('claude-acp', 'claude', 'signed-in', at(5).toISOString()),
      agent('claude-native', 'claude', 'signed-in', at(4).toISOString()),
    ];
    expect(loginNotices([], agents, now.getTime())).toEqual([
      { kind: 'expiring', provider: 'claude', backend: 'claude-native', expiresAt: at(4).toISOString() },
    ]);
  });
});

describe('login expiry dismissal', () => {
  const notice: LoginNotice = {
    kind: 'expiring',
    provider: 'claude',
    backend: 'claude-native',
    expiresAt: at(4).toISOString(),
  };
  it('uses a stable provider key and remembers only the dismissed expiry', () => {
    expect(loginExpiryKey('claude')).toBe(loginExpiryKey('claude'));
    expect(loginExpiryKey('claude')).not.toBe(loginExpiryKey('codex'));
    expect(loginNoticeDismissed(notice, at(4).toISOString())).toBe(true);
    expect(loginNoticeDismissed(notice, at(5).toISOString())).toBe(false);
  });
});
