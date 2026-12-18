import type { AgentBackendInfo } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { checkSummary, connectHint, connectState, loginCommandFor, statusText } from './AgentConnect.tsx';

const base = {
  provider: 'claude',
  backend: 'claude-native',
  installed: true,
  modes: [],
  capabilities: { nestedSubagents: false, resume: false, list: false, fork: false, hub: false },
  login: { status: 'signed-out', method: null },
} as AgentBackendInfo;

describe('agent connection state', () => {
  it('not installed offers install', () => {
    const i = { ...base, installed: false };
    expect(connectState(i)).toBe('missing');
    expect(statusText(i)).toBe('not installed');
  });

  it('signed out Claude native signs in with `claude auth login` when the daemon reports no command', () => {
    expect(connectState(base)).toBe('signed-out');
    expect(statusText(base)).toBe('installed, not signed in');
    expect(loginCommandFor(base)).toEqual(['claude', 'auth', 'login']);
  });

  it('the daemon-reported command wins', () => {
    expect(loginCommandFor({ ...base, loginCommand: ['claude', 'setup-token'] })).toEqual([
      'claude',
      'setup-token',
    ]);
  });

  it('API-key-only backend with no key has no sign-in button', () => {
    const i = { ...base, backend: 'claude-acp' } as AgentBackendInfo;
    expect(connectState(i)).toBe('no-cli-login');
  });

  it('signed in shows method and plan', () => {
    const i = { ...base, login: { status: 'signed-in', method: 'native', plan: 'Max' } } as AgentBackendInfo;
    expect(connectState(i)).toBe('ok');
    expect(statusText(i)).toBe('signed in · subscription · Max');
  });
});

describe('connect feedback', () => {
  const info = (provider: string, backend: string, installed: boolean, status: string) =>
    ({ ...base, provider, backend, installed, login: { status, method: null } }) as AgentBackendInfo;

  it('Re-check all sums up per agent: ready, needs a sign-in, not installed', () => {
    const list = [
      info('claude', 'claude-native', true, 'signed-in'),
      info('claude', 'claude-acp', false, 'signed-out'),
      info('codex', 'codex-acp', true, 'signed-out'),
      info('kimi', 'kimi-acp', false, 'signed-out'),
    ];
    expect(checkSummary(list)).toBe('Checked: 1 ready · 1 needs a sign-in · 1 not installed');
    expect(checkSummary([])).toBe('Checked: no agents found');
  });

  it('a waiting row says what happens, and when stuck what to do', () => {
    expect(connectHint({ kind: 'install' }, 'Codex')).toContain('Installing Codex in the terminal below');
    expect(connectHint({ kind: 'sign-in' }, 'Codex')).toContain('in your browser');
    expect(connectHint({ kind: 'sign-in', stalled: true }, 'Codex')).toContain('try again');
    expect(connectHint({ kind: 'install', stalled: true }, 'Codex')).toContain('still not installed');
  });
});
