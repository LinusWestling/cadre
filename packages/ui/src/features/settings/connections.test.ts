import { type AgentBackendInfo, BACKEND_PROVIDER, type BackendId } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { providerConnection } from './connections.ts';

function backend(
  id: BackendId,
  status: AgentBackendInfo['login']['status'],
  installed = true,
): AgentBackendInfo {
  return {
    backend: id,
    provider: BACKEND_PROVIDER[id],
    installed,
    login: { status, method: null },
    modes: [],
    capabilities: { nestedSubagents: false, resume: false, list: false, fork: false, hub: false },
  };
}

describe('provider connections', () => {
  it('distinguishes an unchecked agent from an expired login and a missing installation', () => {
    expect(providerConnection('kimi', new Map())).toEqual({ label: 'Not checked', setup: [] });
    const expired = backend('kimi-acp', 'expired');
    expect(providerConnection('kimi', new Map([[expired.backend, expired]]))).toEqual({
      label: 'Installed, login expired',
      setup: [expired],
    });
    const missing = backend('codex-acp', 'signed-in', false);
    expect(providerConnection('codex', new Map([[missing.backend, missing]]))).toEqual({
      label: 'Not installed',
      setup: [missing],
    });
  });

  it('keeps API key setup visible next to a signed-in native backend', () => {
    const native = backend('claude-native', 'signed-in');
    const api = backend('claude-acp', 'signed-out');
    expect(
      providerConnection(
        'claude',
        new Map([
          [api.backend, api],
          [native.backend, native],
        ]),
      ),
    ).toEqual({
      label: '1 of 2 backends signed in',
      setup: [api],
    });
  });

  it('lists both setup actions in provider order and retains the active command through a refresh', () => {
    const first = backend('antigravity-acp', 'unknown');
    const second = backend('gemini-cli-acp', 'signed-out', false);
    const agents = new Map([
      [second.backend, second],
      [first.backend, first],
    ]);
    expect(providerConnection('gemini', agents).setup).toEqual([first, second]);
    const ready = backend(first.backend, 'signed-in');
    agents.set(first.backend, ready);
    agents.set(second.backend, backend(second.backend, 'signed-in'));
    expect(providerConnection('gemini', agents)).toEqual({ label: '2 backends signed in', setup: [] });
    expect(providerConnection('gemini', agents, first.backend).setup).toEqual([ready]);
  });
});
