import { APP_NAME } from '@aieditor/shared';
import { afterEach, expect, it, vi } from 'vitest';
import {
  appearanceStyle,
  appearanceWriter,
  applyAppearance,
  defaults,
  mergeAppearance,
  parseAppearance,
  readAppearance,
  saveAppearance,
  skins,
} from './appearance.ts';

afterEach(() => vi.unstubAllGlobals());

it('restores desktop settings when a new daemon port has empty local storage', async () => {
  let json: string | null = null;
  const bridge = {
    readAppearance: () => json,
    saveAppearance: async (value: string) => {
      json = value;
    },
  };
  const wanted = {
    ...defaults,
    theme: 'light' as const,
    skin: 'pixels' as const,
    base: 'Sand' as const,
    hue: 284,
    off: true,
    compact: true,
    levels: { ...defaults.levels, neon: 12 },
  };
  await saveAppearance(wanted, bridge);
  vi.stubGlobal('localStorage', { getItem: () => null });
  expect(readAppearance(bridge)).toEqual(wanted);
});

it('imports legacy local choices and writes a single device preference', async () => {
  const values = new Map([
    [`${APP_NAME}.theme`, 'dark'],
    [`${APP_NAME}.accentHue`, '285'],
    [`${APP_NAME}.accentOff`, '1'],
  ]);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
  expect(readAppearance()).toMatchObject({ theme: 'dark', hue: 285, off: true });
  await saveAppearance(defaults);
  expect(readAppearance()).toEqual(defaults);
});

it('keeps valid fields and limits controls to known values', () => {
  expect(parseAppearance('broken')).toBeNull();
  expect(parseAppearance('null')).toBeNull();
  expect(
    parseAppearance(
      '{"skin":"constructor","base":"red","hue":370,"levels":{"liquid":-4,"neon":120},"compact":"false","off":true}',
    ),
  ).toEqual({
    ...defaults,
    theme: 'system',
    hue: 360,
    levels: { ...defaults.levels, liquid: 0, neon: 100 },
    off: true,
  });
  for (const skin of skins)
    expect(appearanceStyle({ ...defaults, skin })['--skin-level']).toBe(defaults.levels[skin] / 100);
});
it('propagates a failed desktop save without pretending the browser fallback is durable', async () => {
  const setItem = vi.fn();
  vi.stubGlobal('localStorage', { setItem });
  await expect(
    saveAppearance(defaults, {
      saveAppearance: async () => {
        throw new Error('disk full');
      },
    }),
  ).rejects.toThrow();
  expect(setItem).not.toHaveBeenCalled();
});

it('moves a legacy desktop hue into durable storage while the old origin is still visible', () => {
  const save = vi.fn(async () => {});
  vi.stubGlobal('localStorage', { getItem: (key: string) => (key.endsWith('.accentHue') ? '284' : null) });
  const legacy = readAppearance({ readAppearance: () => null, saveAppearance: save });
  expect(legacy.hue).toBe(284);
  expect(save).toHaveBeenCalledWith(JSON.stringify(legacy));
});

it('publishes in click order and skips a rejected save when the next menu opens', async () => {
  let resolve!: () => void;
  const gate = new Promise<void>((done) => {
    resolve = done;
  });
  const save = vi
    .fn()
    .mockImplementationOnce(() => gate)
    .mockRejectedValueOnce(new Error('disk full'))
    .mockResolvedValue(undefined);
  const publish = vi.fn();
  const write = appearanceWriter(defaults, publish, async (value, patch) => {
    const next = mergeAppearance(value, patch);
    await save(next);
    return next;
  });
  const first = write({ skin: 'paper', hue: 284 });
  const second = write({ off: true });
  const last = write({ theme: 'light' });
  await Promise.resolve();
  expect(save).toHaveBeenCalledTimes(1);
  expect(publish).not.toHaveBeenCalled();
  resolve();
  await first;
  await expect(second).rejects.toThrow('disk full');
  await last;
  expect(publish.mock.calls.map(([value]) => value)).toEqual([
    { ...defaults, skin: 'paper', hue: 284 },
    { ...defaults, skin: 'paper', hue: 284, theme: 'light' },
  ]);
});

