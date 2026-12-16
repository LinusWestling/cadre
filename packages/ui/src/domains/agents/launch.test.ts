import type { UsageWindow } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { orderWindows, resetLabel } from '../usage/format.ts';
import { modelChoices } from './launch.ts';

describe('modelChoices', () => {
  it('puts the CLI default first and keeps an unlisted saved default', () => {
    const c = modelChoices([{ id: 'opus', label: 'Opus' }], 'gone');
    expect(c.map((x) => x.id)).toEqual(['', 'opus', 'gone']);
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
