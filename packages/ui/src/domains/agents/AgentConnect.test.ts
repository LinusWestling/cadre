import type { AgentBackendInfo } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import {
  checkSummary,
  closesPrevious,
  commandFailure,
  connectHint,
  connectState,
  installerFor,
  loginCommandFor,
  loginUnconfirmed,
  snapshotOutcome,
  statusText,
} from './connectLogic.ts';

const base = {
  provider: 'claude',
  backend: 'claude-native',
  installed: true,
  modes: [],
  capabilities: { nestedSubagents: false, resume: false, list: false, fork: false, hub: false },
  login: { status: 'signed-out', method: null },
} as AgentBackendInfo;

describe('agent connection state', () => {
  it('only accepts an unconfirmed CLI login after a successful exit, never while polling', () => {
    const info: AgentBackendInfo = {
      ...base,
      backend: 'copilot-acp',
      provider: 'copilot',
      login: { status: 'unknown', method: null },
    };
    expect(loginUnconfirmed(info, false)).toBe(false);
    expect(loginUnconfirmed(info, true)).toBe(true);
    expect(loginUnconfirmed({ ...info, login: base.login }, true)).toBe(false);
    expect(loginUnconfirmed({ ...info, error: 'broken' }, true)).toBe(false);
    expect(loginUnconfirmed({ ...info, backend: 'codex-acp' }, true)).toBe(false);
  });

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

it('reports distinct install failures without treating output as success', () => {
  expect(commandFailure('install', 127, '')).toContain('Node.js');
  expect(commandFailure('install', 1, 'npm error code EACCES')).toContain('user-owned npm prefix');
  expect(commandFailure('install', 1, 'getaddrinfo ENOTFOUND')).toContain('internet connection');
  expect(commandFailure('install', null, '')).toBe('Installation stopped.');
  expect(commandFailure('sign-in', 1, '')).toContain('exited with code 1');
});

it('describes the installer selected for the daemon platform', () => {
  expect(installerFor('mistral-acp', 'win32').scope).toContain('Install uv first');
  expect(installerFor('mistral-acp', 'linux').scope).toContain('provider’s installer');
  expect(installerFor('claude-native', 'win32').scope).toContain('npm installs the CLI globally');
});

describe('setup command watch', () => {
  const sign = { backend: 'claude-native', kind: 'sign-in', repoId: 'r1' } as const;

  it('lets a retry in the same project replace its terminal, and closes one from another project', () => {
    expect(closesPrevious(sign, sign)).toBe(false);
    expect(closesPrevious(sign, { ...sign, repoId: 'r2' })).toBe(true);
    expect(closesPrevious(sign, { ...sign, kind: 'install' })).toBe(true);
    expect(closesPrevious({ ...sign, error: 'failed' }, { ...sign, repoId: 'r2' })).toBe(false);
    expect(closesPrevious(undefined, sign)).toBe(false);
  });

  it('keeps watching when the snapshot failed, and completes with an exit code kept while disconnected', () => {
    expect(snapshotOutcome(null)).toEqual({ done: false });
    expect(snapshotOutcome({ info: { alive: true } })).toEqual({ done: false });
    expect(snapshotOutcome({ info: { alive: false, command: { exitCode: 0 } } })).toEqual({
      done: true,
      exitCode: 0,
    });
    expect(snapshotOutcome({ info: { alive: false } })).toEqual({ done: true, exitCode: null });
  });
});
