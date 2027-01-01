import { APP_NAME } from '@aieditor/shared';
import { accentTone } from './accentTone.ts';

const KEY = `${APP_NAME}.accentHue`;
export const DEFAULT_ACCENT_HUE = 179;

export function clampAccentHue(value: number): number {
  return Number.isFinite(value) ? Math.min(360, Math.max(0, Math.round(value))) : DEFAULT_ACCENT_HUE;
}

export function parseAccentHue(raw: string | null): number {
  return raw === null || raw.trim() === '' ? DEFAULT_ACCENT_HUE : clampAccentHue(Number(raw));
}

export function getAccentHue(): number {
  try {
    return parseAccentHue(localStorage.getItem(KEY));
  } catch {
    return DEFAULT_ACCENT_HUE;
  }
}

// The same properties drive the app and each isolated preview.
export function accentProperties(hue: number) {
  const tone = accentTone(clampAccentHue(hue));
  return {
    '--accent-h': tone.h,
    '--ac-l-d': tone.dark.l,
    '--ac-c-d': tone.dark.c,
    '--ac-l-l': tone.light.l,
    '--ac-c-l': tone.light.c,
    '--ac-l-t': tone.text.l,
    '--ac-c-t': tone.text.c,
  };
}

const OFF_KEY = `${APP_NAME}.accentOff`;

/** "No accent colour": the stored flag. Anything but '1' means the accent is on. */
export function parseAccentOff(raw: string | null): boolean {
  return raw === '1';
}

export function getAccentOff(): boolean {
  try {
    const off = localStorage.getItem(OFF_KEY);
    if (off !== null) return parseAccentOff(off);
    return localStorage.getItem(KEY) === null;
  } catch {
    return true;
  }
}

/** Plain mode: `data-accent="none"` drops the chroma of every accent token (`--ac-k` in tokens.css). */
export function applyAccentOff(off: boolean): void {
  if (off) document.documentElement.dataset.accent = 'none';
  else delete document.documentElement.dataset.accent;
}
