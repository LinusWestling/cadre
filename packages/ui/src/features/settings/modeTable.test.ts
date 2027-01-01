import { BACKEND_IDS, type ModeMapping } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { approvalRows, clearProviderNeedsConfirmation, needsYoloConfirmation } from './modeTable.ts';

const defaults = { defaultMode: 'accept-edits', perProviderMode: {}, backends: {} } as const;

const ask = { mode: 'ask', native: 'read-only' } satisfies ModeMapping;
const accept = { mode: 'accept-edits', native: 'workspace-write' } satisfies ModeMapping;
const plan = { mode: 'plan', native: 'previewPlan', unverified: true } satisfies ModeMapping;
const yolo = { mode: 'yolo', native: 'bypassPermissions' } satisfies ModeMapping;

describe('approvalRows', () => {
  it('keeps every agent in the list without assuming support before the probe', () => {
    const rows = approvalRows(defaults, new Map());
    expect(rows.map((r) => r.backend)).toEqual(BACKEND_IDS);
    for (const row of rows) {
      expect(row).toMatchObject({ reported: false, options: [] });
      expect(row.effective).toBeUndefined();
    }
  });

  it('resolves an agent override before its provider and the app default', () => {
    const rows = approvalRows(
      {
        defaultMode: 'ask',
        perProviderMode: { claude: 'plan' },
        backends: { 'claude-native': { enabled: true, defaultMode: 'yolo' } },
      },
      new Map([
        ['claude-native', { modes: [plan, yolo] }],
        ['claude-acp', { modes: [plan, yolo] }],
        ['codex-acp', { modes: [ask, accept] }],
      ]),
    );
    expect(rows.find((r) => r.backend === 'claude-native')).toMatchObject({
      own: 'yolo',
      configured: 'yolo',
      inherited: 'plan',
      effective: yolo,
    });
    expect(rows.find((r) => r.backend === 'claude-acp')).toMatchObject({
      configured: 'plan',
      effective: plan,
    });
    expect(rows.find((r) => r.backend === 'codex-acp')).toMatchObject({ configured: 'ask', effective: ask });
  });

  it('shows the draft fallback while retaining an unavailable override', () => {
    const rows = approvalRows(
      {
        ...defaults,
        backends: { 'codex-acp': { enabled: true, defaultMode: 'plan' } },
      },
      new Map([['codex-acp', { modes: [ask, accept] }]]),
    );
    expect(rows.find((r) => r.backend === 'codex-acp')).toMatchObject({
      own: 'plan',
      configured: 'plan',
      effective: accept,
      options: [ask, accept],
    });
  });

  it('uses the probe profile for Antigravity and preserves its uncertainty', () => {
    const rows = approvalRows(
      { ...defaults, defaultMode: 'plan' },
      new Map([['antigravity-acp', { modes: [plan] }]]),
    );
    expect(rows.find((r) => r.backend === 'antigravity-acp')).toMatchObject({
      reported: true,
      effective: plan,
      options: [plan],
    });
  });
});

it('confirms an agent that inherits Yolo when its override is cleared', () => {
  expect(needsYoloConfirmation(undefined, 'yolo')).toBe(true);
  expect(needsYoloConfirmation('ask', 'yolo')).toBe(false);
  expect(needsYoloConfirmation(undefined, 'ask')).toBe(false);
});

it('confirms clearing a provider default when at least one of its backends will inherit Yolo', () => {
  const settings = {
    ...defaults,
    defaultMode: 'yolo' as const,
    perProviderMode: { claude: 'plan' as const },
  };
  const backends = { 'claude-native': { enabled: true, defaultMode: 'ask' as const } };
  expect(clearProviderNeedsConfirmation('claude', { ...settings, backends })).toBe(true);
  expect(
    clearProviderNeedsConfirmation('claude', {
      ...settings,
      backends: { ...backends, 'claude-acp': backends['claude-native'] },
    }),
  ).toBe(false);
  expect(clearProviderNeedsConfirmation('claude', { ...settings, defaultMode: 'ask' })).toBe(false);
});
