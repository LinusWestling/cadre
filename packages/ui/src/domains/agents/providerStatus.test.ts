import type { AgentBackendInfo } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { draftBackend } from './picks.ts';
import { backendReady, pickableProviders, providerStatus } from './providerStatus.ts';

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

it('offers only connected harnesses in the model menu, plus the one in use', () => {
  const agents = [
    claude('signed-in'),
    { ...claude('signed-out'), provider: 'codex' as const, backend: 'codex-acp' as const },
    { ...claude('signed-out'), provider: 'kimi' as const, backend: 'kimi-acp' as const, installed: false },
  ];
  const all = ['claude', 'codex', 'copilot', 'kimi'] as const;
  expect(pickableProviders([...all], 'claude', agents)).toEqual(['claude']);
  expect(pickableProviders([...all], 'codex', agents)).toEqual(['claude', 'codex']);
  expect(pickableProviders([...all], 'claude', null)).toEqual(['claude']);
});

describe('backendReady (the backend a new session is sent to)', () => {
  it('is not ready while the remembered backend is signed out, even with a signed-in peer', () => {
    const native = claude('signed-out');
    const acp = { ...claude('signed-in'), backend: 'claude-acp' as const };
    // The provider as a whole is ready, through the other backend.
    expect(providerStatus('claude', [native, acp])).toMatchObject({ ok: true, backend: 'claude-acp' });
    // The remembered backend is the one sent, so its own sign-in decides.
    const sent = draftBackend('claude', [native, acp], 'claude-native');
    expect(sent?.backend).toBe('claude-native');
    expect(backendReady(sent)).toEqual({ ok: false, signedOut: true });
    // Nothing remembered: the provider's best backend is sent, and it is ready.
    expect(backendReady(draftBackend('claude', [native, acp], undefined))).toEqual({
      ok: true,
      signedOut: false,
    });
  });

  it('ignores a stale backend choice belonging to a different provider', () => {
    const other = { ...claude('signed-in'), provider: 'codex' as const, backend: 'codex-acp' as const };
    const selected = draftBackend('claude', [other, claude('signed-out')], other.backend);
    expect(selected?.backend).toBe('claude-native');
    expect(backendReady(selected).ok).toBe(false);
  });

  it('follows the rule of providerStatus for one backend', () => {
    expect(backendReady(claude('signed-in')).ok).toBe(true);
    expect(backendReady(claude('unknown')).ok).toBe(true);
    expect(backendReady({ ...claude('signed-in'), installed: false })).toEqual({
      ok: false,
      signedOut: false,
    });
    // Still loading, or no agent installed.
    expect(backendReady(undefined)).toEqual({ ok: false, signedOut: false });
  });
});
