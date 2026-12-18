import type { AgentBackendInfo, Settings } from '@aieditor/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readHiddenModels } from './modelPrefs.ts';
import {
  draftDefaults,
  draftProvider,
  lastPick,
  lastPickFor,
  newChatPreset,
  rememberMode,
  rememberPick,
} from './picks.ts';

const memoryStorage = () => {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
};

afterEach(() => vi.unstubAllGlobals());

describe('rememberMode', () => {
  it('persists the mode per provider without replacing other draft picks', () => {
    vi.stubGlobal('localStorage', memoryStorage());
    rememberPick('claude', 'sonnet', 'high');
    rememberMode('claude', 'yolo');
    rememberMode('codex', 'plan');

    expect(lastPickFor('claude')).toMatchObject({ model: 'sonnet', effort: 'high', mode: 'yolo' });
    expect(lastPickFor('codex').mode).toBe('plan');
    expect(lastPickFor('gemini').mode).toBeUndefined();
    expect(lastPick().provider).toBe('claude');
  });
});

it('remembers an explicit reset to the CLI default', () => {
  vi.stubGlobal('localStorage', memoryStorage());
  rememberPick('codex', 'earlier-model', 'high');
  rememberPick('codex', undefined, 'low');
  expect(lastPickFor('codex')).toMatchObject({ model: null, effort: 'low' });
});

describe('newChatPreset', () => {
  it('carries another harness, model and its last supported effort into a draft', () => {
    vi.stubGlobal('localStorage', memoryStorage());
    rememberPick('codex', 'gpt-large', 'high');
    rememberPick('codex', 'gpt-small', 'medium');
    const info = {
      backend: 'codex-acp',
      efforts: ['low', 'high'],
      defaultEffort: 'low',
    } as AgentBackendInfo;

    expect(newChatPreset('codex', 'gpt-large', info)).toEqual({
      provider: 'codex',
      backend: 'codex-acp',
      model: 'gpt-large',
      effort: 'high',
    });
    expect(newChatPreset('codex', 'gpt-small', info).effort).toBe('low');
  });
});

describe('fresh draft defaults', () => {
  it('prefers the chosen agent and its harness settings, except when Last used is selected', () => {
    vi.stubGlobal('localStorage', memoryStorage());
    rememberPick('claude', 'remembered', 'low');
    const info = {
      provider: 'claude',
      backend: 'claude-native',
      installed: true,
      login: { status: 'signed-in' },
    } as AgentBackendInfo;
    const agents = [info, { ...info, provider: 'codex', backend: 'codex-acp' }] as AgentBackendInfo[];
    const settings = {
      defaultProvider: 'codex',
      backends: { 'claude-native': { enabled: true, defaultModel: 'preferred', defaultEffort: 'high' } },
    } as Settings;
    expect(draftProvider(agents, 'codex', settings)).toBe('codex');
    expect(draftDefaults(lastPickFor('claude'), info, settings, new Set())).toEqual({
      model: 'preferred',
      effort: 'high',
    });
    expect(
      draftDefaults(lastPickFor('claude'), info, { ...settings, defaultProvider: null }, new Set()),
    ).toEqual({ model: 'remembered', effort: 'low' });
    expect(draftDefaults(lastPickFor('claude'), info, settings, new Set(['preferred'])).model).toBe(
      'remembered',
    );
  });
});

it('respects manual model visibility on a quick agent pick without changing the remembered choice', () => {
  vi.stubGlobal('localStorage', memoryStorage());
  rememberPick('claude', 'sonnet', 'high');
  localStorage.setItem('agent.hiddenModels.claude', '["sonnet"]');
  const modelFor = (backend: 'claude-native' | 'claude-acp') =>
    draftDefaults(lastPickFor('claude'), undefined, undefined, readHiddenModels('claude', backend)).model;
  expect(modelFor('claude-native')).toBeUndefined();
  localStorage.setItem('agent.hiddenModels.claude-acp', '[]');
  expect(modelFor('claude-acp')).toBe('sonnet');
  expect(lastPick()).toMatchObject({ provider: 'claude', model: 'sonnet', effort: 'high' });
});
