import { APP_NAME } from '@aieditor/shared';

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

export function applyAccentHue(hue: number): void {
  document.documentElement.style.setProperty('--accent-h', String(clampAccentHue(hue)));
}

export function setAccentHue(hue: number): void {
  const next = clampAccentHue(hue);
  try {
    localStorage.setItem(KEY, String(next));
  } catch {
    // The in-memory theme still updates when storage is unavailable.
  }
  applyAccentHue(next);
}

const OFF_KEY = `${APP_NAME}.accentOff`;

/** "No accent colour": the stored flag. Anything but '1' means the accent is on. */
export function parseAccentOff(raw: string | null): boolean {
  return raw === '1';
}

export function getAccentOff(): boolean {
  try {
    return parseAccentOff(localStorage.getItem(OFF_KEY));
  } catch {
    return false;
  }
}

/** Plain mode: `data-accent="none"` drops the chroma of every accent token (`--ac-k` in tokens.css). */
export function applyAccentOff(off: boolean): void {
  if (off) document.documentElement.dataset.accent = 'none';
  else delete document.documentElement.dataset.accent;
}

export function setAccentOff(off: boolean): void {
  try {
    if (off) localStorage.setItem(OFF_KEY, '1');
    else localStorage.removeItem(OFF_KEY);
  } catch {
    // The in-memory theme still updates when storage is unavailable.
  }
  applyAccentOff(off);
}
