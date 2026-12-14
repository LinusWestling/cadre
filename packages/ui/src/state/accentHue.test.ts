import { APP_NAME } from '@aieditor/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyAccentHue,
  clampAccentHue,
  DEFAULT_ACCENT_HUE,
  getAccentHue,
  parseAccentHue,
  parseAccentOff,
  setAccentHue,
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

  it('persists and applies a hue immediately', () => {
    const setItem = vi.fn();
    const setProperty = vi.fn();
    vi.stubGlobal('localStorage', { setItem });
    vi.stubGlobal('document', { documentElement: { style: { setProperty } } });

    setAccentHue(280.4);

    expect(setItem).toHaveBeenCalledWith(`${APP_NAME}.accentHue`, '280');
    // The slider hue is an HSL hue; the token is its OKLCH hue.
    expect(setProperty).toHaveBeenCalledWith('--accent-h', String(accentTone(280).h));
  });

  it('applies a hue to the root element', () => {
    const setProperty = vi.fn();
    vi.stubGlobal('document', { documentElement: { style: { setProperty } } });
    applyAccentHue(DEFAULT_ACCENT_HUE);
    const tone = accentTone(DEFAULT_ACCENT_HUE);
    expect(setProperty).toHaveBeenCalledWith('--accent-h', String(tone.h));
    expect(setProperty).toHaveBeenCalledWith('--ac-l-d', String(tone.dark.l));
    expect(setProperty).toHaveBeenCalledWith('--ac-c-l', String(tone.light.c));
  });
});
