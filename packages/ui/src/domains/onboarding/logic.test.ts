import type { AgentBackendInfo, BackendId, LoginStatus, ProviderId } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { projectOpenParams } from '../git/open.ts';
import { firstTaskResult, readyForProvider, STARTER_TASK, setupReady } from './logic.ts';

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

describe('desktop setup', () => {
  it.each(['grok', 'muse', 'copilot', 'mistral'] as const)(
    'offers %s when ACP has no login check',
    (provider) => {
      const backend = `${provider}-acp` as const;
      expect(setupReady(agent(provider, backend, 'unknown'))).toBe(true);
      expect(setupReady(agent(provider, backend, 'signed-out'))).toBe(false);
      expect(setupReady({ ...agent(provider, backend, 'unknown'), error: 'Cannot initialize' })).toBe(false);
    },
  );

  it('opens a repository or a plain folder through the same action', () => {
    expect(projectOpenParams('/work/scratch')).toEqual({ path: '/work/scratch', folder: true });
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

describe('setup readiness', () => {
  it('counts an installed Gemini CLI as ready: it has no sign-in check, so its login stays unknown', () => {
    expect(setupReady(agent('gemini', 'gemini-cli-acp', 'unknown'))).toBe(true);
    expect(setupReady(agent('gemini', 'gemini-cli-acp', 'unknown', false))).toBe(false);
    expect(setupReady(agent('gemini', 'gemini-cli-acp', 'signed-out'))).toBe(false);
    expect(setupReady(agent('claude', 'claude-native', 'unknown'))).toBe(false);
  });
});
