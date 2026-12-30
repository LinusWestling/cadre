import { APPROVAL_MODES, BACKEND_IDS } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { approvalRows } from './modeTable.ts';

const defaults = { defaultMode: 'accept-edits', perProviderMode: {}, backends: {} } as const;

describe('approvalRows', () => {
  it('features Codex and Kimi and keeps every backend in the comparison', () => {
    const rows = approvalRows(defaults);
    expect(rows.filter((r) => r.featured).map((r) => r.backend)).toEqual(['codex-acp', 'kimi-acp']);
    expect(rows.map((r) => r.backend)).toEqual(BACKEND_IDS);
    for (const row of rows) {
      expect(row.mapping.map((m) => m.mode)).toEqual(APPROVAL_MODES);
      if (['grok-acp', 'muse-acp', 'copilot-acp'].includes(row.backend)) {
        expect(row.options).toEqual(['ask']);
        expect(row.effective).toBe('ask');
      } else expect(row.effective).toBe('accept-edits');
    }
  });

  it('resolves a backend override before its provider and the app default', () => {
    const rows = approvalRows({
      defaultMode: 'ask',
      perProviderMode: { claude: 'plan' },
      backends: { 'claude-native': { enabled: true, defaultMode: 'yolo' } },
    });
    expect(rows.find((r) => r.backend === 'claude-native')).toMatchObject({ own: 'yolo', effective: 'yolo' });
    expect(rows.find((r) => r.backend === 'claude-acp')).toMatchObject({
      inheritLabel: 'Provider default',
      effective: 'plan',
    });
    expect(rows.find((r) => r.backend === 'codex-acp')).toMatchObject({
      inheritLabel: 'App default',
      effective: 'ask',
    });
  });

  it('shows the draft fallback while retaining an unavailable override', () => {
    const rows = approvalRows(
      {
        ...defaults,
        backends: { 'codex-acp': { enabled: true, defaultMode: 'plan' } },
      },
      [{ backend: 'codex-acp', modes: [] }],
    );
    const codex = rows.find((r) => r.backend === 'codex-acp');
    expect(codex).toMatchObject({
      own: 'plan',
      effective: 'accept-edits',
      options: ['ask', 'accept-edits', 'yolo'],
    });
    expect(codex?.mapping.find((m) => m.mode === 'plan')?.native).toBeNull();
  });

  it('uses reported modes and notes for both controls without filling gaps with static capabilities', () => {
    const plan = { mode: 'plan', native: 'previewPlan', unverified: true, note: 'experimental' } as const;
    const agents = [{ backend: 'codex-acp' as const, modes: [plan, { mode: 'ask' as const, native: null }] }];
    const rows = approvalRows({ ...defaults, defaultMode: 'plan' }, agents);
    const codex = rows.find((r) => r.backend === 'codex-acp');
    expect(codex).toMatchObject({ effective: 'plan', options: ['plan'] });
    expect(codex?.mapping).toContainEqual(plan);
    expect(codex?.mapping.find((m) => m.mode === 'yolo')?.native).toBeNull();
    expect(approvalRows(defaults, agents).find((r) => r.backend === 'codex-acp')?.effective).toBeNull();
  });
});
