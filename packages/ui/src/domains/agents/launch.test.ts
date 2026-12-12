import type { AgentBackendInfo, UsageWindow } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { orderWindows, resetLabel } from '../usage/format.ts';
import { backendsFor, initialEffort, modelChoices, pickBackend } from './launch.ts';

const info = (backend: AgentBackendInfo['backend'], over: Partial<AgentBackendInfo> = {}): AgentBackendInfo =>
  ({
    backend,
    provider: backend.startsWith('claude') ? 'claude' : 'codex',
    installed: true,
    login: { status: 'signed-in', method: 'subscription' },
    modes: [],
    capabilities: {},
    ...over,
  }) as AgentBackendInfo;

describe('backends', () => {
  it('offers every backend until the computer has answered, then only the reported ones', () => {
    expect(backendsFor('claude', null)).toEqual(['claude-native', 'claude-acp']);
    expect(backendsFor('claude', [info('claude-native')])).toEqual(['claude-native']);
  });
  it('prefers the chosen backend, else the first signed-in one', () => {
    const agents = [
      info('claude-native', { login: { status: 'signed-out', method: null } }),
      info('claude-acp'),
    ];
    expect(pickBackend('claude', agents, null)).toBe('claude-acp');
    expect(pickBackend('claude', agents, 'claude-native')).toBe('claude-native');
    expect(pickBackend('claude', agents, 'kimi-acp')).toBe('claude-acp');
  });
  it('excludes disabled harnesses even when none are in the agent list', () => {
    const settings = { backends: { 'claude-native': { enabled: false }, 'claude-acp': { enabled: false } } };
    expect(backendsFor('claude', [], settings)).toEqual([]);
    expect(pickBackend('claude', [], 'claude-native', settings)).toBeUndefined();
  });
});

describe('model and effort', () => {
  it('puts the CLI default first and keeps an unlisted saved default', () => {
    const c = modelChoices([{ id: 'opus', label: 'Opus' }], 'gone');
    expect(c.map((x) => x.id)).toEqual(['', 'opus', 'gone']);
  });
  it('preselects the saved effort only when the backend takes it', () => {
    expect(initialEffort(['low', 'high'], 'high')).toBe('high');
    expect(initialEffort(['low'], 'high')).toBe('');
    expect(initialEffort(undefined, 'high')).toBe('');
  });
});

describe('usage windows', () => {
  const w = (id: string): UsageWindow => ({ id, label: id, usedPct: 1 });
  it('orders session, weekly, then the rest', () => {
    expect(orderWindows([w('x'), w('weekly'), w('session')]).map((x) => x.id)).toEqual([
      'session',
      'weekly',
      'x',
    ]);
  });
  it('labels resets, with the weekday when not today, and nothing when unreported', () => {
    const now = new Date(2026, 11, 9, 10, 0);
    expect(resetLabel(undefined, now)).toBe('');
    expect(resetLabel('nope', now)).toBe('');
    expect(resetLabel(new Date(2026, 11, 9, 14, 30).toISOString(), now)).toMatch(/^↻ \d/);
    expect(resetLabel(new Date(2026, 11, 12, 14, 30).toISOString(), now)).toMatch(/^↻ \D+\s\d/);
  });
});
