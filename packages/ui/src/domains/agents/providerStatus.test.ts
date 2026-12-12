import type { AgentBackendInfo } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { providerStatus } from './providerStatus.ts';

const claude = (status: string) =>
  ({
    provider: 'claude',
    backend: 'claude-native',
    installed: true,
    modes: [],
    capabilities: { nestedSubagents: false, resume: false, list: false, fork: false, hub: false },
    login: { status, method: null },
  }) as AgentBackendInfo;

describe('providerStatus', () => {
  it('an installed but signed-out agent cannot start a session yet', () => {
    expect(providerStatus('claude', [claude('signed-out')])).toMatchObject({
      ok: false,
      signedOut: true,
      line: 'not signed in',
    });
  });

  it('signed in, or a login the CLI cannot report, is ready', () => {
    expect(providerStatus('claude', [claude('signed-in')]).ok).toBe(true);
    expect(providerStatus('claude', [claude('unknown')]).ok).toBe(true);
  });
});

it('ignores a disabled signed-in harness when choosing a provider', () => {
  const native = claude('signed-in');
  const acp = { ...native, backend: 'claude-acp' as const };
  const settings = { backends: { 'claude-native': { enabled: false } } };
  expect(providerStatus('claude', [native, acp], settings)).toMatchObject({
    ok: true,
    backend: 'claude-acp',
  });
  expect(providerStatus('claude', [native], settings).ok).toBe(false);
});
