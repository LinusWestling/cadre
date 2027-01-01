import type { AgentBackendInfo, BackendId, LoginStatus, ProviderId, Settings } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { projectOpenParams } from '../git/open.ts';
import {
  ACCOUNT_OPTIONS,
  crashQuestion,
  firstTaskResult,
  needsSetup,
  readyForProvider,
  recommendAgent,
  STARTER_TASK,
  setupFallback,
  setupReady,
} from './logic.ts';

const agent = (
  provider: ProviderId,
  backend: BackendId,
  status: LoginStatus,
  installed = true,
): AgentBackendInfo => ({
  provider,
  backend,
  installed,
  login: { status, method: null },
  modes: [],
  capabilities: { nestedSubagents: false, resume: false, list: false, fork: false, hub: false },
});

it('asks about crash reports only with a connection, so that a failed one shows how to recover', () => {
  expect(crashQuestion(true, false, false)).toBeNull();
  expect(crashQuestion(true, false, true)).toBeNull();
  expect(crashQuestion(true, true, false)).toBe('wait');
  expect(crashQuestion(true, true, true)).toBe('ask');
  expect(crashQuestion(false, true, true)).toBeNull();
});

describe('desktop setup', () => {
  it.each(['grok', 'muse', 'copilot', 'mistral'] as const)(
    'offers %s when ACP has no login check',
    (provider) => {
      const backend = `${provider}-acp` as const;
      expect(ACCOUNT_OPTIONS.some((option) => option.id === backend)).toBe(true);
      expect(setupReady(agent(provider, backend, 'unknown'))).toBe(true);
      expect(setupReady(agent(provider, backend, 'signed-out'))).toBe(false);
      expect(setupReady({ ...agent(provider, backend, 'unknown'), error: 'Cannot initialize' })).toBe(false);
    },
  );

  it('resumes with a saved project until setup is explicitly finished', () => {
    expect(needsSetup(true, false, false)).toBe(true);
    expect(needsSetup(true, false, true)).toBe(true);
    expect(needsSetup(true, true, true)).toBe(false);
    expect(needsSetup(false, false, true)).toBe(false);
    expect(needsSetup(true, undefined, false)).toBe(true);
  });

  it('opens a repository or a plain folder through the same action', () => {
    expect(projectOpenParams('/work/scratch')).toEqual({ path: '/work/scratch', folder: true });
  });

  it('recommends an explicit account even before its CLI is installed', () => {
    const claude = agent('claude', 'claude-native', 'signed-in');
    const codex = agent('codex', 'codex-acp', 'unknown', false);
    expect(recommendAgent([claude, codex], undefined, undefined, 'codex-acp')).toBe(codex);
  });

  it('prefers the configured ready agent, then last used and then an existing CLI', () => {
    const claude = agent('claude', 'claude-native', 'signed-in');
    const codex = agent('codex', 'codex-acp', 'signed-in');
    const settings = { defaultProvider: 'codex', backends: {} } satisfies Pick<
      Settings,
      'defaultProvider' | 'backends'
    >;
    expect(recommendAgent([claude, codex], settings, 'claude')).toBe(codex);
    expect(recommendAgent([claude, codex], undefined, 'codex')).toBe(codex);
    const signedOut = agent('codex', 'codex-acp', 'signed-out');
    const missing = agent('claude', 'claude-native', 'unknown', false);
    expect(recommendAgent([missing, signedOut], undefined, undefined)).toBe(signedOut);
  });

  it('ignores a disabled backend during setup', () => {
    const claude = agent('claude', 'claude-native', 'signed-in');
    const codex = agent('codex', 'codex-acp', 'signed-out');
    const settings = {
      defaultProvider: 'claude',
      backends: { 'claude-native': { enabled: false } },
    } satisfies Pick<Settings, 'defaultProvider' | 'backends'>;
    expect(recommendAgent([claude, codex], settings, 'claude')).toBe(codex);
  });

  it('keeps unusable remembered backends out of the composer', () => {
    const waiting = [
      agent('claude', 'claude-native', 'signed-out'),
      agent('codex', 'codex-acp', 'unknown'),
      agent('claude', 'claude-acp', 'expired'),
    ];
    expect(readyForProvider(waiting, 'claude', 'claude-native')).toBeUndefined();
    const ready = agent('claude', 'claude-acp', 'signed-in');
    expect(readyForProvider([...waiting.slice(0, 2), ready], 'claude', 'claude-native')).toBe(ready);
  });

  it('only shows a result after the task has replied and reports edits even for the no-edit starter', () => {
    expect(STARTER_TASK.text).toContain('Do not edit files or run commands.');
    expect(firstTaskResult('idle', false, 0, true)).toBeNull();
    expect(firstTaskResult('running', true, 3, true)).toBeNull();
    expect(firstTaskResult('idle', true, 0, true)).toContain('No file edits were reported');
    expect(firstTaskResult('idle', true, 3, true)).toContain('files changed');
  });
});

describe('setup readiness and fallback', () => {
  it('counts an installed Gemini CLI as ready: it has no sign-in check, so its login stays unknown', () => {
    expect(setupReady(agent('gemini', 'gemini-cli-acp', 'unknown'))).toBe(true);
    expect(setupReady(agent('gemini', 'gemini-cli-acp', 'unknown', false))).toBe(false);
    expect(setupReady(agent('gemini', 'gemini-cli-acp', 'signed-out'))).toBe(false);
    expect(setupReady(agent('claude', 'claude-native', 'unknown'))).toBe(false);
  });

  it('never falls back to a saved account whose backend is disabled', () => {
    const off = { backends: { 'claude-native': { enabled: false } } } as unknown as Pick<
      Settings,
      'backends'
    >;
    expect(setupFallback('claude-native', off)).toBe('codex-acp');
    expect(setupFallback('kimi-acp', off)).toBe('kimi-acp');
    expect(setupFallback('', undefined)).toBe('claude-native');
  });
});
