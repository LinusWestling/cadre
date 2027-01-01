import {
  type AgentBackendInfo,
  BACKEND_PROVIDER,
  type BackendId,
  HARNESSES,
  PROVIDER_IDS,
} from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { apiKeyRemoval } from '../../domains/agents/data.ts';
import { backendsOf, connectionLabel, connectionWays } from './connections.ts';

function backend(
  id: BackendId,
  login: Partial<AgentBackendInfo['login']>,
  over: Partial<AgentBackendInfo> = {},
): AgentBackendInfo {
  return {
    backend: id,
    provider: BACKEND_PROVIDER[id],
    installed: true,
    login: { status: 'unknown', method: null, ...login },
    modes: [],
    capabilities: { nestedSubagents: false, resume: false, list: false, fork: false, hub: false },
    ...over,
  };
}
function ways(...list: AgentBackendInfo[]) {
  const pair = connectionWays(list[0]!.provider, new Map(list.map((info) => [info.backend, info])));
  return {
    label: connectionLabel(pair),
    ways: pair.map(({ text, action, removable }) => [
      text,
      removable ? `remove ${action ?? ''}`.trim() : action,
    ]),
  };
}
const plan = { status: 'signed-in', method: 'subscription', plan: 'Max' } as const;
const key = { status: 'signed-in', method: 'api-key' } as const;

describe('provider connections', () => {
  it('gives every provider an account, and all but Copilot an API key', () => {
    for (const id of PROVIDER_IDS) expect(backendsOf(id).account, id).toBeDefined();
    expect(PROVIDER_IDS.filter((id) => !backendsOf(id).key)).toEqual(['copilot']);
    expect(backendsOf('claude')).toEqual({ account: 'claude-native', key: 'claude-acp' });
    expect(backendsOf('gemini')).toEqual({ account: 'antigravity-acp', key: 'gemini-cli-acp' });
    for (const id of PROVIDER_IDS) {
      const spec = backendsOf(id).key && HARNESSES[backendsOf(id).key!].apiKey;
      if (spec) expect(spec.url, id).toMatch(/^https:/);
    }
  });

  it('names the plan or the key an agent runs on', () => {
    expect(ways(backend('codex-acp', plan))).toEqual({
      label: 'Max',
      ways: [
        ['Max', undefined],
        ['Not set', 'add-key'],
      ],
    });
    expect(ways(backend('codex-acp', { ...key, plan: 'OpenAI API key' }, { savedKey: true }))).toEqual({
      label: 'API key',
      ways: [
        ['Not in use', undefined],
        ['In use', 'remove'],
      ],
    });
  });

  it('does not offer to remove a key that came from the environment', () => {
    expect(ways(backend('claude-acp', key)).ways[1]).toEqual(['From your environment', undefined]);
  });

  it('keeps a saved key the CLI turns away in sight, to remove it', () => {
    const refused = ways(backend('claude-acp', { status: 'signed-out' }, { savedKey: true }));
    expect(refused.ways[1]).toEqual(['Not accepted', 'remove']);
    expect(refused.label).toBe('API key not accepted');
  });

  it('shows both ways at once where each has its own CLI', () => {
    const native = backend('claude-native', { ...plan, method: 'native' });
    expect(ways(native, backend('claude-acp', key, { savedKey: true })).label).toBe('Max · API key');
    expect(ways(native, backend('claude-acp', {}, { installed: false }))).toEqual({
      label: 'Max',
      ways: [
        ['Max', undefined],
        ['Not installed', 'connect'],
      ],
    });
  });

  it('offers one install where one CLI takes both', () => {
    expect(ways(backend('grok-acp', {}, { installed: false }))).toEqual({
      label: 'Not installed',
      ways: [
        ['Not installed', 'connect'],
        ['Not set', undefined],
      ],
    });
  });

  it('keeps a saved key removable while its CLI is missing or does not start', () => {
    const gone = { installed: false, savedKey: true };
    expect(ways(backend('mistral-acp', {}, gone))).toEqual({
      label: 'Not installed',
      ways: [
        ['Not installed', 'connect'],
        ['Saved', 'remove'],
      ],
    });
    expect(ways(backend('claude-acp', {}, gone)).ways[1]).toEqual(['Not installed', 'remove connect']);
    expect(ways(backend('mistral-acp', {}, { savedKey: true })).ways[1]).toEqual(['Saved', 'remove']);
  });

  it('shows Claude signed in with an API account as signed in', () => {
    expect(ways(backend('claude-native', key)).label).toBe('Signed in');
  });

  it('says what is missing', () => {
    expect(connectionLabel(connectionWays('kimi', new Map()))).toBe('Not checked');
    expect(ways(backend('kimi-acp', { status: 'expired' })).label).toBe('Sign-in expired');
    expect(ways(backend('kimi-acp', { status: 'signed-out' })).label).toBe('Not signed in');
    expect(ways(backend('copilot-acp', {})).ways).toEqual([
      ['Sign-in not confirmed', 'connect'],
      ['Not offered', undefined],
    ]);
  });
});

it('describes the CLI-specific outcome before removing a key', () => {
  expect(apiKeyRemoval('minimax-acp').label).toBe('Stop using key');
  expect(apiKeyRemoval('codex-acp').confirmation).toBe(
    'This signs the Codex CLI out everywhere on this computer.',
  );
  expect(apiKeyRemoval('claude-acp')).toMatchObject({ label: 'Remove API key', confirmation: undefined });
});
