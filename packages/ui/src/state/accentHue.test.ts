import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  accentProperties,
  clampAccentHue,
  DEFAULT_ACCENT_HUE,
  getAccentHue,
  parseAccentHue,
  parseAccentOff,
} from './accentHue.ts';
import { accentTone } from './accentTone.ts';

afterEach(() => vi.unstubAllGlobals());

describe('accent hue', () => {
  it('reads the no-accent flag: only a stored 1 turns the accent off', () => {
    expect(parseAccentOff(null)).toBe(false);
    expect(parseAccentOff('')).toBe(false);
    expect(parseAccentOff('0')).toBe(false);
    expect(parseAccentOff('1')).toBe(true);
  });

  it('clamps and rounds hue values', () => {
    expect(clampAccentHue(-1)).toBe(0);
    expect(clampAccentHue(42.6)).toBe(43);
    expect(clampAccentHue(361)).toBe(360);
    expect(clampAccentHue(Number.NaN)).toBe(DEFAULT_ACCENT_HUE);
    expect(clampAccentHue(Number.POSITIVE_INFINITY)).toBe(DEFAULT_ACCENT_HUE);
  });

  it('parses stored values and falls back for missing or invalid values', () => {
    expect(parseAccentHue(null)).toBe(DEFAULT_ACCENT_HUE);
    expect(parseAccentHue('')).toBe(DEFAULT_ACCENT_HUE);
    expect(parseAccentHue('not a hue')).toBe(DEFAULT_ACCENT_HUE);
    expect(parseAccentHue('270')).toBe(270);
    expect(parseAccentHue('400')).toBe(360);
  });

  it('reads the persisted hue', () => {
    vi.stubGlobal('localStorage', { getItem: vi.fn(() => '242') });
    expect(getAccentHue()).toBe(242);
  });

  it('uses the converted hue and theme-specific tones for both preview and app', () => {
    const tone = accentTone(280);
    expect(accentProperties(280.4)).toMatchObject({
      '--accent-h': tone.h,
      '--ac-l-d': tone.dark.l,
      '--ac-c-l': tone.light.c,
    });
  });
});
