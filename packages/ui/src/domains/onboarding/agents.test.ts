import { type AgentBackendInfo, BACKEND_PROVIDER, type BackendId } from '@aieditor/shared';
import { expect, it, vi } from 'vitest';
import type { CommandResult } from '../agents/useConnect.ts';
import {
  connectSetupTarget,
  moreProviders,
  nextSetupAgent,
  setupProviders,
  setupRow,
  setupTargets,
} from './agents.ts';

const info = (
  backend: BackendId,
  installed: boolean,
  status: AgentBackendInfo['login']['status'],
): AgentBackendInfo => ({
  provider: BACKEND_PROVIDER[backend],
  backend,
  installed,
  login: { status, method: null },
  modes: [],
  capabilities: { nestedSubagents: false, resume: false, list: false, fork: false, hub: false },
});

const targets = (provider: AgentBackendInfo['provider']) => setupTargets(provider, () => true);

it('features Codex, Claude and Gemini in that order and includes the other six providers once', () => {
  expect(setupProviders.slice(0, 3)).toEqual(['codex', 'claude', 'gemini']);
  expect(setupProviders.slice(3)).toEqual(moreProviders);
  expect(new Set(setupProviders).size).toBe(9);
});

it('uses the dedicated API and subscription backends and gives Copilot one action', () => {
  const methods = (provider: AgentBackendInfo['provider']) =>
    targets(provider).map((t) => [t.method, t.backend]);
  expect(methods('claude')).toEqual([
    ['API', 'claude-acp'],
    ['Subscription', 'claude-native'],
  ]);
  expect(methods('gemini')).toEqual([
    ['API', 'gemini-cli-acp'],
    ['Subscription', 'antigravity-acp'],
  ]);
  expect(methods('copilot')).toEqual([['Subscription', 'copilot-acp']]);
  expect(setupTargets('codex', () => false)).toEqual([]);
});

it('maps detection, install choices, signed-out and ready rows', () => {
  const codex = targets('codex');
  const missing = info('codex-acp', false, 'unknown');
  const installed = info('codex-acp', true, 'signed-out');
  const ready: AgentBackendInfo = { ...installed, login: { status: 'signed-in', method: 'api-key' } };
  expect(setupRow(undefined, codex, false).action).toBe('none');
  expect(setupRow([missing], codex, false).action).toBe('install');
  expect(setupRow([missing], codex, true).action).toBe('methods');
  expect(setupRow([installed], codex, false)).toMatchObject({ installed: true, action: 'methods' });
  expect(setupRow([ready], codex, false)).toMatchObject({ installed: true, action: 'ready', method: 'API' });
  expect(setupRow([info('gemini-cli-acp', true, 'unknown')], targets('gemini'), false).action).toBe(
    'methods',
  );
});

function attempt() {
  const install = vi.fn<(target: ReturnType<typeof targets>[number], done: CommandResult) => void>();
  const signIn = vi.fn<(agent: AgentBackendInfo, done: CommandResult) => void>();
  const update = vi.fn();
  const done = vi.fn();
  let active = true;
  return {
    install,
    signIn,
    update,
    done,
    cancel: () => {
      active = false;
    },
    start(method: 'API' | 'Subscription', agent?: AgentBackendInfo) {
      const target = targets('codex').find((entry) => entry.method === method);
      if (!target) throw new Error('Missing target');
      connectSetupTarget(target, agent, { install, signIn }, () => active, update, done);
    },
  };
}

it('starts subscription sign-in after the install is detected and reports the verified backend', () => {
  const run = attempt();
  run.start('Subscription');
  expect(run.update).toHaveBeenLastCalledWith('install');
  const installed = info('codex-acp', true, 'signed-out');
  run.install.mock.calls[0]?.[1](installed);
  expect(run.update).toHaveBeenLastCalledWith('sign-in');
  expect(run.signIn.mock.calls[0]?.[0]).toBe(installed);
  run.signIn.mock.calls[0]?.[1](info('codex-acp', true, 'signed-in'));
  expect(run.done).toHaveBeenCalledWith('codex-acp');
});

it('opens the API key form after installation and skips the install if already installed', () => {
  const run = attempt();
  const installed = info('codex-acp', true, 'signed-out');
  run.start('API');
  run.install.mock.calls[0]?.[1](installed);
  run.start('API', installed);
  expect(run.update.mock.calls).toEqual([['install'], ['key'], ['key']]);
  expect(run.install).toHaveBeenCalledTimes(1);
  expect(run.signIn).not.toHaveBeenCalled();
});

it('ignores a late installation after cancel and lets a failed installation retry', () => {
  const stopped = attempt();
  const installed = info('codex-acp', true, 'signed-out');
  stopped.start('Subscription');
  stopped.cancel();
  stopped.install.mock.calls[0]?.[1](installed);
  expect(stopped.signIn).not.toHaveBeenCalled();

  const failed = attempt();
  failed.start('Subscription');
  failed.install.mock.calls[0]?.[1](undefined);
  expect(failed.update).toHaveBeenLastCalledWith('install', true);
  failed.start('Subscription');
  failed.install.mock.calls[1]?.[1](installed);
  expect(failed.signIn).toHaveBeenCalledOnce();
});

it('uses the last agent connected in setup, or the first ready agent', () => {
  const codex = info('codex-acp', true, 'signed-in');
  const claude = info('claude-acp', true, 'signed-in');
  expect(nextSetupAgent([codex, claude], claude.backend)).toBe(claude);
  expect(nextSetupAgent([codex, claude], undefined)).toBe(codex);
  expect(nextSetupAgent([codex], claude.backend)).toBe(codex);
  expect(nextSetupAgent([], undefined)).toBeUndefined();
});

it('only treats unknown login as connected after a successful setup sign-in or a saved key', () => {
  const agent = info('grok-acp', true, 'unknown');
  const methods = targets('grok');
  expect(setupRow([agent], methods, false)).toMatchObject({ installed: true, action: 'methods' });
  expect(setupRow([agent], methods, false, agent.backend, new Set([agent.backend]))).toMatchObject({
    action: 'ready',
    method: 'Subscription',
  });
  expect(setupRow([{ ...agent, savedKey: true }], methods, false)).toMatchObject({
    action: 'ready',
    method: 'API',
  });
  expect(setupRow([agent], methods, false, agent.backend).action).toBe('methods');
});