it('sets scoped material, spacing and accent tokens and clears plain mode when colour returns', () => {
  const root = { style: { setProperty: vi.fn() }, dataset: {} };
  vi.stubGlobal('document', { documentElement: root });
  for (const skin of skins) {
    applyAppearance({ ...defaults, skin, theme: 'light', off: true, compact: true, base: 'Plum' });
    expect(root.dataset).toMatchObject({
      skin,
      base: 'Plum',
      theme: 'light',
      density: 'compact',
      accent: 'none',
    });
    expect(root.style.setProperty).toHaveBeenCalledWith('--skin-level', String(defaults.levels[skin] / 100));
  }
  applyAppearance({ ...defaults, theme: 'dark', off: false });
  expect(root.dataset).not.toHaveProperty('accent');
  expect(root.dataset).toMatchObject({ skin: 'opaque', density: 'roomy', theme: 'dark' });
});

it('merges per-skin strength edits submitted from different controls before either save finishes', async () => {
  const publish = vi.fn();
  const write = appearanceWriter(defaults, publish, async (value, patch) => mergeAppearance(value, patch));
  await Promise.all([write({ levels: { frost: 11 } }), write({ levels: { neon: 94 } })]);
  expect(publish).toHaveBeenLastCalledWith({
    ...defaults,
    levels: { ...defaults.levels, frost: 11, neon: 94 },
  });
});

it('merges stale browser saves inside the same origin lock and isolates a failed write', async () => {
  let stored: string | null = null;
  let locked = false;
  const request = vi.fn(async (_key: string, write: () => Promise<unknown>) => {
    locked = true;
    try {
      return await write();
    } finally {
      locked = false;
    }
  });
  vi.stubGlobal('navigator', { locks: { request } });
  vi.stubGlobal('localStorage', {
    getItem: () => {
      expect(locked).toBe(true);
      return stored;
    },
    setItem: (_key: string, value: string) => {
      expect(locked).toBe(true);
      if (JSON.parse(value).off === false) throw new Error('full');
      stored = value;
    },
  });
  const publish = vi.fn();
  const a = appearanceWriter(defaults, publish);
  const b = appearanceWriter(defaults, publish);
  await a({ hue: 284 });
  await expect(b({ off: false })).rejects.toThrow('full');
  await b({ theme: 'light' });
  expect(request.mock.calls.map(([key]) => key)).toEqual(Array(3).fill(`${APP_NAME}.appearance`));
  expect(parseAppearance(stored)).toEqual({ ...defaults, hue: 284, theme: 'light' });
  expect(publish).toHaveBeenLastCalledWith(parseAppearance(stored));
  expect(publish).toHaveBeenCalledTimes(2);
});

it('uses the neutral default without migrating a fresh install', () => {
  vi.stubGlobal('localStorage', { getItem: () => null });
  const save = vi.fn(async () => {});
  expect(readAppearance({ readAppearance: () => null, saveAppearance: save })).toMatchObject({
    theme: 'dark',
    skin: 'opaque',
    off: true,
  });
  expect(save).not.toHaveBeenCalled();
});

it('preserves older saved accent choices', () => {
  expect(parseAppearance('{"off":false}')?.off).toBe(false);
  expect(parseAppearance('{}')?.off).toBe(false);
});

it('preserves legacy accent choices', () => {
  for (const [key, value, off] of [
    ['accentHue', '179', false],
    ['accentOff', '1', true],
  ] as const) {
    vi.stubGlobal('localStorage', { getItem: (name: string) => (name.endsWith(`.${key}`) ? value : null) });
    const save = vi.fn(async () => {});
    expect(readAppearance({ readAppearance: () => null, saveAppearance: save }).off).toBe(off);
    expect(save).toHaveBeenCalledOnce();
  }
});

it('keeps the system theme for an upgraded profile without an appearance and leaves it unsaved', () => {
  vi.stubGlobal('localStorage', { getItem: () => null });
  const save = vi.fn(async () => {});
  expect(
    readAppearance({ readAppearance: () => null, saveAppearance: save, defaultTheme: 'system' }).theme,
  ).toBe('system');
  expect(save).not.toHaveBeenCalled();
});

it('preserves an explicit System preference and resolves it against the current OS', () => {
  const root = { style: { setProperty: vi.fn() }, dataset: {} };
  vi.stubGlobal('document', { documentElement: root });
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
  const saved = readAppearance({
    readAppearance: () => '{"theme":"system"}',
    saveAppearance: async () => {},
    defaultTheme: 'dark',
  });
  expect(saved.theme).toBe('system');
  applyAppearance(saved);
  expect(root.dataset).toMatchObject({ theme: 'light', pref: 'system' });
});
