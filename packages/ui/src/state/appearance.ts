import { APP_NAME, type DesktopBridge, type ThemePref } from '@aieditor/shared';
import {
  accentProperties,
  applyAccentOff,
  clampAccentHue,
  DEFAULT_ACCENT_HUE,
  getAccentHue,
  getAccentOff,
} from './accentHue.ts';
import { desktop } from './desktop.ts';
import { applyTheme, getThemePref } from './theme.ts';

export const skins = ['frost', 'liquid', 'opaque', 'pixels', 'paper', 'neon', 'clay', 'blueprint'] as const;
export type Skin = (typeof skins)[number];
export const bases = ['Slate', 'Ink', 'Plum', 'Sand'] as const;
export interface Appearance {
  theme: ThemePref;
  skin: Skin;
  base: (typeof bases)[number];
  hue: number;
  off: boolean;
  compact: boolean;
  levels: Record<Skin, number>;
}
export type AppearancePatch = Partial<Omit<Appearance, 'levels'>> & {
  levels?: Partial<Appearance['levels']>;
};

export function mergeAppearance(value: Appearance, patch: AppearancePatch): Appearance {
  return { ...value, ...patch, levels: { ...value.levels, ...patch.levels } };
}

export const defaults: Appearance = {
  theme: 'system',
  skin: 'opaque',
  base: 'Ink',
  hue: DEFAULT_ACCENT_HUE,
  off: true,
  compact: false,
  levels: { frost: 60, liquid: 64, opaque: 35, pixels: 55, paper: 42, neon: 65, clay: 72, blueprint: 58 },
};
const key = `${APP_NAME}.appearance`;

export function parseAppearance(raw: string | null): Appearance | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const levels = { ...defaults.levels };
    for (const skin of skins) {
      const level = v.levels?.[skin];
      if (Number.isFinite(level)) levels[skin] = Math.min(100, Math.max(0, Math.round(level)));
    }
    return {
      theme: v.theme === 'light' || v.theme === 'dark' ? v.theme : 'system',
      skin: skins.includes(v.skin) ? v.skin : defaults.skin,
      base: bases.includes(v.base) ? v.base : defaults.base,
      hue: clampAccentHue(v.hue),
      off: v.off === true,
      compact: v.compact === true,
      levels,
    };
  } catch {
    return null;
  }
}

// Browser storage is per origin. Electron's loopback port can change on every launch.
export function readAppearance(
  bridge: Pick<DesktopBridge, 'readAppearance' | 'saveAppearance'> | undefined = desktop,
): Appearance {
  try {
    const persisted = bridge?.readAppearance();
    const saved = parseAppearance(persisted ?? localStorage.getItem(key));
    if (saved) return saved;
    const legacy = { ...defaults, theme: getThemePref(), hue: getAccentHue(), off: getAccentOff() };
    if (
      bridge &&
      persisted === null &&
      (localStorage.getItem(`${APP_NAME}.theme`) !== null ||
        localStorage.getItem(`${APP_NAME}.accentHue`) !== null ||
        localStorage.getItem(`${APP_NAME}.accentOff`) !== null)
    ) {
      // Only a legacy preference from the current origin can be recovered. The main
      // process serializes this best-effort migration before any explicit Apply.
      void saveAppearance(legacy, bridge).catch(() => {});
    }
    return legacy;
  } catch {
    /* Old or unavailable storage. Try the individual legacy keys. */
  }
  return { ...defaults, theme: getThemePref(), hue: getAccentHue(), off: getAccentOff() };
}

export async function saveAppearance(
  value: Appearance,
  bridge: Pick<DesktopBridge, 'saveAppearance'> | undefined = desktop,
) {
  const json = JSON.stringify(value);
  if (bridge) await bridge.saveAppearance(json);
  else localStorage.setItem(key, json);
}

export function appearanceStyle(a: Appearance) {
  return { ...accentProperties(a.hue), '--skin-level': a.levels[a.skin] / 100 };
}

export function applyAppearance(a: Appearance) {
  const root = document.documentElement;
  root.dataset.skin = a.skin;
  root.dataset.base = a.base;
  root.dataset.density = a.compact ? 'compact' : 'roomy';
  for (const [name, value] of Object.entries(appearanceStyle(a))) root.style.setProperty(name, String(value));
  applyAccentOff(a.off);
  applyTheme(a.theme);
}

// Read and write under the same origin-wide lock. Without Web Locks (e.g. insecure
// origins), keep the localStorage read-modify-write synchronous to minimize the race.
async function persistPatch(committed: Appearance, patch: AppearancePatch): Promise<Appearance> {
  if (desktop) {
    const next = mergeAppearance(committed, patch);
    await saveAppearance(next);
    return next;
  }
  const write = async () => {
    const latest = parseAppearance(localStorage.getItem(key)) ?? committed;
    const next = mergeAppearance(latest, patch);
    await saveAppearance(next);
    return next;
  };
  const locks = globalThis.navigator?.locks;
  return locks ? locks.request(key, write) : write();
}

// A menu can unmount while its save is in flight. Merge subsequent commands into the
// last confirmed appearance in submission order. A failed write must never leak into a later one.
export function appearanceWriter(
  initial: Appearance,
  publish: (next: Appearance) => void,
  persist = persistPatch,
) {
  let committed = initial;
  let pending = Promise.resolve();
  return (patch: AppearancePatch) => {
    const write = pending.then(async () => {
      const next = await persist(committed, patch);
      committed = next;
      publish(next);
    });
    pending = write.catch(() => {});
    return write;
  };
}
